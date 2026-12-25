"""双幅道路与匝道并排进入洞门时，按可用净宽收路肩并保留原图节点作对照。"""

from collections import defaultdict
from typing import NamedTuple

import numpy as np

from station_build import normalized
from station_furniture import level_tiles
from station_grade import overlay
from station_grid import Grid
from streets import norm
from survey import elevations


class Approach(NamedTuple):
    width: float
    lateral: float
    advance: float = 0.0
    parallel_width: float | None = None


# 按 OSM 通道编号和连接端定位。同一路段跨两张站图时使用同一个偏移与渐变长度。
# 横移为右正左负，纵移为进入隧道的方向。宽度是整幅路含路肩的米数。
APPROACHES = {
    (328887054, 0): Approach(3.70, -1.34, parallel_width=12.05),  # 双龙渝都大道
    (773885636, 0): Approach(6.18, 1.00),  # 金渝大道两端
    (773885636, 1): Approach(6.18, -1.00),
    (863183801, 0): Approach(6.18, 0, -3.85),  # 新溉大道的转弯匝道
    (1021402862, 0): Approach(9.04, 1.95, parallel_width=12.02),  # 兴盛大道
    (1021402863, 1): Approach(9.12, -1.05, parallel_width=15.10),
    (863183790, 0): Approach(3.78, 0, -11.18),  # 在天堂堡上跨桥前进洞，不能把门楣插进桥板
    (1536957216, 0): Approach(3.55, -1.62, parallel_width=12.06),  # 学府大道
    (583427167, 0): Approach(5.85, -0.54),  # 佛图关
    (231922606, 1): Approach(5.85, 1.59),  # 后盐龙安路
    (1348652267, 1): Approach(3.64, 1.45, 3.54),  # 体育路分流后的单向单车道
}
SLOPES = {(176821532, 1), (1331319615, 1)}


def soften_grade(site, plans, record):
    """嘉华隧道与李子坝原来把山坡一直延伸进洞。只在端部略微下切，接回实际引道。"""
    point = record["coords"][0]
    axis = record["tangent"]
    side = axis[[1, 0]] * [-1.0, 1.0]
    anchors = point + np.arange(-16.0, 12.0, 1.4)[:, None, None] * axis
    tiles = site["tiles"]
    bed = Grid(level_tiles(site, plans[0]))
    land = Grid(tiles)
    bed.observe(anchors + np.arange(-12.0, 12.1, 1.4)[None, :, None] * side)
    pos, existing = bed.coordinates()
    land.ids = bed.ids
    _, earth = land.coordinates()
    d = (pos - point) @ axis
    lateral = (pos - point) @ side

    def blend(t):
        u = np.clip(t, 0.0, 1.0)
        return u * u * (3.0 - 2.0 * u)

    w = blend((d + 14.0) / 17.0) * blend((10.0 - d) / 6.0) * blend((11.8 - abs(lateral)) / 4.3)
    if np.any((w > 0) & (bed.freeze | (abs(existing - earth) > 0.16))):
        raise ValueError(f"{record['way']} 洞门附近有独立桥面或地块边界")
    offset = np.rint(-46 * w).astype(np.int16)
    land.write(offset)
    plans[0]["surfaces"] = normalized(overlay(tiles, bed, offset))
    for tile in tiles.values():
        if tile.get("slopes"):
            tile["slopes"] = normalized(tile["slopes"])


def parallel_verge(tiles, widths, elevated, point, axis, normal, entry):
    """只收窄同侧平行快车道的路肩，原来的每条车道保留至少三米。"""
    target = entry.parallel_width
    lanes = round(target / 3.0)
    for key, tile in tiles.items():
        for j, row in enumerate(tile["r"]):
            if (key, j) in elevated or abs(row[7]) != lanes or row[0] <= target:
                continue
            ends = np.array(row)[[1, 3, 4, 6]].reshape(2, 2)
            center = ends.mean(axis=0)
            d = abs((center - point) @ axis)
            gap = (center - point) @ normal
            if d >= 31 or abs(gap) >= 14 or gap * entry.lateral >= 0:
                continue
            delta = ends[1] - ends[0]
            if abs(delta @ axis) < 0.92 * np.linalg.norm(delta):
                continue
            width = target + (row[0] - target) * np.clip((d - 16.0) / 15.0, 0.0, 1.0)
            widths.setdefault(key, {})[str(j)] = round(float(width), 3)


