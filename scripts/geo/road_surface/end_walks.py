"""沿原图步道把支路尽端接回另一处路缘。只用于没有独立人行道层的驾驶地图。"""

from collections import Counter, defaultdict
from functools import lru_cache

import numpy as np
import shapely as sh

from end_grounds import nearest_obstacles
from sources import WALK
from survey import read
from walk_levels import join_walk


@lru_cache(maxsize=1)
def mapped_paths(source, city):
    features = read(source / (city + ".gz"))
    nodes = defaultdict(list)
    for way, tags, coords in features:
        if tags["highway"] in WALK:
            continue
        if tags.get("tunnel", "no") != "no" or tags.get("bridge", "no") != "no":
            continue
        for point in coords:
            nodes[tuple(point)].append(way)
    paths = []
    for way, tags, coords in features:
        if tags["highway"] not in WALK or tags.get("indoor") == "yes":
            continue
        if any(tags.get(k, "no") != "no" for k in ("bridge", "tunnel")):
            continue
        # 一条步道可以连过好几个住宅路口。车行部分由相应街道负责，不能重复铺两层。
        cuts = [i for i, point in enumerate(coords) if tuple(point) in nodes]
        for a, b in zip(cuts, cuts[1:]):
            first, last = tuple(coords[a]), tuple(coords[b])
            if set(nodes[first]).intersection(nodes[last]):
                continue
            paths.append((way, tags["highway"], coords[a : b + 1], nodes[first], nodes[last]))
    return paths


def connections(net, ends):
    tips = {tuple(np.rint((point + net.offset) * 100).astype(int)): way for point, way in ends}
    for way, kind, coords, first, last in mapped_paths(net.survey, net.line[:2]):
        a = tips.get(tuple(coords[0]))
        b = tips.get(tuple(coords[-1]))
        if a not in first and b not in last:
            continue
        axis = sh.LineString(np.asarray(coords) * 0.01 - net.offset)
        if not axis.is_simple or not 1.0 < axis.length <= 100:
            continue
        yield way, kind, axis, (a or first[0], b or last[0]), bool(a and b)


def mark_paved_path(plan, route, road):
    """短步道可能已经完全落在两个相接的圆形路头内。沿用原网格，只改交接处的材质。"""
    if route.length > 10:
        return 0
    # 用原始单精度路面重新证明覆盖，避免把求差时吸附到毫米格的路缘重复量化。
    link = route.buffer(0.54, cap_style="flat")
    nearby = road.index.query(link, predicate="intersects")
    cover = sh.union_all(road.index.geometries[nearby])
    if not cover.covers(link) or np.ptp(road.faces[nearby, :, 1]) > 2.0:
        return 0
    height = road.faces[nearby, :, 1]
    result = []
    for sheet in plan["tiles"].values():
        points = np.asarray(sheet["points"]).reshape(-1, 7)
        xy = points[:, [0, 2]] / 256
        low, high = np.array(route.bounds).reshape(2, 2)
        inside = np.flatnonzero(((xy >= low - 1.2) & (xy <= high + 1.2)).all(axis=1))
        if not len(inside):
            continue
        near = sh.distance(sh.points(xy[inside]), route) < 1.06
        # 只在人行接缝处理低等级道路，绝不改变其他层、隧道或干道的路面标记。
        selected = inside[near]
        code = points[selected, 6]
        rank = ((code & 511) >> 6) - 1
        y = points[selected, 1] * 0.001
        same = (height.min() - 0.15 <= y) & (y <= height.max() + 0.15)
        chosen = selected[same & (rank <= 1) & ((code >> 23) == 0)]
        if len(chosen):
            result.append((sheet, chosen))
    count = sum(len(chosen) for _, chosen in result)
    if count < 3:
        return 0
    for sheet, ids in result:
        sheet["walkNodes"] = sorted(set(sheet.get("walkNodes", [])).union(ids.tolist()))
    return count


