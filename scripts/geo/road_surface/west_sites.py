"""将青岛 13 号线西段的建筑放回实绘路网两侧。驾驶图和站图共同确定退让范围。"""

from argparse import ArgumentParser
from collections import Counter
import hashlib
from pathlib import Path

import numpy as np
import orjson
import shapely as sh
from shapely.geometry import shape

from end_checks import geometry
from obstacles import plants
from portal_checks import unpack
from rendered import models
from station_clearance import independent
from station_finish import get_mesh
from station_verify import triangles
from survey import Terrain, elevations, origin, read, save, station_id, transform, zone
from west_roofs import OUTCROPS, VERIFIED_ROOFS, align_trees, courtyards, finish, yard_grade

LINE = "qd13"
EPSG = zone(LINE)
RANGE = 745.0
STATION_RADIUS = 520.0
# 留给低层房檐、路缘石和雨棚的水平余量。只在路侧回撤楼角，不改变马路或引桥。
ROAD_MARGIN = 1.24
MINIMUM_AREA = 41.0


def surfaces(faces, offset):
    """实体道路、竖墙及侧面在平面上的投影。竖直面也保留为线段。"""
    if not len(faces):
        return []
    xz = np.asarray(faces, dtype=np.float32)[:, :, [0, 2]].astype(float) + offset
    return sh.convex_hull(sh.polygons(xz))


def objects(matrices, offset):
    if not len(matrices):
        return []
    center = matrices[:, 3, [0, 2]] + offset
    extent = np.abs(matrices[:, :3, [0, 2]]).sum(axis=1) * 0.5
    return sh.box(*(center - extent).T, *(center + extent).T)


def borders(tiles):
    for key, tile in tiles.items():
        points = np.asarray(tile["c"]).reshape(4, 2)
        yield key, sh.Polygon(points[[0, 1, 3, 2]])


def roads_in_view(data, offset, drawn):
    if drawn:
        for kind, _, part in models(drawn / (LINE + ".rendered"), (0, 1, 2, 3, 4, 5)):
            if kind < 2:
                yield surfaces(part, offset)
            else:
                yield objects(part.reshape(-1, 4, 4), offset)
    else:
        mesh = get_mesh(data, models=True, railwork=True)
        for group in ("groups", "sides", "boundaries", "ramps"):
            for layer in mesh[group]:
                yield surfaces(triangles(layer), offset)
        for deck in independent(data, mesh):
            yield surfaces(deck, offset)
        for key in ("members", "railwork", "streetside"):
            if mesh[key]:
                yield objects(np.asarray(mesh[key])[:, 1:].reshape(-1, 4, 4), offset)
    for tile in data["tiles"].values():
        for area in tile.get("streetSites", {}).get("grounds", []):
            for patch in [area, *area.get("walks", [])]:
                yield surfaces(geometry(patch)[2], offset)


def station_views(api, base):
    places = read(api / "places.json")["places"]
    line = next(row for row in read(api / "network.json") if row["id"] == LINE)
    for stop in line["stations"]:
        if stop["type"] == "tunnel":
            continue
        key = station_id(places, line, stop)
        data = read(api / "places" / f"{key}.gz")
        point = origin(data["tiles"], EPSG)
        lon, _ = transform(EPSG, 4326)(point[0], -point[1])
        if lon <= 120.0 + STATION_RADIUS / 89000:
            yield str(key), (data, point - base, stop["name"])


def restrictions(api, drawn, *, reviewing=False):
    driving = read(api / "scenes" / (LINE + ".gz"))
    base = origin(driving["tiles"], EPSG)
    views = {LINE: (driving, np.zeros(2), LINE), **dict(station_views(api, base))}
    track = np.array(read(api / "tracks.json")[LINE]["d"]).reshape(-1, 2).cumsum(axis=0) * 0.01
    axis = sh.LineString(np.vstack(([0.0, 0.0], track)))
    fixed = [axis.buffer(13.5)]
    for tile in driving["tiles"].values():
        for bridge in tile.get("railBridges", []):
            points = np.asarray(bridge["points"])[:, [0, 2]] * 0.01
            fixed.append(sh.LineString(points).buffer(bridge["gap"] * 0.5 + 7.5))
    plan = read(api / "paving" / (LINE + ".gz"))
    _, groups, trees, _ = unpack(plan)
    obstacles = []
    for faces in groups.values():
        if len(faces):
            obstacles.append(surfaces(faces, np.zeros(2)))
    if len(trees):
        obstacles.append(sh.buffer(sh.points(trees[:, [0, 2]]), 4.5))
    for key, (data, offset, _) in views.items():
        # 两套模型均留出车站两侧和站厅楼梯范围。既有房屋也要从两个视角共同去重。
        if key != LINE:
            hall = np.asarray(data["rail"]["rows"])
            points = hall[np.abs(hall[:, 3]) <= 111][:, [0, 2]] + offset
            fixed.append(sh.LineString(points).buffer(18.5))
        if "westAtlas" in data and not reviewing:
            raise ValueError(f"{key} 已有西段补图，请使用原始备份")
        for label, tile in data["tiles"].items():
            end = data.get("westAtlas", {}).get(label, len(tile["b"]))
            for building in tile["b"][:end]:
                fixed.append(
                    sh.Polygon(np.asarray(building[2:]).reshape(-1, 2) + offset).buffer(0.35)
                )
        for batch in roads_in_view(data, offset, drawn if key == LINE else None):
            if len(batch):
                obstacles.append(batch)
    print("沿线及站区实绘构件", len(views), len(fixed), sum(len(b) for b in obstacles), flush=True)
    return views, base, axis, sh.STRtree(fixed), sh.STRtree(np.concatenate(obstacles))


