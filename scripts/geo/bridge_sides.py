"""用独立绘制的边坡和挡墙复查高架。没有侧面标注，不能据此认定是桥或路堑。"""

from argparse import ArgumentParser
from pathlib import Path

import numpy as np
import orjson
import osmium as osm
from pyproj import Transformer
from scipy.spatial import cKDTree

from bridge_directions import PAIRS
from bridge_inventory import elevated_hint, read

FILTERS = (
    ("man_made", "embankment"), ("barrier", "retaining_wall"), ("man_made", "dyke"),
    ("barrier", "noise_barrier"), ("noise_barrier", "yes"),
)
SLOPES = (555489372, 555489373)
WALLS = (555489375, 555489376)
RAILS = (555489369, 1214452161)


def axis(profile):
    track = np.asarray(profile["track"])
    meters = np.arange(profile["at"][-1]) + .5
    xy = np.column_stack([np.interp(meters, track[:, 0], track[:, col]) for col in (1, 2)])
    unit = np.gradient(xy, axis=0)
    unit /= np.maximum(1e-10, np.linalg.norm(unit, axis=1))[:, None]
    return xy, unit, cKDTree(xy), xy.min(axis=0), xy.max(axis=0)


def parallels(grid, coords, lengths):
    """以不超过一米的间距采样，偏距正值表示位于线路正向的左边。"""
    xy, unit, tree, minimum, maximum = grid
    if (coords.max(axis=0) < minimum - 26).any() or (coords.min(axis=0) > maximum + 26).any():
        return
    if np.min(tree.query(coords)[0]) > 26 + lengths.max() / 2:
        return
    divisions = np.ceil(lengths).astype(int)
    index = np.repeat(np.arange(len(lengths)), divisions)
    fraction = (np.arange(len(index)) + .5 - np.r_[0, np.cumsum(divisions)][index]) / divisions[index]
    vector = coords[index+1] - coords[index]
    samples = coords[index] + vector * fraction[:, None]
    dist, closest = tree.query(samples)
    tangent = np.sum(unit[closest] * vector, axis=1) / lengths[index]
    delta = samples - xy[closest]
    side = unit[closest, 0] * delta[:, 1] - unit[closest, 1] * delta[:, 0]
    aligned = (dist <= 25) & (np.abs(tangent) >= .91)
    groups = np.flatnonzero(np.diff(np.r_[False, aligned, False])).reshape(-1, 2)
    for first, last in groups:
        points = closest[first:last]
        start, end = int(points.min()), int(points.max()) + 1
        # 排除短切线和最近点在相邻平行段间跳跃的情况。
        if end - start < 15 or end - start > last - first + 10:
            continue
        offset = round(float(np.median(side[first:last])), 2)
        direction = 1 if np.median(tangent[first:last]) > 0 else -1
        yield start, end, offset, direction


def walls_and_tracks(source):
    stream = osm.FileProcessor(str(source), osm.osm.WAY)
    refs = SLOPES + WALLS + RAILS
    nodes = {}
    for way in stream.with_filter(osm.filter.IdFilter(list(refs))):
        if way.id in RAILS:
            assert way.tags.get("railway") == "subway" and elevated_hint(way.tags) == "other"
            assert way.tags.get("tunnel") in (None, "no")
        elif way.id in WALLS:
            assert way.tags.get("barrier") == "wall"
        else:
            assert way.tags.get("man_made") == "embankment"
        nodes[way.id] = [way.nodes[0].ref, way.nodes[-1].ref]
    assert set(nodes) == set(refs)
    left, right = (nodes[ref] for ref in SLOPES)
    assert set(nodes[WALLS[0]]) == {left[0], right[1]}
    assert set(nodes[WALLS[1]]) == {left[1], right[0]}
    return [dict(ref=ref, ends=nodes[ref]) for ref in refs]


def verify(source, archive, report):
    directory = Path(__file__).resolve().parents[2] / "docs/map-update"
    evidence = read(directory / "bridge-audit.json")
    lines = {row["id"]: row for row in evidence["lines"]}
    raw = read(archive / "tracks.json")
    for folder in ("dalian", "cqdata"):
        raw.update(read(archive / folder / "tracks.json"))
    assert set(raw) == set(lines) == {key for group in PAIRS.values() for key in group}
    results = {key: [] for key in raw}
    counts = {}
    for region, group in PAIRS.items():
        project = Transformer.from_crs(4326, 32648 if region == "chongqing" else 32651, always_xy=True).transform
        grids = {key: axis(raw[key]) for key in group}
        stream = osm.FileProcessor(str(source / (region + ".osm.pbf"))).with_locations()
        stream = stream.with_filter(osm.filter.EntityFilter(osm.osm.WAY))
        counts[region] = 0
        for way in stream.with_filter(osm.filter.TagFilter(*FILTERS)):
            if len(way.nodes) < 2:
                continue
            counts[region] += 1
            coords = np.array([project(node.lon, node.lat) for node in way.nodes])
            lengths = np.linalg.norm(np.diff(coords, axis=0), axis=1)
            if lengths.sum() < 10:
                continue
            kind = next(value if field != "noise_barrier" else field
                        for field, value in FILTERS if way.tags.get(field) == value)
            for key, grid in grids.items():
                for a, b, offset, sign in parallels(grid, coords, lengths):
                    line = lines[key]
                    spans = line["spans"] + line["returnSurvey"]["spans"]
                    deck = any(x < b and y > a for x, y in spans)
                    row = dict(ref=way.id, kind=kind, start=a, end=b, offset=offset, direction=sign, deck=deck)
                    if kind == "embankment":
                        # OSM 的 man_made=embankment 以线的右侧为低侧。
                        row["lowerTowardsTracks"] = offset * sign > 0
                    results[key].append(row)
        print(region, len(group), "条线路，检索", counts[region], "条独立侧向构筑物", flush=True)

    pairs = []
    for key, rows in results.items():
        for left in rows:
            if left["offset"] <= 0 or not left.get("lowerTowardsTracks"):
                continue
            for right in rows:
                if right["offset"] >= 0 or not right.get("lowerTowardsTracks"):
                    continue
                start = max(left["start"], right["start"])
                end = min(left["end"], right["end"])
                if end - start >= 15:
                    pairs.append(dict(line=key, start=start, end=end, left=left["ref"], right=right["ref"]))
    assert pairs == [dict(line="cq6", start=47119, end=47216, left=SLOPES[0], right=SLOPES[1])]
    assert all(not row["deck"] for row in results["cq6"])
    nodes = walls_and_tracks(source / "chongqing.osm.pbf")
    summary = dict(lines=len(results), candidates=counts, sides=sum(map(len, results.values())),
                   paired=len(pairs), overlap=sum(row["end"]-row["start"] for row in pairs))
    assert summary["lines"] == 39 and summary["sides"] == 5
    if report:
        data = dict(source=evidence["source"], summary=summary, pairs=pairs, endNodes=nodes, lines=results)
        (directory / "bridge-sides.json").write_bytes(orjson.dumps(data, option=orjson.OPT_INDENT_2) + b"\n")
    print(summary)


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("source", type=Path, help="三份原始 PBF 所在目录")
    parser.add_argument("archive", type=Path, help="解包后的测绘轨迹目录")
    parser.add_argument("--report", action="store_true")
    verify(**vars(parser.parse_args()))
