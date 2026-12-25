"""用 OSM 原始折线补齐旧边界外的同路断口及双向车道。输入为改造前行车图和地图摘录。"""

from argparse import ArgumentParser
from pathlib import Path

import numpy as np
import orjson
import shapely as sh
from scipy.ndimage import gaussian_filter1d
from functools import lru_cache

from fringe_ground import extend_ground
from survey import elevations, origin, read, save, smooth, tile_uv, zone
from waterfront import water_areas


# 这几条山路的旧底图在弯道处已简化。复核相邻七个原采样点与同一条 OSM 道路后，
# 只在确切的两端允许少量横向偏差，保持已有中心和相邻路口原位。
CURVED_GAPS = {742386328, 885535172, 1265464088, 277745374, 529243018, 843675794, 476858899}


def section_tiles(tiles, xy):
    """按路段中点分配街区。相邻街区各自包含接缝断面，不重复铺设跨界路段。"""
    centers = (xy[1:] + xy[:-1]) * 0.5
    owners = np.full(len(centers), -1)
    keys = list(tiles)
    for i, key in enumerate(keys):
        tile = tiles[key]
        corners = np.asarray(tile["c"]).reshape(4, 2)
        if np.any(centers.max(axis=0) < corners.min(axis=0)) or np.any(
            centers.min(axis=0) > corners.max(axis=0)
        ):
            continue
        uv = tile_uv(tile["c"], centers)
        inside = ((uv >= -1e-8) & (uv <= 1 + 1e-8)).all(axis=1)
        owners[inside] = i
    if np.any(owners < 0):
        raise ValueError("补入的车道越出游戏地形范围")
    split = np.r_[0, np.flatnonzero(np.diff(owners)) + 1, len(centers)]
    return [(keys[owners[i]], int(i), int(j)) for i, j in zip(split[:-1], split[1:], strict=True)]


def bank_bends(curve, breaks, samples, intersections):
    """江滩弯道按二次曲线放样。锁住岔口和两端，离原路中心最多 65 厘米。"""
    controls = sh.get_coordinates(sh.line_interpolate_point(curve, breaks))
    vectors = np.diff(controls, axis=0)
    lengths = np.linalg.norm(vectors, axis=1)
    directions = vectors / lengths[:, None]
    bends = []
    for i, center in enumerate(breaks[1:-1], 1):
        delta = directions[i] - directions[i - 1]
        turn = np.linalg.norm(delta)
        if turn < 0.075 or turn > 0.9:
            continue
        # 过渡区不能重叠，也不能挪动另一条路的接点。曲线在转角中点的
        # 偏移为两侧单位方向之差乘以四分之一的切线长。
        reach = min(6.6, 2.6 / turn, 0.44 * min(lengths[i - 1 : i + 1]))
        if reach < 2.8 or any(abs(s - center) <= reach + 0.52 for s in intersections):
            continue
        bends.append((center, reach, delta))
        keep = np.abs(samples - center) > reach + 0.52
        samples = np.r_[samples[keep], np.linspace(center - reach, center + reach, 7)]
    samples.sort()
    coordinates = sh.get_coordinates(sh.line_interpolate_point(curve, samples))
    for center, reach, delta in bends:
        fraction = np.maximum(0.0, 1.0 - abs(samples - center) / reach)
        coordinates += (0.25 * reach * fraction**2)[:, None] * delta
    return samples, coordinates


