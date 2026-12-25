"""用 OSM 公路端点辨认站外隧道。普通支路、院门、桥下步道不生成洞门。"""

from collections import defaultdict

import numpy as np
import shapely as sh
from scipy.spatial import cKDTree

from sources import WALK
from station_finish import get_mesh
from station_clearance import EntranceSpace, band
from station_bores import HEKOU_WAYS, cut_and_cover, hekou_tunnel
from station_cover import banks
from station_furniture import level_tiles, millimeters
from station_ends import area_bounds
from survey import elevations, origin, read, zone
from streets import norm


class TunnelWays:
    def __init__(self, source, city):
        nodes = defaultdict(list)
        for way, tags, vertices in read(source / (city + ".gz")):
            if (
                tags["highway"] in WALK
                or (
                    tags.get("tunnel", "no") in ("no", "0")
                    and tags.get("location") != "underground"
                )
                or len(vertices) < 2
            ):
                continue
            points = np.asarray(vertices) * 0.01
            for sign, end in [(1, 0), (-1, -1)]:
                nodes[tuple(vertices[end])].append((way, tags, points[::sign]))
        self.tree = cKDTree(np.asarray(list(nodes)).reshape(-1, 2) * 0.01)
        self.ways = list(nodes.values())

    def at(self, point, tangent):
        gap, i = self.tree.query(point, distance_upper_bound=0.36)
        if not np.isfinite(gap):
            return
        options = []
        for way, tags, points in self.ways[i]:
            length = np.r_[0.0, np.cumsum(norm(np.diff(points, axis=0)))]
            if length[-1] < 1.2:
                continue
            direction = points[np.searchsorted(length, min(3.0, length[-1]))] - points[0]
            align = float(tangent @ direction / max(0.001, np.linalg.norm(direction)))
            options.append((align, way, tags, points, length))
        if not options:
            return
        return max(options, key=lambda row: row[0])


def mouths(site, source):
    tiles = site["tiles"]
    line = site["rail"]["line"]
    offset = origin(tiles, zone(line))
    border = area_bounds(tiles).boundary
    nodes = defaultdict(list)
    for key, tile in tiles.items():
        for j, r in enumerate(tile["r"]):
            if not r[7]:
                continue
            a, b = (r[1], r[3]), (r[4], r[6])
            if a == b:
                continue
            nodes[a].append((key, j, b, 0))
            nodes[b].append((key, j, a, 1))
    records = []
    for xy, rows in nodes.items():
        if len(rows) != 1 or np.hypot(*xy) >= 888.0:
            continue
        key, j, other, end = rows[0]
        p = np.array(xy)
        tangent = p - other
        tangent /= np.linalg.norm(tangent)
        connection = source.at(p + offset, tangent)
        if connection is None:
            continue
        if border.distance(sh.Point(p)) < 58:
            continue
        _, way, tags, road, meters = connection
        # 首尾与游戏的厘米坐标直接共用，避免在换算投影原点时引入二次舍入。
        coords = p + (road - road[0])
        records.append(
            dict(
                key=key,
                index=j,
                end=end,
                way=way,
                coords=coords,
                meters=meters,
                tangent=tangent,
                covered=tags.get("tunnel") == "building_passage",
                distant=np.hypot(*xy) >= 695.0,
            )
        )
    return records


def location(points, meters, at):
    return np.column_stack([np.interp(at, meters, component) for component in points.T])


def sections(centers, axis, half, height, pitch):
    right = axis[:, [1, 0]] * [-1.0, 1.0] * half
    return np.column_stack((centers[:, 0], height, centers[:, 1], right, pitch))