def realign(tiles, widths, nodes, elevated, record, entry):
    key, index, way = record["key"], record["index"], record["way"]
    point = record["coords"][0]
    axis = record["tangent"]
    normal = axis[[1, 0]] * [-1.0, 1.0]
    if entry.parallel_width is not None:
        parallel_verge(tiles, widths, elevated, point, axis, normal, entry)

    block, number, node = key, index, tuple(point)
    distance = 0.0
    # 从路端逆向沿既有道路回溯，每个共点只移动一次，遇到岔路、步道或桥头就停。
    while distance < 33.0:
        row = tiles[block]["r"][number]
        if (block, number) in elevated or not row[7]:
            break
        if distance and len(nodes[node]) != 2:
            break
        start, stop = tuple(row[1:4:2]), tuple(row[4:7:2])
        other = stop if node == start else start
        factor = 1.0 - np.clip((distance - 8.0) / 25.0, 0.0, 1.0)
        offset = normal * entry.lateral * factor
        if way == 863183790:
            # 平顺收回三段里程，避免只缩最后一段后出现不足一米的急折。
            offset += axis * entry.advance * max(0.0, 1.0 - distance / 29.0)
        elif not distance:
            offset += axis * entry.advance
        moved = (np.array(node) + offset).round(3)
        height = elevations(tiles, moved[None])[0]
        if not np.isfinite(height):
            raise ValueError("公路入口超出站区范围")
        for label, i, j in nodes[node]:
            tile = tiles[label]
            original = tile["r"][i]
            if not original[7] or (label, i) in elevated:
                raise ValueError(f"{way} 端部遇到独立桥跨或步道")
            # 每行仅保留一份原始道路，用于复核原位置、车道数量和投影方向。
            tile.setdefault("stationApproaches", {}).setdefault(i, [way, *original])
            original[j : j + 3] = [float(moved[0]), round(float(height + 0.39), 2), float(moved[1])]
        if distance == 0:
            record["coords"][0] = moved
        width = round(float(row[0] + (min(row[0], entry.width) - row[0]) * factor), 3)
        if width != row[0]:
            widths.setdefault(block, {})[str(number)] = width
        segment = np.linalg.norm(np.asarray(other) - node)
        if segment < 0.1 or len(nodes[other]) != 2:
            break
        distance += segment
        block, number, _ = next(r for r in nodes[other] if r[:2] != (block, number))
        node = other
    row = tiles[key]["r"][index]
    if way == 1348652267:
        # 从体育路分出去的另一幅走 1500083951，进洞这幅按 OSM lanes=1 绘制。
        row[7] = 1
    j = 1 + 3 * (1 - record["end"])
    tangent = record["coords"][0] - row[j : j + 3 : 2]
    record["tangent"] = tangent / np.linalg.norm(tangent)
    record["meters"] = np.r_[0.0, np.cumsum(norm(np.diff(record["coords"], axis=0)))]


def fit_approaches(site, records):
    work = [
        r
        for r in records
        if not r["distant"]
        and ((r["way"], r["end"]) in APPROACHES or (r["way"], r["end"]) in SLOPES)
    ]
    if not work:
        return
    tiles = site["tiles"]
    plans = next(t["stationPaving"] for t in tiles.values() if t.get("stationPaving"))
    widths = plans[0].setdefault("widths", {})
    elevated = {
        (key, i)
        for plan in plans[1:]
        for key, indices in plan.get("rows", {}).items()
        for i in indices
    }
    nodes = defaultdict(list)
    for key, tile in tiles.items():
        for i, row in enumerate(tile["r"]):
            for j in (1, 4):
                nodes[tuple(row[j : j + 3 : 2])].append((key, i, j))
    for record in work:
        identity = (record["way"], record["end"])
        if identity in SLOPES:
            soften_grade(site, plans, record)
        else:
            realign(tiles, widths, nodes, elevated, record, APPROACHES[identity])