def extend_end(
    scene,
    road_id,
    curve,
    stop,
    intersections,
    *,
    prepend=False,
    join=None,
    tolerance=0.66,
    curved_bank=False,
):
    """保留已有采样点。沿原线补采样，强制经过相交的原图节点，坡度由路网整体复算。"""
    row = scene["roads"][road_id]
    if any(
        row.get(k)
        for k in ("bridge", "transitions", "waterBridge", "underpass", "through", "pierSites")
    ):
        raise ValueError(f"{road_id} 已有独立的桥隧结构，需要重新核对")
    previous = np.asarray(row["points"]).reshape(-1, 5)
    if prepend:
        previous = previous[::-1].copy()
        previous[:, 3] = previous[0, 3] - previous[:, 3]
    start = sh.Point(previous[-1, [0, 2]] * 0.01)
    along = curve.project(start)
    if start.distance(curve) > tolerance or stop <= along + 1.0 or stop > curve.length + 0.001:
        raise ValueError(f"{road_id} 起讫点与原道路不匹配，或这条路已经延伸")
    knots = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(curve.coords, axis=0), axis=1))]
    step = 5.2 if row["rank"] >= 2 else 6.4
    keep = [along]
    for point in knots[(knots > along + 0.6) & (knots < stop - 0.6)]:
        if point - keep[-1] > 0.55:
            keep.append(point)
    breaks = np.r_[keep, stop]
    samples = np.concatenate(
        [
            np.linspace(a, b, int(np.ceil((b - a) / step)) + 1)[1:]
            for a, b in zip(breaks[:-1], breaks[1:], strict=True)
        ]
    )
    if curved_bank:
        samples, coordinates = bank_bends(curve, breaks, samples, intersections)
    else:
        coordinates = sh.get_coordinates(sh.line_interpolate_point(curve, samples))
    xy = np.vstack((previous[-1, [0, 2]] * 0.01, np.round(coordinates, 2)))
    if join is not None:
        following = scene["roads"][join]["points"]
        end = np.array([following[0], following[2]]) * 0.01
        if np.linalg.norm(xy[-1] - end) > tolerance:
            raise ValueError(f"{road_id} 与 {join} 的原图断面不一致")
        xy[-1] = end
        following[4] &= ~4
    if np.min(np.linalg.norm(np.diff(xy, axis=0), axis=1)) < 0.1:
        raise ValueError(f"{road_id} 补图含过短的路段")
    forward = np.gradient(xy, axis=0)
    normal = forward[:, [1, 0]] * [-1, 1] / np.linalg.norm(forward, axis=1)[:, None]
    widths = np.array([0.0, -0.5, 0.5]) * row["width"]
    points = xy[:, None] + normal[:, None] * widths[None, :, None]
    heights = elevations(scene["tiles"], points.reshape(-1, 2)).reshape(-1, 3)
    if not np.all(np.isfinite(heights)):
        raise ValueError(f"{road_id} 缺少中心或路缘的高程")
    levels = gaussian_filter1d(heights[:, 0], 2.2, mode="nearest") + 0.19 + row["rank"] * 0.017
    distances = np.cumsum(np.linalg.norm(np.diff(xy, axis=0), axis=1))
    levels[1:] += (previous[-1, 1] * 0.01 - levels[0]) * np.clip(1 - distances / 18, 0, 1)
    if join is not None:
        height = scene["roads"][join]["points"][1] * 0.01
        levels[1:] += (height - levels[-1]) * np.clip(1 - (distances[-1] - distances) / 18, 0, 1)
        levels[-1] = height
    flags = np.zeros(len(samples), int)
    for position in intersections:
        distance = np.abs(samples - position)
        flags[distance < 10.1] |= 1
        flags[distance < 0.1] |= 2
    previous[-1, 4] &= ~4
    if join is None and not flags[-1]:
        flags[-1] = 4
    added = np.column_stack(
        (
            100 * xy[1:, 0],
            100 * levels[1:],
            100 * xy[1:, 1],
            previous[-1, 3] + 100 * distances,
            flags,
        )
    )
    full = np.vstack((previous, np.rint(added).astype(int)))
    offset = len(previous) - 1
    blocks = section_tiles(scene["tiles"], xy)
    if prepend:
        # 只平移本行原有分段索引。其余道路的空间编号、方向和路段顺序保持不变。
        full = full[::-1].copy()
        full[:, 3] = full[0, 3] - full[:, 3]
        if row.get("banks"):
            row["banks"] = {str(int(k) + len(added)): data for k, data in row["banks"].items()}
        for tile in scene["tiles"].values():
            for entry in tile.get("ways", ()):
                if entry[0] == road_id:
                    entry[1] += len(added)
                    entry[2] += len(added)
        offset = 0
        blocks = [(key, len(added) - b, len(added) - a) for key, a, b in reversed(blocks)]
    row["points"] = full.ravel().tolist()
    for key, a, b in blocks:
        ways = scene["tiles"][key].setdefault("ways", [])
        last = next((w for w in ways if w[0] == road_id and w[2] == offset + a), None)
        if last:
            last[2] = offset + b
        else:
            ways.append([road_id, offset + a, offset + b])
    return dict(
        road=road_id,
        first=offset,
        added=len(added),
        meters=round(float(distances[-1]), 2),
        tiles=blocks,
    )


