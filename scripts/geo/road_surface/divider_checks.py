"""从驾驶图与最终铺装独立量取分幅断面，区分已分开的车道及仍需共面处理的路口。"""

from argparse import ArgumentParser
from pathlib import Path

import numpy as np
import orjson
import shapely as sh

from medians import street_rims
from streets import GRID, align, dot, norm, project, unit
from surfaces import heights_at
from survey import read


def trim_coverage(paving, plan, xyz, begin, enabled):
    """直接在显卡精度的实铺面上核实所有收窄点，包含斜交洞口的断面端线。"""
    rows = np.reshape(np.asarray(plan.get("trim", ()), int), (-1, 4))
    rows = rows[enabled[rows[:, 0]]]
    points = xyz[begin[rows[:, 0]] + rows[:, 1]]
    limit = np.sqrt(2.0) * 0.5 / GRID + 1.0e-7
    gap = np.full(len(rows), np.inf)
    if len(points):
        centers = sh.points(points[:, [0, 2]])
        i, j = paving.tree.query(centers, predicate="dwithin", distance=0.02)
        floor = heights_at(paving.faces[j], points[i][:, [0, 2]])
        layer = np.abs(floor - points[i, 1]) <= 1.5
        i, j = i[layer], j[layer]
        polygons = sh.polygons(paving.faces[j][:, :, [0, 2]])
        np.minimum.at(gap, i, sh.distance(centers[i], polygons))
    failed = gap > limit
    return dict(
        count=len(rows),
        failed=int(failed.sum()),
        maximum=round(float(np.max(gap, initial=0.0)), 8),
        samples=rows[failed, :2][:12].tolist(),
    )


def outline(rims, i):
    rings = np.concatenate((rims[i], rims[i + 1, ::-1]), axis=1)
    polygons = sh.polygons(rings)
    folded = ~sh.is_valid(polygons)
    if folded.any():
        polygons[folded] = sh.convex_hull(polygons[folded])
    return polygons


def opposite_samples(roads, plan):
    head, owner, xy, y, normal, plain, rim = street_rims(roads, plan)
    labels = np.array([r["name"] or r["ref"] or "" for r in roads])
    divided = np.array(
        [r["one"] and r["lanes"] >= 2 and r["rank"] >= 2 and not r["dirt"] for r in roads]
    )
    candidates = np.flatnonzero(plain & divided[owner[:-1]])
    direction = unit(xy[candidates + 1] - xy[candidates])
    center = (xy[candidates] + xy[candidates + 1]) * 0.5
    strips = sh.linestrings(np.stack((xy[candidates], xy[candidates + 1]), axis=1))
    tree = sh.STRtree(strips)
    left, right = tree.query(sh.points(center), predicate="dwithin", distance=29.0)
    a = owner[candidates[left]]
    b = owner[candidates[right]]
    similar = (a < b) & (labels[a] == labels[b]) & (labels[a] != "")
    similar &= dot(direction[left], direction[right]) < -0.986
    left, right = left[similar], right[similar]
    i, j = candidates[left], candidates[right]
    t, other = project(center[left], xy[j], xy[j + 1])
    across = -dot(other - center[left], normal[i])
    widths = np.array([r["width"] for r in roads])
    half = (widths[owner[i]] + widths[owner[j]]) * 0.5
    height = np.abs(y[j] + t * (y[j + 1] - y[j]) - (y[i] + y[i + 1]) * 0.5)
    # 只比较同层路幅，按垂足取最近的相对车道。不能用两段相邻折线的端点距离替代。
    valid = (height < 1.15) & (across > 0.52 * half) & (across < half - 0.01)
    valid &= (norm(other - center[left]) - across) < 0.5
    order = np.flatnonzero(valid)
    # 路口末端的垂足可能落在下一条折线的延长线上。以有限路幅的真实交片判定是否重叠。
    offsets = normal * (widths[owner] * 0.5)[:, None]
    original = align(np.stack((xy - offsets, xy + offsets), axis=1))
    before_a, before_b = outline(original, i[order]), outline(original, j[order])
    order = order[sh.area(sh.intersection(before_a, before_b)) > 1e-8]
    after_a, after_b = outline(rim, i[order]), outline(rim, j[order])
    distance = sh.distance(after_a, after_b)
    overlap = sh.area(sh.intersection(after_a, after_b))
    # 每段只统计一次。同一幅路两端各与另一幅的某段接近时，以间距较小的一侧为准。
    sorting = np.lexsort((j[order], distance, -overlap, i[order]))
    keep = sorting[np.unique(i[order[sorting]], return_index=True)[1]]
    order = order[keep]
    i, j = i[order], j[order]
    trim = np.zeros((len(xy), 2))
    packed = np.asarray(plan["trim"], int).reshape(-1, 4)
    if len(packed):
        trim[head[packed[:, 0]] + packed[:, 1]] = packed[:, 2:] * 0.001
    reduced = widths[owner] - trim.sum(axis=1)
    lane = reduced / np.array([road["lanes"] for road in roads])[owner]
    flags = np.asarray(plan["flags"])
    together = ((flags[i] & 1) != 0) & ((flags[j] & 1) != 0)
    values = np.column_stack((lane[i], lane[i + 1], lane[j], lane[j + 1]))
    return {
        "first": owner[i],
        "second": owner[j],
        "position": i - head[owner[i]],
        "gap": distance[keep],
        "overlap": overlap[keep],
        "before": across[order] - half[order],
        "lane": values.min(axis=1),
        "changed": (trim[i, 0] + trim[j, 0]) > 0.001,
        "shared": together,
        "length": norm(xy[i + 1] - xy[i]),
    }