def surface_options(space, record, half):
    """原路上退让或顺来路向前接一小段。伸出的沥青与街区一同剖分。"""
    direction = record["tangent"]
    start = record["coords"][0]
    width = np.array([-direction[1], direction[0]]) * half
    grid = space.grids[record["layer"]]
    available = record["available"]
    # 不跨过上一个路口。靠近横街时从短门逐步向前找位。
    spans = [min(record["prior"] - 0.47, d) for d in (7.2, 4.6, 2.45, 1.35, 0.86)]
    tested = set()
    for span in spans:
        if span < 0.81 or span in tested:
            continue
        tested.add(span)
        yield "inset", -span, 0.0
    for offset in (0.54, 1.48, 2.9, 5.4, 8.2):
        for depth in (6.2, 3.8, 2.2, 1.24, 0.87):
            reach = offset + depth
            if reach > available or reach > max(4.0, record["prior"] + 3.4):
                continue
            end = start + direction * reach
            target = location(record["coords"], record["meters"], reach)[0]
            if np.linalg.norm(target - end) > max(1.45, 0.29 * reach):
                continue
            zone = band(start, end, -half, half, -0.003)
            if space.hits(zone, lambda p: np.full(len(p), record["height"]), -5.3, 5.7):
                continue
            coords = start + np.linspace(0.0, reach, 11)[:, None] * direction
            probes = coords[:, None] + width * np.array([-1.0, 0.0, 1.0])[None, :, None]
            road = grid.observe(probes)[0]
            if (
                np.max(abs(np.diff(road, axis=0))) > 0.194 * reach / 10
                or np.max(abs(road[:, 0] - road[:, 2])) > 0.39 * half
            ):
                continue
            yield "ground", offset, reach


def flat(space, record, half):
    p = record["coords"][0]
    direction = record["tangent"]
    right = np.array([-direction[1], direction[0]]) * half
    grid = space.grids[record["layer"]]
    cover = record["covered"]
    for mode, offset, end in surface_options(space, record, half):
        line = p + np.array([offset, end])[:, None] * direction
        heights = (
            grid.observe(line[:, None] + right * np.array([-1.0, 0.0, 1.0])[None, :, None])[0]
            + 0.12
        )
        if abs(heights[0, 1] - heights[1, 1]) > 0.188 * (end - offset):
            continue
        floor = sections(line[:1], direction[None], half, heights[:1, 1], np.zeros(1))
        inside = np.array([*line[1, :1], heights[1, 1], line[1, 1]])
        for compact, margin in ((half < 2.8, 0.163), (True, 0.123)):
            # 门楣下除了灯带还有圆弧拱肩。纵坡和横坡都按较高一侧留出净空。
            lateral = float(np.max(heights - heights[:, 1, None]))
            arch = 0 if cover or half + margin <= 2.18 else min(0.91, (half + margin) * 0.22)
            h = max(4.65 if cover else 5.08, 4.52 + arch + lateral)
            shape = space.shelter(
                floor[0, :3], inside, half + margin, h, compact, cover, mode == "inset"
            )
            if shape is None:
                continue
            if mode == "ground":
                end_point = p + direction * end
                box = band(p, end_point, -half, half)
                if not space.through(box, min(heights[:, 1]) - 1, max(heights[:, 1]) + 4.6, cover):
                    continue
                space.occupied.append((box, min(heights[:, 1]) - 1, max(heights[:, 1]) + 4.6))
            space.occupied.append(shape)
            return packed(record, mode, floor, inside, h, compact, margin)


def packed(record, mode, floor, inside, height, compact, margin):
    return dict(
        row=record["index"],
        end=record["end"],
        way=record["way"],
        mode=mode,
        height=round(height * 1000),
        covered=record["covered"],
        compact=bool(compact),
        clearance=round(margin * 1000),
        floor=millimeters(floor),
        inner=millimeters(inside),
    )


