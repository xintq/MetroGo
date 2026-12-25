"""对照 FABDEM 反查异常水平的地面路段。天然平地、跨河桥面及不同方向的坡地分开处理。"""

from argparse import ArgumentParser
from collections import defaultdict
from pathlib import Path

import numpy as np
import orjson

from end_grades import paired_ends
from station_build import stations
from station_furniture import level_tiles
from station_verify import paths
from streets import norm, splice
from survey import Terrain, elevations, origin, read, zone


def windows(coords):
    """以实走里程做等距断面。长路分为约 60 至 90 米的重叠窗口。"""
    distances = np.r_[0.0, np.cumsum(norm(np.diff(coords, axis=0)))]
    length = distances[-1]
    if length < 60.0:
        return
    reach = min(length, 90.0)
    for start in np.linspace(0.0, length - reach, 1 + int(np.ceil((length - reach) / 30))):
        sample = np.linspace(start, start + reach, 7)
        yield np.column_stack([np.interp(sample, distances, v) for v in coords.T]), reach


def flat_chains(xyz, owner, first, last, one_way):
    """按实际连接关系续量平坡。两段均不到 60 米的路也可能合成一个长平段。"""
    starts = np.flatnonzero(owner[1:] == owner[:-1])
    _, _, _, left, right = paired_ends(xyz[:, [0, 2]], xyz[:, 1], starts, owner, one_way)
    ends = set(left) | set(right)
    pieces = {}
    for i, j in zip(first, last, strict=True):
        if i in ends or j in ends:
            pieces[i], pieces[j] = j, i
        else:
            yield [(i, j)]

    links = {}
    for a, b in zip(left, right, strict=True):
        if a in pieces and b in pieces and abs(xyz[a, 1] - xyz[b, 1]) < 0.015:
            links[a], links[b] = b, a
    # 先从两端开放的道路出发，再处理闭环。反向录入的双行道按相接端取点。
    for start in sorted(pieces, key=lambda node: (node in links, node)):
        if start not in pieces:
            continue
        chain = []
        while start in pieces:
            stop = pieces.pop(start)
            pieces.pop(stop)
            chain.append((start, stop))
            start = links.get(stop)
        yield chain


def driving(data, plan):
    rows = data["roads"]
    for idx, last in plan.get("truncated", []):
        rows[idx]["points"] = rows[idx]["points"][: 5 * (last + 1)]
    raw = [np.asarray(r["points"]).reshape(-1, 5) for r in rows]
    head, _, owner = splice(raw)
    survey = np.vstack(raw)
    xyz = survey[:, :3] * 0.01
    for i, row in enumerate(rows):
        for point, entry in row.get("transitions", {}).items():
            xyz[head[i] + int(point), 1] = entry["y"]
    xyz[:, 1] += np.asarray(plan["delta"]) * 0.001
    used = np.array(
        [not r["bridge"] and not r.get("retired") and not r.get("underpass") for r in rows]
    )
    used[plan["omit"]] = False
    for berth in plan.get("quays", []):
        if berth["first"] == 0:
            used[berth["row"]] = False
    ground = used[owner] & ((survey[:, 4].astype(int) & 64) == 0)
    same = (owner[:-1] == owner[1:]) & ground[:-1] & ground[1:]
    run = np.diff(survey[:, 3]) * 0.01
    low = np.abs(np.diff(xyz[:, 1])) < run * 0.002
    flat = np.r_[False, same & low, False]
    starts = np.flatnonzero(flat[1:] & ~flat[:-1])
    ends = np.flatnonzero(~flat[1:] & flat[:-1])
    one_way = np.asarray([r["one"] for r in rows])
    distance = np.r_[0.0, np.cumsum(norm(np.diff(xyz[:, [0, 2]], axis=0)))]
    for chain in flat_chains(xyz, owner, starts, ends, one_way):
        if sum(abs(distance[j] - distance[i]) for i, j in chain) < 60.0 - 1e-6:
            continue
        labels, pieces = [], []
        for i, j in chain:
            road = int(owner[i])
            labels.append((road, int(i - head[road]), int(j - head[road])))
            span = xyz[min(i, j) : max(i, j) + 1, [0, 2]]
            if j < i:
                span = span[::-1]
            pieces.append(span[1:] if pieces else span)
        yield labels if len(labels) > 1 else labels[0], np.concatenate(pieces)