def candidates(source, base, axis, stats):
    heights = read(source / "heights.json.gz")
    project = transform(3857, EPSG)
    for layer in ("open", "polygons"):
        for key, item in read(source / (layer + ".json.gz")).items():
            stats["references"] += 1
            if key in OUTCROPS:
                stats["outcrops"] += 1
                continue
            polygon = shape(item["geometry"])

            # 原图的南北轴向上，游戏南向为正。切到米制后再测离线轨道距离和最小占地。
            def local(xy):
                x, y = project(*xy.T)
                return np.column_stack((x, -y)) - base

            metric = sh.transform(polygon, local)
            if not metric.is_valid:
                metric = metric.buffer(0)
            for part in sh.get_parts(metric):
                if part.geom_type != "Polygon" or not MINIMUM_AREA <= part.area <= 55000:
                    stats["size"] += 1
                    continue
                gap = axis.distance(part.centroid)
                if gap > RANGE or gap > 430 and part.area < 90:
                    stats["outside"] += 1
                    continue
                height = heights.get(key, {}).get("height")
                if not height or not np.isfinite(height):
                    stats["heightMissing"] += 1
                    continue
                if len(part.interiors) and part.area < sh.Polygon(part.exterior).area * 0.93:
                    stats["courtyard"] += 1
                    continue
                roof = sh.Polygon(part.exterior).simplify(0.78, preserve_topology=True)
                if not roof.is_valid or roof.area < MINIMUM_AREA:
                    stats["invalid"] += 1
                    continue
                yield key, layer, round(float(np.clip(height, 3.2, 320.0)), 1), roof


def clear_lot(footprint, roads):
    """轮廓仅在可保留原建筑主体时沿路退让，避免在护坡上留一块孤立的薄墙。"""
    nearby = roads.query(footprint, predicate="dwithin", distance=ROAD_MARGIN + 0.05)
    if not len(nearby):
        return footprint
    occupied = sh.union_all(sh.buffer(roads.geometries[nearby], ROAD_MARGIN + 0.08, quad_segs=3))
    remaining = footprint.difference(occupied)
    if remaining.is_empty:
        return None
    part = max(sh.get_parts(remaining), key=lambda p: p.area)
    if (
        part.geom_type != "Polygon"
        or part.interiors
        or part.area < max(MINIMUM_AREA, footprint.area * 0.76)
    ):
        return None
    simple = part.simplify(0.055, preserve_topology=True)
    if not simple.is_valid or len(roads.query(simple, predicate="dwithin", distance=ROAD_MARGIN)):
        return None
    return simple


def choose(records, hard, roads, stats):
    records.sort(key=lambda r: (r[1], -r[3].area, r[0]))
    footprints = sh.STRtree([r[3] for r in records])
    taken = {}
    for i, (identity, layer, height, polygon) in enumerate(records):
        if len(hard.query(polygon, predicate="intersects")):
            stats["railOrExisting"] += 1
            continue
        roof = clear_lot(polygon, roads)
        if roof is None:
            stats["road"] += 1
            continue
        roof = sh.set_precision(roof, 0.01)
        if roof.geom_type != "Polygon" or not roof.is_valid or roof.area < MINIMUM_AREA:
            stats["invalid"] += 1
            continue
        width = 2 * roof.area / roof.length
        if width < 2.1 or sh.minimum_clearance(roof) < 0.08:
            stats["narrow"] += 1
            continue
        neighbors = footprints.query(roof, predicate="dwithin", distance=0.24)
        if any(j in taken and roof.distance(taken[j]) < 0.20 for j in neighbors):
            stats["duplicate"] += 1
            continue
        if len(hard.query(roof, predicate="intersects")) or len(
            roads.query(roof, predicate="dwithin", distance=1.20)
        ):
            stats["margin"] += 1
            continue
        taken[i] = roof
        stats[layer] += 1
        stats["setbacks"] += int(roof.area < polygon.area - 0.1)
        yield identity, height, roof