def elevated(space, record, half):
    """架空端口自原有高架沿 OSM 的洞身中线延长。两侧坡面相交前收口。"""
    point = record["coords"][0]
    direction = record["tangent"]
    seam = space.boundary(record["layer"], point, direction, half)
    pitch = seam[-1, 1] - seam[0, 1]
    origin = (seam[-1, 1] + seam[0, 1]) * 0.5
    grade = record["grade"]
    cover = record["covered"]
    maximum = min(43.0, record["available"] - 0.88)
    if maximum < 0.48:
        return
    line = record["coords"]
    distances = record["meters"]
    test = np.linspace(0, maximum, 1 + max(2, round(maximum / 0.5)))
    xy = location(line, distances, test)
    axes = np.gradient(xy, axis=0)
    axes /= np.maximum(0.001, norm(axes))[:, None]
    axes[0] = direction
    sides = axes[:, [1, 0]] * [-1.0, 1.0] * half
    ground = space.land.observe(
        xy[:, None] + sides[:, None] * np.linspace(-1.0, 1.0, 9)[None, :, None]
    )[0]
    predicted = origin + test * grade
    natural = np.flatnonzero(ground.max(axis=1) > predicted - 0.32)
    reach = float(test[natural[0]]) if len(natural) else maximum
    reach = max(0.6, min(maximum, reach))
    if origin - ground[0, 4] < 1.4:
        reach = min(reach, 1.8)
    for run in np.linspace(reach, 0.52, 1 + max(1, round(reach / 0.68))):
        count = 1 + max(1, int(np.ceil(run / 3.3)))
        distance = np.linspace(0.0, run, count)
        centers = location(line, distances, distance)
        if run < 3.6:
            centers = point + distance[:, None] * direction
        tangent = np.gradient(centers, axis=0)
        tangent /= np.maximum(0.001, norm(tangent))[:, None]
        tangent[0] = direction
        transverse = pitch * np.clip(1.0 - distance / max(3.0, min(7.5, run)), 0, 1)
        high = origin + distance * grade
        road = sections(centers, tangent, half, high, transverse)
        # 量到两侧路缘，不能单独取中线高程。控制车道两边的最高抬升量。
        cross = np.linspace(-1.0, 1.0, 11)
        ground = space.land.observe(centers[:, None] + road[:, None, 3:5] * cross[None, :, None])[0]
        goal = (ground + 0.094 - transverse[:, None] * cross * 0.5).max(axis=1)
        high = np.maximum(goal, high)
        for i in range(len(high) - 1, 0, -1):
            high[i - 1] = max(high[i - 1], high[i] - 0.16 * (distance[i] - distance[i - 1]))
        if high[0] > origin + 0.002:
            continue
        high[0] = origin
        road[:, 1] = high
        sizes = norm(np.diff(centers, axis=0))
        if np.max(abs(np.diff(high)) / sizes) > 0.184 or not space.ramp(road):
            continue
        # 首末端和每个横向分点之间的地形都要能在引道下方接住它。
        samples = np.linspace(0.0, 1.0, 10)
        lanes = (
            road[:-1, None, :] * (1.0 - samples[None, :, None])
            + road[1:, None, :] * samples[None, :, None]
        ).reshape(-1, 6)
        pts = lanes[:, None, [0, 2]] + lanes[:, None, 3:5] * cross[None, :, None]
        terrain = space.land.observe(pts)[0]
        if np.any(terrain > lanes[:, 1, None] + lanes[:, 5, None] * cross * 0.5 - 0.045):
            continue
        for depth in [7.6, 5.0, 3.65, 2.28, 1.37, 0.91]:
            if run + depth > record["available"]:
                continue
            tip = centers[-1] + tangent[-1] * depth
            end_y = high[-1] + grade * depth
            # 洞内远景从实际能看见的最深断面接续。拱脚前不能露出一块穿透沥青的山坡。
            offsets = np.linspace(0, depth, 1 + max(6, int(np.ceil(depth / 0.27))))
            inside_xz = centers[-1] + tangent[-1] * offsets[:, None]
            floor = inside_xz[:, None] + road[-1, 3:5] * cross[None, :, None]
            floor_y = high[-1] + grade * offsets[:, None] + road[-1, 5] * cross * 0.5
            if np.any(space.land.observe(floor)[0] > floor_y - 0.085):
                continue
            inside = np.array([tip[0], end_y, tip[1]])
            for compact, margin in ((half < 2.8, 0.184), (True, 0.128)):
                shape = space.shelter(
                    road[-1, :3], inside, half + margin, 5.48, compact, cover, False
                )
                if shape is None:
                    continue
                space.occupied.append(shape)
                for a, b in zip(centers, centers[1:]):
                    space.occupied.append(
                        (band(a, b, -half, half), high.min() - 1, high.max() + 4.6)
                    )
                portal = packed(record, "ramp", road, inside, 5.48, compact, margin)
                portal["seam"] = seam.ravel().tolist()
                return portal