def huanghai(scene, source):
    # 双向 G228 在湾里南街东侧分开。二者间的停车通道在地图上分别与两幅路共用节点。
    main, parallel, aisle = 1167972394, 207151700, 426706241
    offset = origin(scene["tiles"], zone("dl3"))
    raw = {}
    for way, tags, coords in read(source / "dl.gz"):
        if way in (main, parallel, aisle):
            raw[way] = sh.LineString(np.asarray(coords) * 0.01 - offset)
            if way in (main, parallel) and (tags.get("ref"), tags.get("lanes")) != ("G228", "3"):
                raise ValueError("黄海东路等级或车道数发生变化")
    roads = scene["roads"]
    if not all(roads[i]["name"] == "黄海东路" and roads[i]["one"] for i in [2548, 2549]):
        raise ValueError("请核实行车图中的黄海东路编号")
    opposing = sh.Point(np.asarray(roads[2549]["points"][:3:2]) * 0.01)
    if raw[parallel].distance(opposing) > 0.06:
        raise ValueError("另一幅黄海东路与原地图不符")
    stop = raw[main].project(opposing)
    crossing, terminal = [sh.Point(p) for p in list(raw[aisle].coords)[-2:]]
    if raw[main].distance(terminal) > 0.01 or raw[parallel].distance(crossing) > 0.01:
        raise ValueError("停车通道未对准两幅黄海东路")
    additions = [
        extend_end(scene, 2548, raw[main], stop, [raw[main].project(terminal)]),
        extend_end(
            scene,
            2237,
            raw[aisle],
            raw[aisle].length,
            [raw[aisle].project(crossing), raw[aisle].length],
        ),
    ]
    return dict(line="dl3", ways=[main, parallel, aisle], roads=additions)


@lru_cache(maxsize=1)
def source_lines(source, city):
    features = {}
    seen = set()
    common = set()
    for way, tags, coords in read(source / f"{city}.gz"):
        if not tags.get("highway"):
            continue
        features[way] = tags, coords
        for pair in coords:
            point = tuple(pair)
            if point in seen:
                common.add(point)
            seen.add(point)
    return features, common


def original_line(offset, records, way, road, start, end, reverse=False):
    features, common = records
    tags, coords = features[way]
    if tags.get("tunnel") or tags.get("bridge"):
        raise ValueError(f"{way} 原图桥隧不能作为地面接线")
    if (tags.get("name") or tags.get("ref") or "") != (road["name"] or road["ref"]):
        raise ValueError(f"{way} 道路名称已变化，请查原图")
    curve = sh.LineString(np.asarray(coords) * 0.01 - offset)
    if reverse or (end is not None and curve.project(start) > curve.project(end)):
        coords = coords[::-1]
        curve = sh.reverse(curve)
    station = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(curve.coords, axis=0), axis=1))]
    intersections = [d for pair, d in zip(coords, station, strict=True) if tuple(pair) in common]
    return curve, intersections


def endpoint(road, first):
    point = road["points"][:3] if first else road["points"][-5:-2]
    return sh.Point(point[0] * 0.01, point[2] * 0.01)