def audit(api, plans, line):
    roads = read(api / "scenes" / (line + ".gz"))["roads"]
    plan = read(plans / (line + ".gz"))
    sections = opposite_samples(roads, plan)
    gap = sections["gap"]
    changed = sections["changed"]
    separated = changed & (gap >= 0.01)
    common = ~separated & sections["shared"]
    unaccounted = (sections["overlap"] > 1e-8) & ~common
    pairs = np.stack((sections["first"], sections["second"]), axis=1)
    details = []
    for a, b in np.unique(pairs[separated], axis=0):
        select = (pairs[:, 0] == a) & (pairs[:, 1] == b) & separated
        details.append(
            dict(
                roads=[int(a), int(b)],
                name=roads[a]["name"] or roads[a]["ref"],
                segments=int(select.sum()),
                length=round(float(sections["length"][select].sum()), 2),
                minLane=round(float(sections["lane"][select].min()), 4),
                minGap=round(float(gap[select].min()), 4),
                overlapBefore=round(float(-sections["before"][select].min()), 4),
            )
        )
    if line == "dl3":
        entry = next(r for r in details if r["roads"] == [2548, 2549])
        assert entry["name"] == "黄海东路" and entry["length"] > 355 and entry["minGap"] > 0.3
    problem = np.flatnonzero(unaccounted)
    if len(problem):
        print(
            line,
            "未合并的重叠路面",
            np.column_stack((pairs, sections["position"], gap))[problem[:5]],
            flush=True,
        )
    return dict(
        line=line,
        checked=len(gap),
        pairs=len(details),
        separated=int(separated.sum()),
        length=round(float(sections["length"][separated].sum()), 2),
        merged=int(common.sum()),
        conflicts=len(problem),
        details=details,
    )


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("api", type=Path)
    parser.add_argument("plans", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("lines", nargs="*")
    args = parser.parse_args()
    results = []
    for key in args.lines or sorted(f.stem for f in (args.api / "scenes").glob("*.gz")):
        row = audit(args.api, args.plans, key)
        results.append(row)
        print(
            key,
            row["pairs"],
            "对分幅路",
            row["separated"],
            "段",
            row["conflicts"],
            "处异常",
            flush=True,
        )
    totals = {
        key: sum(row[key] for row in results)
        for key in ("checked", "pairs", "separated", "length", "merged", "conflicts")
    }
    totals["length"] = round(totals["length"], 2)
    data = dict(totals=totals, records=results)
    with args.output.open("xb") as output:
        output.write(orjson.dumps(data, option=orjson.OPT_INDENT_2) + b"\n")
    print(totals)
    if totals["conflicts"]:
        raise ValueError("仍有相向车道重叠且未共同铺装的路段")