def visible_plots(tiles, offset, entries, station):
    labels, shapes = zip(*borders(tiles))
    terrain = sh.STRtree(shapes)
    # 只有地形完整覆盖建筑才放入该视图。平面分块共边可能有厘米级的量化差异。
    cover = sh.union_all(sh.buffer(np.asarray(shapes), 0.07, quad_segs=1))
    sh.prepare(cover)
    for identity, height, polygon in entries:
        center = np.array(polygon.centroid.coords[0]) - offset
        if station and np.linalg.norm(center) > STATION_RADIUS:
            continue
        eligible = terrain.query(sh.Point(center), predicate="intersects")
        if not len(eligible):
            continue
        ring = (np.asarray(polygon.exterior.coords)[:-1] - offset).round(3)
        if not sh.covers(cover, sh.Polygon(ring)):
            continue
        yield labels[int(eligible.min())], identity, height, ring, center


def mask_trees(api, key, tiles, outlines):
    if not outlines:
        return 0
    buildings = sh.STRtree(outlines)
    count = 0
    # 与已有树阵共用排除索引，不删除原始植被，不改变上跨铁路的树木编号。
    for label, group, indices, rows in plants(api, key, tiles):
        radius = rows[:, 3] * np.where(rows[:, 3] < 3.36, 0.82, 0.61) + 0.55
        hit, _ = buildings.query(sh.points(rows[:, [0, 2]]), predicate="dwithin", distance=radius)
        if not len(hit):
            continue
        hidden = tiles[label].setdefault("cnExclude", {})
        skipped = indices[np.unique(hit)].tolist()
        hidden[group] = sorted(set(skipped).union(hidden.get(group, [])))
        count += len(skipped)
    return count


def extend(api, key, view, entries):
    data, offset, name = view
    tiles = data["tiles"]
    source = api / ("scenes" if key == LINE else "places") / (key + ".gz")
    before = {label: len(tile["b"]) for label, tile in tiles.items()}
    new = list(visible_plots(tiles, offset, entries, key != LINE))
    elevation = elevations(tiles, np.array([row[-1] for row in new])) if new else []
    outlines = []
    updates = {}
    for (label, identity, height, ring, _), land in zip(new, elevation):
        if not np.isfinite(land):
            raise ValueError(f"{name} 建筑中心没有地形 {identity}")
        tile = tiles[label]
        index = len(tile["b"])
        tile["b"].append([round(float(land), 2), height, *ring.ravel().tolist()])
        surface = finish(identity)
        if surface:
            tile.setdefault("roofFinish", {})[str(index)] = surface
        updates.setdefault(label, []).append([index, identity])
        outlines.append(sh.Polygon(ring))
    removed = mask_trees(api, key, tiles, outlines)
    report = dict(
        name=name,
        original=sum(before.values()),
        added=len(new),
        excludedTrees=removed,
        originalSHA256=hashlib.sha256(source.read_bytes()).hexdigest(),
        offsets={k: before[k] for k in updates},
        rows=updates,
    )
    return data, report


def main():
    parser = ArgumentParser()
    parser.add_argument("api", type=Path)
    parser.add_argument("drawn", type=Path)
    parser.add_argument("atlas", type=Path)
    parser.add_argument("terrain", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    (args.output / "places").mkdir()
    (args.output / "scenes").mkdir()
    views, base, axis, fixed, roads = restrictions(args.api, args.drawn)
    stats = Counter()
    records = list(candidates(args.atlas, base, axis, stats))
    entries = list(choose(records, fixed, roads, stats))
    tiles = views[LINE][0]["tiles"]
    original = {key: dict(tiles[key]) for key, _ in VERIFIED_ROOFS.values()}
    terrain = Terrain(args.terrain)
    roof = [
        yard_grade(args.api, tiles, entries, roads, fixed, base, terrain, identity)
        for identity in VERIFIED_ROOFS
    ]
    for label, before in original.items():
        stats["replanted"] += align_trees(args.api, args.output, label, tiles[label], before)
    entries = list(courtyards(entries, base, stats))
    print("西海岸建筑", len(records), len(entries), stats, flush=True)
    results = {}
    for key, view in views.items():
        data, info = extend(args.api, key, view, entries)
        results[key] = info
        target = "scenes" if key == LINE else "places"
        if info["added"]:
            save(args.output / target / (key + ".gz"), data)
        print(key, info["name"], info["original"], info["added"], info["excludedTrees"], flush=True)
    save(args.output / "footprints.json.gz", dict(stats=stats, views=results, roof=roof))
    details = dict(
        counts=stats,
        sites={
            k: {field: v[field] for field in ("name", "original", "added", "excludedTrees")}
            for k, v in results.items()
        },
    )
    with (args.output / "selection.json").open("xb") as file:
        file.write(orjson.dumps(details, option=orjson.OPT_INDENT_2) + b"\n")


if __name__ == "__main__":
    main()
