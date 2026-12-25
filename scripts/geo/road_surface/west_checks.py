"""独立验收青岛西段临街房屋。按最终路面、开挖后的地形和游戏保留的植株检查。"""

from argparse import ArgumentParser
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import orjson
import shapely as sh

from end_grounds import terrain_faces
from obstacles import plants
from station_finish import get_mesh
from surfaces import heights_at
from west_sites import LINE, restrictions


def buildings(data):
    plots, sections, levels = [], [], []
    for label, first in data.get("westAtlas", {}).items():
        tile = data["tiles"][label]
        if first >= len(tile["b"]) or len(tile["footings"]) != 2 * len(tile["b"]):
            raise ValueError(f"{label} 地基或楼号未匹配")
        for index in range(first, len(tile["b"])):
            ring = np.asarray(tile["b"][index][2:]).reshape(-1, 2)
            plots.append(sh.Polygon(ring))
            terrace = tile.get("terraces", {}).get(str(index))
            if terrace:
                for low, high, *coords in terrace:
                    sections.append(sh.Polygon(np.asarray(coords).reshape(-1, 2)))
                    levels.append((low * 0.01 - 0.38, high * 0.01 + 0.20))
            else:
                low, high = tile["footings"][2 * index : 2 * index + 2]
                sections.append(plots[-1])
                levels.append((low * 0.01 - 0.38, high * 0.01 + 0.20))
    return np.asarray(plots), np.asarray(sections), np.asarray(levels)


def check_bases(terrain, tiles, sections, levels):
    bounds = sh.total_bounds(sections)
    faces = terrain_faces(terrain, tiles, bounds)
    polygons = sh.polygons(faces[:, :, [0, 2]])
    tree = sh.STRtree(polygons)
    depth = np.inf
    grade = np.inf
    probes = 0
    missing = 0
    for start in range(0, len(sections), 256):
        slabs = sections[start : start + 256]
        i, j = tree.query(slabs, predicate="intersects")
        overlaps = sh.intersection(slabs[i], polygons[j])
        xy, parent = sh.get_coordinates(overlaps, return_index=True)
        surface = heights_at(faces[j[parent]], xy)
        limits = levels[start + i[parent]]
        depth = min(depth, float((surface - limits[:, 0]).min()))
        grade = min(grade, float((limits[:, 1] - surface).min()))
        probes += len(surface)
        area = sh.area(slabs)
        covered = np.bincount(i, weights=sh.area(overlaps), minlength=len(slabs))
        # 同一分块边界两侧的单精度顶点允许少量舍入，不能用上方另一层的重叠面积补洞。
        for ref in np.flatnonzero(area - covered > 0.0001):
            left = sh.difference(slabs[ref], sh.union_all(overlaps[i == ref]))
            if not left.buffer(-0.006).is_empty:
                missing += 1
    return dict(
        contacts=probes,
        minimumDepth=round(depth, 5),
        minimumClearance=round(grade, 5),
        missing=missing,
    )


def check_view(api, drawn, key, view, hard, roads):
    data, offset, name = view
    plots, sections, levels = buildings(data)
    if not len(plots):
        return dict(name=name, added=0)
    if not sh.is_valid(plots).all() or not sh.is_valid(sections).all():
        raise ValueError(f"{key} 楼房外轮廓无效")
    with TemporaryDirectory() as work:
        if key == LINE:
            ground = drawn / (LINE + ".ground")
        else:
            ground = Path(work) / "station.ground"
            get_mesh(data, terrain=ground)
        support = check_bases(ground, data["tiles"], sections, levels)
    registry = sh.STRtree(plots)
    i, j = registry.query(plots, predicate="intersects")
    conflicts = int(np.sum(i < j))
    local = sh.transform(plots, lambda points: points + offset)
    _, gaps = roads.query_nearest(local, return_distance=True)
    near = round(float(gaps.min()), 5)
    collisions = len(hard.query(local, predicate="intersects")[0])
    contacts = foliage = omitted = 0
    for tile in data["tiles"].values():
        omitted += sum(len(indices) for indices in tile.get("cnExclude", {}).values())
    for _, _, _, rows in plants(api, key, data["tiles"]):
        centers = sh.points(rows[:, [0, 2]])
        radius = rows[:, 3] * np.where(rows[:, 3] < 3.36, 0.82, 0.61) + 0.55
        hits = registry.query(centers, predicate="dwithin", distance=radius)
        contacts += len(centers)
        foliage += len(hits[0])
    return dict(
        name=name,
        added=len(plots),
        parts=len(sections),
        minimumRoadGap=near,
        buildingOverlap=conflicts,
        railOrOld=collisions,
        treesChecked=contacts,
        excludedTrees=omitted,
        treeConflicts=foliage,
        **support,
    )


def main():
    parser = ArgumentParser()
    parser.add_argument("api", type=Path)
    parser.add_argument("drawn", type=Path)
    parser.add_argument("result", type=Path)
    args = parser.parse_args()
    views, _, _, fixed, roads = restrictions(args.api, args.drawn, reviewing=True)
    records = {}
    failures = []
    for key, view in views.items():
        row = check_view(args.api, args.drawn, key, view, fixed, roads)
        print(key, row, flush=True)
        records[key] = row
        if not row["added"]:
            continue
        if (
            row["minimumRoadGap"] < 1.19
            or row["minimumDepth"] < 0.35
            or row["minimumClearance"] < 0.18
            or any(row[k] for k in ("buildingOverlap", "railOrOld", "treeConflicts", "missing"))
        ):
            failures.append(key)
    with args.result.open("xb") as file:
        file.write(
            orjson.dumps(dict(views=records, failures=failures), option=orjson.OPT_INDENT_2) + b"\n"
        )
    if failures:
        raise AssertionError(f"西段临街建筑与路面尚需复核 {failures}")


if __name__ == "__main__":
    main()
