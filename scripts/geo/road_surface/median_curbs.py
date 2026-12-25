"""对分幅主路接岔口时提前结束的内侧路缘，按最终铺装的真实外沿决定能否延长。"""

from argparse import ArgumentParser
from pathlib import Path

import numpy as np
import shapely as sh

from medians import street_rims
from obstacles import polygons
from rendered import Rendered, rails
from streets import GRID, align
from survey import read, save


def possible(scene, plan):
    head, owner, xy, y, normal, plain, rim = street_rims(scene["roads"], plan)
    flags = np.asarray(plan["flags"])
    previous = np.r_[0, flags[:-1]]
    left = (previous[:-1] & 1) != 0
    right = (flags[1:] & 1) != 0
    divided = np.asarray(
        [
            bool(row.get("one") and row["rank"] >= 3 and not row.get("dirt"))
            for row in scene["roads"]
        ]
    )
    keep = plain & divided[owner[:-1]] & (left ^ right)
    # 只处理普通路段孤立的一处内侧收口。保留护栏、桥孔、隧道端和连续的侧向开口。
    keep &= (flags[:-1] & (1 | 2 | 4 | 16 | 32 | 64 | 128)) == 2
    keep &= np.where(right, (previous[:-1] & 2) == 0, (flags[1:] & 2) == 0)
    keep &= np.arange(len(keep)) > head[owner[:-1]]
    skip = {p["row"] for p in plan.get("endAreas", [])}
    skip.update(entry[0] for entry in plan.get("courtTies", []))
    skip.update(np.asarray(plan.get("trim", []), int).reshape(-1, 4)[:, 0])
    skip.update(entry[0] for entry in plan.get("portals", []))
    for i in np.flatnonzero(keep):
        row = int(owner[i])
        if row in skip:
            continue
        inside = rim[i : i + 2, 0]
        length = np.linalg.norm(inside[1] - inside[0])
        if not 0.6 < length < 9.0:
            continue
        # 直段宽 28 厘米，街角收成 14.7 厘米。与 Three.js 使用同一坐标量化顺序。
        side = normal[i : i + 2]
        half = scene["roads"][row]["width"] * 0.5
        outer = align(xy[i : i + 2] - side * (half + 0.28))
        end = int(right[i])
        outer[end] = inside[end] - np.floor(1000 * side[end] + 0.5) * 0.000147
        outer = outer.astype(np.float32).astype(float)
        patch = sh.Polygon(np.vstack([inside, outer[::-1]]))
        if patch.is_valid and patch.area > length * 0.16:
            yield int(i), row, int(i - head[row]), patch, y[i : i + 2]


def clear(footprint, height, road):
    candidates = road.tree.query(footprint)
    nearby = (road.hi[candidates, 1] > height.min() - 5.28) & (
        road.lo[candidates, 1] < height.max() + 0.94
    )
    adjacent = sh.polygons(road.faces[candidates[nearby]][:, :, [0, 2]])
    return not np.any(sh.area(sh.intersection(adjacent, footprint)) > 1e-8)


def restore(api, source, drawn, plans, output, key):
    plan = read(plans / (key + ".gz"))
    if "medianReturns" in plan:
        raise ValueError(f"{key} 已处理过分隔带收口")
    scene = read(api / "scenes" / (key + ".gz"))
    road = Rendered(drawn / (key + ".rendered"))
    sweep, _ = rails(source / (key + ".corridor"))
    excluded = [*sh.polygons(sweep[:, :, [0, 2]])]
    buildings = read(source / (key + ".sites.gz"))
    if buildings:
        excluded.extend(polygons(buildings))
    for site in plan.get("sites", {}).values():
        for field in site.get("grounds", []):
            for patch in [field, *field.get("walks", [])]:
                xy = np.asarray(patch["vertices"]).reshape(-1, 3)[:, [0, 2]] / GRID
                excluded.extend(sh.polygons(xy[np.asarray(patch["faces"]).reshape(-1, 3)]))
        for marker in site.get("signs", []):
            if marker.get("sign"):
                x, _, z, _ = marker["sign"]
                excluded.append(sh.Point(x, z).buffer(0.52))
    reserved = sh.STRtree(excluded)
    restored = []
    for i, row, segment, footprint, height in possible(scene, plan):
        if len(reserved.query(footprint, predicate="dwithin", distance=0.28)):
            continue
        if not clear(footprint, height, road):
            continue
        plan["flags"][i] &= ~2
        restored.append([row, segment])
    if restored:
        plan["medianReturns"] = restored
    save(output / (key + ".gz"), plan)
    print(key, len(restored), "段内侧路缘接回路口", flush=True)


if __name__ == "__main__":
    parser = ArgumentParser()
    for key in ("api", "source", "drawn", "plans", "output"):
        parser.add_argument(key, type=Path)
    parser.add_argument("lines", nargs="+")
    args = parser.parse_args()
    args.output.mkdir()
    for line in args.lines:
        restore(args.api, args.source, args.drawn, args.plans, args.output, line)