def shared_mouth(space, first, second):
    """相邻两幅路共用一跨门楣。两边柱脚都在路外，中间仍保留各自的铺装和导向。"""
    if first["layer"] != second["layer"] or first["tangent"] @ second["tangent"] < 0.997:
        return
    if first["end"] == second["end"] or abs(first["height"] - second["height"]) > 1.17:
        return
    tips = np.array([row["coords"][0] for row in (first, second)])
    distance = np.linalg.norm(tips[0] - tips[1])
    combined = first["half"] + second["half"]
    if not 0.83 * combined < distance < combined + 0.82:
        return
    axis = first["tangent"] + second["tangent"]
    axis /= np.linalg.norm(axis)
    stagger = abs((tips[0] - tips[1]) @ axis)
    if stagger > 0.52:
        # 茄子溪钓鱼嘴大道的两幅路端相差约 1.3 米。沿斜交的端面安装门楣，
        # 避免把较短的一幅截在墙外，或者在两幅路中间加一道墙。
        if first["way"] not in (1024145591, 1024145592) or stagger > 1.65:
            return
        skew = (tips[1] - tips[0])[[1, 0]] * [-1.0, 1.0] / distance
        axis = skew * np.sign(skew @ axis)
    normal = axis[[1, 0]] * [-1.0, 1.0]
    outer = np.array(
        [
            row["coords"][0] + sign * row["tangent"][[1, 0]] * [-1.0, 1.0] * row["half"]
            for row in (first, second)
            for sign in (-1, 1)
        ]
    )
    offsets = outer @ normal
    half = np.ptp(offsets) * 0.5
    back = (outer @ axis).max() + 0.016
    target = back * axis + (offsets.min() + half) * normal
    grid = space.grids[first["layer"]]
    room = min(first["prior"], second["prior"]) - 0.74
    for length in (7.2, 5.4, 3.8, 2.4, 1.3):
        if length > room:
            continue
        points = np.stack((target - length * axis, target))
        clearance = max(
            0.045, abs(first["tangent"] @ normal) + 0.005, abs(second["tangent"] @ normal) + 0.005
        )
        width = half + length * clearance
        # 柱脚以较低一幅的路缘埋深为准，较高一幅决定门楣净高。沿全跨量取纵横坡。
        centers = np.linspace(*points, 15)
        samples = centers[:, None] + normal * np.linspace(-width, width, 25)[None, :, None]
        heights = grid.observe(samples)[0] + 0.12
        if not np.all(np.isfinite(heights)):
            continue
        floor_y = heights[[0, -1]].min(axis=1)
        if abs(floor_y[1] - floor_y[0]) > length * 0.177:
            continue
        grade = np.linspace(*floor_y, len(centers))
        slip = np.max(grade - heights.min(axis=1))
        floor_y -= max(0.0, slip) + 0.035
        grade = np.linspace(*floor_y, len(centers))
        opening = np.r_[points[0, 0], floor_y[0], points[0, 1]]
        inside = np.r_[target[0], floor_y[-1], target[1]]
        margin = 0.159
        height = round(5.43 + float(np.max(heights - grade[:, None])), 3)
        if height > 7.44:
            continue
        shape = space.shelter(opening, inside, width + margin, height, True, False, True)
        if shape is None:
            continue
        floor = sections(points[:1], axis[None], width, floor_y[:1], np.zeros(1))
        primary = packed(first, "inset", floor, inside, height, True, margin)
        primary["sharesWith"] = second["way"]
        companion = guide(second)
        companion["sharedWith"] = first["way"]
        space.occupied.append(shape)
        return primary, companion


def guide(record):
    tip = record["coords"][0]
    side = record["tangent"][[1, 0]] * [-1.0, 1.0] * record["half"]
    face = np.array([[tip[0], record["height"], tip[1], *side, 0.0]])
    return packed(record, "guide", face, face[0, :3], 0, True, 0)


def parallel_mouths(space, active):
    # 河口附近、茄子溪的并行单向隧道。不能把恰好并行但不同去向的支路合成一座门。
    pairs = {frozenset((655202733, 1271465283)), frozenset((1024145591, 1024145592))}
    grouped = {}
    for i, first in enumerate(active):
        if first["distant"] or first["covered"] or i in grouped:
            continue
        for j in range(i + 1, len(active)):
            second = active[j]
            if j in grouped or second["distant"] or second["covered"]:
                continue
            if frozenset((first["way"], second["way"])) not in pairs:
                continue
            matched = shared_mouth(space, first, second)
            if matched is not None:
                grouped[i], grouped[j] = matched
                break
    return {
        (active[i]["key"], active[i]["index"], active[i]["end"]): value
        for i, value in grouped.items()
    }