def walk_surface(site, route, edge, record, half_width):
    pieces = [part for part in sh.get_parts(sh.difference(route, edge)) if part.length > 0.04]
    if len(pieces) != 1:
        return "已有铺装或另有车道"
    line = pieces[0]
    if line.length < 1.05:
        return "短接头"
    coords = sh.get_coordinates(line)
    a, b = coords[[0, -1]]
    run = np.linalg.norm(b - a)
    if run < line.length * 0.83:
        return "折返"
    ends = np.array([a, b])
    tangent = np.array([coords[1] - a, coords[-2] - b])
    tangent /= np.linalg.norm(tangent, axis=1)[:, None]
    approach = site.road.level(ends - tangent * 0.065)
    if not np.all(np.isfinite(approach)):
        return "路缘不全"
    if abs(approach[0] - approach[1]) > run * 0.147 + 0.15:
        return "端高差"
    outline = route.buffer(half_width, cap_style="flat", join_style="round", quad_segs=5)
    inside = sh.LineString([a + tangent[0] * 0.056, *coords[1:-1], b + tangent[1] * 0.056])
    free = sh.difference(outline, edge.buffer(0.024), grid_size=0.001)
    pieces = [p for p in sh.get_parts(free) if p.covers(inside)]
    if len(pieces) != 1 or pieces[0].area < line.length * half_width * 1.7:
        return "尖角"
    footprint = pieces[0]
    for obstacles, margin in ((site.protected, 0.26), (site.trees, 0.49)):
        if len(obstacles.query(footprint, predicate="dwithin", distance=margin)):
            return "固定设施"
    if any(footprint.distance(previous) < 0.15 for previous in site.used):
        return "邻接场地"
    center = (a + b) * 0.5
    block = next((i for i, tile in enumerate(site.map) if tile.covers(sh.Point(center))), None)
    if block is None or not site.map[block].buffer(42).covers(footprint):
        return "边界"
    piece = site.ground.patch(footprint, "walk", (a, b, *(approach - 0.032)))
    if not piece:
        return "坡度或地形"
    piece["ends"] = coords.round(3).ravel().tolist()
    join_walk(piece, site.ground, site.road)
    frame = np.r_[center, (b - a) / run, run, 2 * half_width].round(7).tolist()
    link = dict(
        kind="walk",
        way=record["way"],
        street=record["streets"][0],
        other=record["streets"][1],
        frame=frame,
        **piece,
    )
    target = site.tiles[site.keys[block]].setdefault("streetSites", {})
    target.setdefault("grounds", []).append(link)
    site.used.append(footprint)
    record.update(
        faces=len(piece["faces"]) // 3,
        meters=round(line.length, 2),
        grade=piece["grade"],
        width=2 * half_width,
    )


def place_link(site, plan, route, record):
    edge = nearest_obstacles(site.road.index, route, 5)
    if edge.is_empty:
        return "未见路缘"
    if record["twoEnds"]:
        count = mark_paved_path(plan, route, site.road)
        if count:
            record.update(marked=count)
            return
    # 先沿原图中心线放样。路边有树池或标牌时只在原路口内横移，不绕过第二条车道。
    reason = walk_surface(site, route, edge, record, 0.96)
    if reason in (None, "已有铺装或另有车道", "端高差", "短接头", "折返"):
        return reason
    for shift in (0.0, 0.36, -0.36, 0.72, -0.72, 1.02, -1.02):
        trial = route.offset_curve(shift, quad_segs=3) if shift else route
        if trial.is_empty or trial.geom_type != "LineString" or not trial.is_simple:
            continue
        if not edge.covers(trial.boundary):
            continue
        for half in (0.78, 0.63):
            if not walk_surface(site, trial, edge, record, half):
                record["offset"] = shift
                return
    return reason


def add_paths(site, plan, paths):
    report = []
    ignored = Counter()
    for way, kind, axis, streets, through in paths:
        record = dict(way=way, type=kind, streets=list(streets), twoEnds=through)
        reason = place_link(site, plan, axis, record)
        if reason:
            ignored[reason] += 1
        else:
            report.append(record)
    return dict(connections=report, skipped=dict(ignored))