def rejoin_branch(scene, offset, records, node_ids, item):
    """只延伸到同一 OSM 节点已经落在本图主路上的地方。严禁将横跨但分层的道路并为平交。"""
    row, side, way, target, other, node = item
    roads = scene["roads"]
    first, second = roads[row], roads[target]
    if first["bridge"] or second["bridge"] or first.get("underpass") or second.get("underpass"):
        raise ValueError(f"{way} 与 {other} 需按桥隧分层")
    if way == other or node not in node_ids[way] or node not in node_ids[other]:
        raise ValueError(f"{way} 和 {other} 不共用原图节点 {node}")
    features, _ = records
    if any(features[n][0].get(k) for n in (way, other) for k in ("bridge", "tunnel")):
        raise ValueError("原图桥隧不能作为地面岔口")
    q, p = [features[w][1][node_ids[w].index(node)] for w in (way, other)]
    if q != p:
        raise ValueError("共用原图节点的厘米坐标不一致")
    stop = sh.Point(np.asarray(q) * 0.01 - offset)
    centers = np.reshape(second["points"], (-1, 5))[:, [0, 2]] * 0.01
    if sh.LineString(centers).distance(stop) > 0.225:
        raise ValueError(f"{way} 未在 {other} 找到实铺接线")
    start = endpoint(first, side < 0)
    curve, crossings = original_line(offset, records, way, first, start, stop)
    end = curve.project(stop)
    if end <= curve.project(start):
        raise ValueError(f"{way} 岔口方向不符")
    addition = extend_end(scene, row, curve, end, crossings, prepend=side < 0)
    return dict(
        addition, kind="junction", way=way, side=side, target=target, other=other, node=node
    )


def riverside_path(scene, track):
    """中坝弯道沿 OSM 1198300368 低水位影像中的窄路布置。按道路两侧的水面边界接坡。"""
    road = scene["roads"][1102]
    rows = np.reshape(road["points"], (-1, 5))
    if road["width"] != 4 or road["bridge"] or rows[0, 0] != 824924:
        raise ValueError("雅巴洞沿江服务路编号或外形已变化")
    center = sh.LineString(rows[:, [0, 2]] * 0.01)
    level, water = max(water_areas(track), key=lambda pair: pair[1].intersection(center).length)
    wetted = center.intersection(water)
    if not 140 < wetted.length < 142:
        raise ValueError("中坝岛岸轮廓已变化")
    interval = center.intersection(water.buffer(road["width"] * 0.5 + 2.5))
    meters = sh.line_locate_point(center, sh.points(sh.get_coordinates(interval)))
    begin, end = meters.min(), meters.max()
    distance = rows[:, 3] * 0.01
    blend = smooth((distance - begin + 70) / 70) * smooth((end + 70 - distance) / 70)
    rise = 0.32 * np.sin(np.pi * np.clip((distance - begin) / (end - begin), 0.0, 1.0)) ** 2
    surface = level + 1.46 + rise
    rows[:, 1] = np.rint(rows[:, 1] + blend * np.maximum(0, surface * 100 - rows[:, 1]))
    road["points"] = rows.ravel().tolist()


def approach_section(records, offset, bridges):
    """用大堤路两座高架桥的同侧桥头确定四幅路的共同出图断面。"""
    oncoming, returning = (records[0][way] for way in bridges)
    if not all(
        tags.get("bridge") == "yes" and tags.get("name") == "大堤路快速路"
        for tags, _ in (oncoming, returning)
    ):
        raise ValueError("大堤路快速路的高架桥范围已改变")
    points = np.array([oncoming[1][-1], returning[1][0]]) * 0.01 - offset
    cross = points[0] - points[1]
    cross /= np.linalg.norm(cross)
    along = np.array([-cross[1], cross[0]])
    if along @ (points[0] - (np.array(oncoming[1][-2]) * 0.01 - offset)) < 0:
        along = -along
    # 只接到桥头前的地面道路，不能把图外高架当成普通地面路继续铺过去。
    center = points.mean(axis=0) + 14 * along
    return sh.LineString([center - 30 * cross, center + 30 * cross])