def layout(site, records):
    if not records:
        return []
    hekou = all(sum(r["way"] == way for r in records) == 2 for way in HEKOU_WAYS)
    if hekou:
        cut_and_cover(site, records)
    tiles = site["tiles"]
    panels = next((t["stationPaving"] for t in tiles.values() if "stationPaving" in t), [])
    levels = [level_tiles(site, p) for p in panels] if panels else [tiles]
    assigned = {
        (key, i): k
        for k, p in enumerate(panels)
        for key, rows in p.get("rows", {}).items()
        for i in rows
    }
    special = {
        way
        for tile in tiles.values()
        for deck in tile.get("stationDecks", [])
        if deck["overpass"]["way"] in (907042296, 907042301)
        for way in deck["sources"][1:]
    }
    pairs = defaultdict(list)
    result = []
    active = []
    for record in records:
        key, row = record["key"], record["index"]
        layer = assigned.get((key, row), 0)
        record["layer"] = layer
        if record["way"] in special:
            # 曾家岩钢桁架和两岸四个公路洞口由合建桥的专用模型持有。
            result.append(
                dict(key=key, row=row, end=record["end"], way=record["way"], mode="custom")
            )
            continue
        p = record["coords"][0]
        width, x, _, z, u, _, v = tiles[key]["r"][row][:7]
        if panels:
            width = panels[layer].get("widths", {}).get(key, {}).get(str(row), width)
        prior = np.array([x, z] if record["end"] else [u, v])
        height, floor = elevations(levels[layer], np.stack((p, prior))) + 0.12
        record.update(
            height=float(height),
            prior=float(np.linalg.norm(prior - p)),
            floor=float(floor),
            half=width * 0.5,
        )
        pairs[record["way"]].append(record)
        active.append(record)
        # 空模板只用来取消端点圆头，从而读出正式道路在端面上的全部剖分点。
        tiles[key].setdefault("stationPassages", []).append(
            dict(row=row, end=record["end"], mode="guide")
        )
    if not active:
        return result
    space = EntranceSpace(site, get_mesh(site), levels)
    for t in tiles.values():
        t.pop("stationPassages", None)
    shared = parallel_mouths(space, active)
    for record in sorted(active, key=lambda m: (-m["layer"], -m["half"], m["index"])):
        key, row, way, half = record["key"], record["index"], record["way"], record["half"]
        total = float(record["meters"][-1])
        other = next((r for r in pairs[way] if r is not record), None)
        if other:
            grade = (other["height"] - record["height"]) / total
        else:
            grade = (record["height"] - record["floor"]) / max(0.5, record["prior"])
        record.update(
            grade=float(np.clip(grade, -0.145, 0.145)),
            available=min(52.0, total * (0.46 if other else 0.78)),
        )
        p = record["coords"][0]
        rise = float(record["height"] - space.land.observe(p[None])[0][0])
        portal = shared.get((key, row, record["end"]))
        # 远景道路随原图淡出，实体洞门不能在沥青已消失的地方孤立显示。
        if not record["distant"] and portal is None:
            if record["layer"] or rise > 1.3:
                portal = elevated(space, record, half)
            if portal is None:
                portal = flat(space, record, half)
        if portal is None:
            portal = guide(record)
        tiles[key].setdefault("stationPassages", []).append(portal)
        stop = np.asarray(portal["floor"][-6:])[[0, 2]] * 0.001
        result.append(
            dict(
                key=key,
                row=row,
                end=record["end"],
                way=way,
                layer=record["layer"],
                mode=portal["mode"],
                distant=bool(record["distant"]),
                approach=round(float((stop - p) @ record["tangent"]), 2),
                rise=round(rise, 2),
            )
        )
    banks(site, space)
    if hekou:
        hekou_tunnel(site, active)
    for row in result:
        if row["mode"] == "custom":
            continue
        portal = next(
            p
            for p in tiles[row["key"]]["stationPassages"]
            if p["row"] == row["row"] and p["end"] == row["end"]
        )
        if portal.get("through"):
            row["through"] = True
            if portal.get("sharesWith"):
                # 双幅通道是在原路上内退安装门楣，保留原本的有符号退距。
                continue
            row["approach"] = round(
                float(
                    np.linalg.norm(
                        (np.asarray(portal["floor"][:3]) - portal["floor"][-6:-3])[[0, 2]]
                    )
                    * 0.001
                ),
                2,
            )
    return result