def walk_gates(block, rows, index, bottom, top, *, curbs=None):
    """路堤尽端与原图步道相接时，只在同层开口。桥梁和干道防撞栏保持完整。"""
    railing = curbs is None
    protected = np.flatnonzero((rows[:, 4] & 7) == 4) if railing else curbs
    if not len(protected):
        return 0
    points = np.asarray(block["points"]).reshape(-1, 7)
    ends = points[rows[protected, :2]]
    rank = ((ends[:, :, 6] >> 6) & 7) - 1
    ground = np.max(rank, axis=1) <= (1 if railing else 3)
    protected, ends = protected[ground], ends[ground]
    if not len(protected):
        return 0
    segments = sh.linestrings(ends[:, :, [0, 2]] / 256.0)
    # 包括外挑的栏杆扶手、立柱和端部封板，给行人留出两侧余量。
    margin = 0.29 if railing else 0.23
    i, j = index.query(segments, predicate="dwithin", distance=margin)
    y = ends[:, :, 1] * 0.001
    same = (y[i].min(axis=1) < top[j] + 0.32) & (y[i].max(axis=1) > bottom[j] - 0.32)
    i, j = i[same], j[same]
    for k in np.unique(i):
        border = segments[k]
        selected = index.geometries[j[i == k]]
        close = sh.intersection(border, sh.buffer(selected, margin))
        samples, owner = sh.get_coordinates(close, return_index=True)
        edge = int(protected[k])
        if not len(samples) or border.length < 1.0e-5:
            continue
        t = sh.line_locate_point(border, sh.points(samples), normalized=True)
        # 斜向长边的另一头可能高出数米，须在步道实际经过的局部复核标高。
        height = y[k, 0] + (y[k, 1] - y[k, 0]) * t
        walk = j[i == k][owner]
        t = t[(height > bottom[walk] - 0.32) & (height < top[walk] + 0.32)]
        if not len(t):
            continue
        left, right = float(t.min()), float(t.max())
        if left * border.length < 0.43:
            left = 0.0
        if (1.0 - right) * border.length < 0.43:
            right = 1.0
        if right <= left:
            continue
        # 保持原铺装三角形和路缘法线。万分比只切分侧面，挡墙仍一直延伸至路基。
        cut = [edge, int(np.floor(left * 10000)), int(np.ceil(right * 10000))]
        if railing:
            block.setdefault("walkCuts", []).append(cut)
        elif cut[1] > 0 or cut[2] < 10000:
            # 原本让整段长路缘退到车道边。只保留步道前的齐平段，两端恢复原路缘。
            block["sides"][edge * 5 + 4] &= ~2
            block.setdefault("curbCuts", []).append(cut)
    return len(block.get("walkCuts", []))


def lower_curbs(net, plan):
    """在步道出口把凸起的路缘石改成齐平收边。只动人行道相接的道路层。"""
    walks = []
    for site in plan.get("sites", {}).values():
        for field in site.get("grounds", []):
            if field["kind"] == "walk":
                walks.append(field)
            walks.extend(field.get("walks", []))
    if not walks:
        return 0
    faces = []
    for walk in walks:
        points = np.asarray(walk["vertices"]).reshape(-1, 3) * [1 / 256, 0.001, 1 / 256]
        points[:, 1] += 0.032
        faces.extend(points[np.asarray(walk["faces"]).reshape(-1, 3)])
    triangles = np.asarray(faces)
    index = sh.STRtree(sh.polygons(triangles[:, :, [0, 2]]))
    bottom = triangles[:, :, 1].min(axis=1)
    top = triangles[:, :, 1].max(axis=1)

    def at_entrance(xz, heights, width):
        i, j = index.query(sh.linestrings(xz), predicate="dwithin", distance=width)
        same = (heights[i].min(axis=1) < top[j] + 0.32) & (
            heights[i].max(axis=1) > bottom[j] - 0.32
        )
        return np.unique(i[same])

    count = 0
    for block in plan["tiles"].values():
        rows = np.asarray(block["sides"], dtype=int).reshape(-1, 5)
        count += walk_gates(block, rows, index, bottom, top)
        ids = np.flatnonzero((rows[:, 4] & 7) == 0)
        if not len(ids):
            continue
        points = np.asarray(block["points"]).reshape(-1, 7)
        endpoints = points[rows[ids, :2]]
        lowered = ids[at_entrance(endpoints[:, :, [0, 2]] / 256, endpoints[:, :, 1] * 0.001, 0.19)]
        for i in lowered:
            block["sides"][i * 5 + 4] |= 2
            count += 1
        walk_gates(block, rows, index, bottom, top, curbs=lowered)
    # 直路上只给步道相接的一侧留口，不碰对面的标线和路肩。
    flags = np.asarray(plan["flags"])
    height = net.input + np.asarray(plan["delta"]) * 0.001
    for side, mask, bank in ((0, 2, 64), (1, 4, 128)):
        plain = (flags[net.start] & (1 | 16 | mask | bank)) == 0
        eligible = plain & ~net.bridge[net.start]
        # 金通大道等三级主路的外缘宽 28 厘米。保留内侧分隔带和更高等级道路的防撞栏。
        rank = net.rank[net.start]
        for allowed, width in ((rank < 3, 0.19), ((rank == 3) & (side == 1), 0.32)):
            starts = net.start[eligible & allowed]
            if not len(starts):
                continue
            ids = np.column_stack((starts, starts + 1))
            for node in starts[at_entrance(net.rim[ids, side], height[ids], width)]:
                plan["flags"][node] |= mask
                count += 1
    return count