def extend_scene(line, scene, source, heights, scope, track):
    offset = origin(scene["tiles"], zone(line))
    extend_ground(scene["tiles"], line, scope["tiles"], heights, track)
    records = source_lines(source, line[:2])
    roads = scene["roads"]
    changes = []
    if line == "dl3":
        entry = huanghai(scene, source)
        main, opposite, aisle = entry["ways"]
        large, small = entry["roads"]
        changes.extend(
            [
                dict(large, kind="paired", way=main, opposite=opposite),
                dict(small, kind="aisle", way=aisle),
            ]
        )
    for road_id, next_id, way in scope["links"]:
        road = roads[road_id]
        other = roads[next_id]
        if any(road[k] != other[k] for k in ("one", "lanes", "rank", "width", "bridge")):
            raise ValueError(f"{line} 原图 {way} 两段道路等级不一致")
        start, end = endpoint(road, False), endpoint(other, True)
        curve, intersections = original_line(offset, records, way, road, start, end)
        tolerance = 0.66
        if way in CURVED_GAPS:
            for segment, which in ((road, slice(-7, None)), (other, slice(None, 7))):
                samples = np.reshape(segment["points"], (-1, 5))[which, :3:2] * 0.01
                if np.quantile(sh.distance(sh.points(samples), curve), 0.6) > 1.05:
                    raise ValueError("弯道接线不能确认来自同一条路")
            tolerance = 1.16
        addition = extend_end(
            scene,
            road_id,
            curve,
            curve.project(end),
            intersections,
            join=next_id,
            tolerance=tolerance,
            curved_bank=way == 1198300368,
        )
        changes.append(dict(addition, kind="link", way=way, target=next_id))
    cut = approach_section(records, offset, scope["approach"]) if "approach" in scope else None
    for road_id, side, other_id, way in scope["pairs"]:
        road = roads[road_id]
        other = roads[other_id]
        if not (road["one"] and other["one"] and road["name"] == other["name"]):
            raise ValueError(f"{line} 原图 {way} 分幅道路方向不符")
        start = endpoint(road, side < 0)
        opposite = endpoint(other, side > 0)
        curve, intersections = original_line(
            offset, records, way, road, start, None, reverse=side < 0
        )
        if cut is not None:
            hit = curve.intersection(cut)
            if not isinstance(hit, sh.Point) or hit.is_empty:
                raise ValueError(f"{way} 不能到达共用出图断面")
            stop = curve.project(hit)
        else:
            stop = curve.project(opposite)
            if curve.length - stop <= 15:
                stop = curve.length
        addition = extend_end(scene, road_id, curve, stop, intersections, prepend=side < 0)
        if side < 0:
            for record in changes:
                if record["road"] == road_id:
                    record["first"] += addition["added"]
        changes.append(dict(addition, kind="paired", way=way, side=side, target=other_id))
    node_ids = dict(read(source / f"{line[:2]}.nodes.gz"))
    for item in scope["junctions"]:
        addition = rejoin_branch(scene, offset, records, node_ids, item)
        if addition["side"] < 0:
            for record in changes:
                if record["road"] == addition["road"]:
                    record["first"] += addition["added"]
        changes.append(addition)
    if line == "cqloop":
        riverside_path(scene, track)
    return dict(line=line, tiles=scope["tiles"], sections=changes)


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("api", type=Path)
    parser.add_argument("source", type=Path)
    parser.add_argument("heights", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("lines", nargs="*")
    args = parser.parse_args()
    catalog = read(Path(__file__).with_name("fringe-routes.json"))
    tracks = read(args.api / "tracks.json")
    args.output.mkdir()
    summary = {}
    for name in args.lines or catalog:
        data = read(args.api / "scenes" / (name + ".gz"))
        detail = extend_scene(name, data, args.source, args.heights, catalog[name], tracks[name])
        save(args.output / (name + ".gz"), data)
        summary[name] = detail
        print(name, len(detail["tiles"]), "块地形", len(detail["sections"]), "处接线", flush=True)
    (args.output / "sections.json").write_bytes(
        orjson.dumps(summary, option=orjson.OPT_INDENT_2) + b"\n"
    )
