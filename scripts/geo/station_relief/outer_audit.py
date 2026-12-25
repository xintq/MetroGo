"""对站心 490 米内、没有计入主断面范围的行车房屋另行核查。只对照外轮廓完全相同的楼栋。"""
import argparse
from pathlib import Path

import numpy as np
import orjson
from scipy.spatial import cKDTree

from survey import Axis, read


def spans(tile, index):
    low, high = tile["footings"][2*index:2*index+2]
    steps = tile.get("terraces", {}).get(str(index))
    worst = max(row[1]-row[0] for row in steps) if steps else high-low
    return (high-low) * .01, worst * .01


def buildings(tiles):
    for name, tile in tiles.items():
        skip = set(tile.get("railBuildings", ())) | set(tile.get("waterPlots", ()))
        if tile.get("crossingStation"):
            skip.add(tile["crossingStation"]["index"])
        for i, building in enumerate(tile["b"]):
            if i not in skip:
                yield name, i, tuple(building[2:])


def inspect(line, api, previous, profile, stops):
    key = line["id"]
    scene = f"scenes/{key}.gz"
    tiles = read(api/scene)["tiles"]
    source = read(previous/scene)["tiles"]
    original = {(name, ring):i for name, i, ring in buildings(source)}
    axis = Axis(key, profile, tiles, stops)
    centers = axis.normal_points(axis.meters[stops], np.zeros(len(stops)))
    labels = list(buildings(tiles))
    if not labels:
        return [], []
    locations = np.array([np.array(ring).reshape(-1, 2).mean(axis=0) for _, _, ring in labels])
    near, nearest = cKDTree(centers).query(locations+axis.offset)
    meter, side, _, distance, idx = axis.locate(locations+axis.offset)
    inside = axis.in_station_band(meter, distance, idx)
    rows = []
    notable = []
    for pos in np.flatnonzero((near <= 490) & ~inside):
        name, index, ring = labels[pos]
        prior = original.get((name, ring))
        before = spans(source[name], prior) if prior is not None else (np.nan, np.nan)
        after = spans(tiles[name], index)
        rows.append([*before, *after])
        if after[1] > 8 or after[0] > 21 or before[1] > 14 or after[0] - before[0] > 2:
            station = line["stations"][stops[nearest[pos]]]["name"]
            notable.append(dict(line=key, station=station, tile=name, index=index,
                                sideMetres=round(side[pos],1), fromStation=round(near[pos],1),
                                plotMetres=[round(before[0],2),round(after[0],2)],
                                segmentMetres=[round(before[1],2),round(after[1],2)]))
    return rows, notable


def stats(rows):
    data = np.asarray(rows).reshape(-1, 4)
    comparable = data[np.isfinite(data[:, 0])]
    def measures(matrix):
        return dict(plotsOver8=int(np.sum(matrix[:, 0]>8)), segmentsOver8=int(np.sum(matrix[:, 1]>8)),
                    maxPlot=round(matrix[:, 0].max(initial=0.),2),
                    maxSegment=round(matrix[:, 1].max(initial=0.),2),
                    meanPlot=round(matrix[:, 0].mean(),3) if len(matrix) else None)
    return dict(records=len(rows), comparable=len(comparable), original=measures(comparable[:, :2]),
                updated=measures(comparable[:, 2:]), totalAfter=measures(data[:, 2:]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", type=Path, required=True)
    parser.add_argument("--baseline", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    network = read(args.api/"network.json")
    tracks = read(args.api/"tracks.json")
    all_rows = []
    notable = []
    per_line = {}
    for line in network:
        stops = [i for i, s in enumerate(line["stations"]) if s["type"]!="tunnel"]
        if not stops:
            continue
        key = line["id"]
        rows, exceptions = inspect(line, args.api, args.baseline, tracks[key], stops)
        per_line[key] = stats(rows)
        all_rows.extend(rows)
        notable.extend(exceptions)
    assert len(per_line) == 26
    notable.sort(key=lambda item:-item["segmentMetres"][1])
    totals = stats(all_rows)
    print(totals)
    report = dict(radiusMetres=490, totals=totals, perLine=per_line, review=notable)
    args.report.write_bytes(orjson.dumps(report, option=orjson.OPT_INDENT_2 | orjson.OPT_SERIALIZE_NUMPY) + b"\n")


if __name__ == "__main__":
    main()