def district(data):
    plans = next((t["stationPaving"] for t in data["tiles"].values() if t.get("stationPaving")), [])
    streets = paths(data, plans)[0]
    if not streets:
        return
    rows = np.array([row for _, _, row in streets])
    xz = rows[:, [1, 3, 4, 6]].reshape(-1, 2, 2)
    length = norm(xz[:, 1] - xz[:, 0])
    taps = xz[:, 0, None] + np.diff(xz, axis=1) * np.linspace(0, 1, 9)[None, :, None]
    bed = level_tiles(data, plans[0]) if plans else data["tiles"]
    h = elevations(bed, taps.reshape(-1, 2)).reshape(-1, 9)
    flat = np.max(np.abs(np.diff(h, axis=1)), axis=1) < length * 0.002 / 8.0
    arms = defaultdict(list)
    for row in np.flatnonzero(flat):
        for end in (0, 1):
            arms[tuple(xz[row, end])].append((row, end))
    visited = set()
    for start, ways in arms.items():
        for segment, side in ways:
            if segment in visited:
                continue
            # 从中间起步时两头都要走，遇到分流口停止，不能把一条横街算成上坡延续。
            points = [start, tuple(xz[segment, 1 - side])]
            visited.add(segment)
            for _ in range(2):
                while len(arms[points[-1]]) == 2:
                    extra = [(i, s) for i, s in arms[points[-1]] if i not in visited]
                    if len(extra) != 1:
                        break
                    i, s = extra[0]
                    visited.add(i)
                    points.append(tuple(xz[i, 1 - s]))
                points.reverse()
            yield streets[segment][:2], np.asarray(points)


def compare(dem, line, data, runs):
    profiles = []
    count = joined = 0
    for label, coords in runs:
        old = len(profiles)
        for xy, run in windows(coords):
            profiles.append((label, xy, run))
        count += len(profiles) > old
        joined += isinstance(label, list) and len(profiles) > old
    if not profiles:
        return dict(runs=0, joined=0, windows=0, probes=0, suspect=[], unavailable=0)
    axis = np.stack([r[1] for r in profiles])
    tangent = np.gradient(axis, axis=1)
    right = (
        tangent[:, :, [1, 0]]
        * [-1.0, 1.0]
        / np.maximum(0.001, np.linalg.norm(tangent, axis=2, keepdims=True))
    )
    probes = axis[:, None] + right[:, None] * np.array([0.0, -7.0, 7.0])[None, :, None, None]
    offset = origin(data["tiles"], zone(line))
    height = dem.heights(probes.reshape(-1, 2) + offset, zone(line), "fabdem").reshape(-1, 3, 7)
    side = height[:, :, -1] - height[:, :, 0]
    trend = np.median(side, axis=1)
    run = np.array([row[2] for row in profiles])
    residual = np.max(
        abs(height - np.linspace(height[:, :, 0], height[:, :, -1], 7, axis=2)), axis=(1, 2)
    )
    match = (np.abs(trend) > 2.0) & (abs(trend / run) > 0.015) & (abs(trend / run) < 0.12)
    match &= (np.min(side * np.sign(trend[:, None]), axis=1) > 1.5) & (residual < 1.6)
    suspect = []
    for j in np.flatnonzero(match):
        suspect.append(
            dict(
                row=profiles[j][0],
                first=axis[j, 0].round(2).tolist(),
                last=axis[j, -1].round(2).tolist(),
                trend=round(float(trend[j]), 3),
                height=height[j].round(2).tolist(),
            )
        )
    return dict(
        runs=count,
        joined=joined,
        windows=len(profiles),
        probes=height.size,
        suspect=suspect,
        unavailable=int((~np.isfinite(height)).sum()),
    )


def summary(rows):
    counts = {
        k: sum(r[k] for r in rows.values())
        for k in ("runs", "joined", "windows", "probes", "unavailable")
    }
    counts["flagged"] = sum(len(r["suspect"]) for r in rows.values())
    return dict(total=counts, entries=rows)


def main():
    parser = ArgumentParser()
    parser.add_argument("api", type=Path)
    parser.add_argument("terrain", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--paving", type=Path)
    parser.add_argument("--places", type=Path)
    args = parser.parse_args()
    dem = Terrain(args.terrain)
    paving = args.paving or args.api / "paving"
    areas = args.places or args.api / "places"
    routes, districts = {}, {}
    for filename in sorted((args.api / "scenes").glob("*.gz")):
        data, plan = read(filename), read(paving / filename.name)
        routes[filename.stem] = compare(dem, filename.stem, data, driving(data, plan))
    print("行车图长平段", summary(routes)["total"], flush=True)
    for n, label in stations(args.api).items():
        site = read(areas / f"{n}.gz")
        report = compare(dem, site["rail"]["line"], site, district(site))
        districts[str(n)] = dict(station=label, **report)
    print("站外长平段", summary(districts)["total"])
    result = dict(source="FABDEM", driving=summary(routes), stations=summary(districts))
    with args.output.open("xb") as file:
        file.write(orjson.dumps(result, option=orjson.OPT_INDENT_2) + b"\n")


if __name__ == "__main__":
    main()
