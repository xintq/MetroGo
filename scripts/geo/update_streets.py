"""对同一批站心比较两版 OSM 道路。只在独立目录生成受影响的站区。"""
from argparse import ArgumentParser
from collections import Counter
import gzip
from pathlib import Path

import numpy as np
import orjson
from scipy.spatial import cKDTree

from extend_station_roads import OUTER, append_links
from region_profile import TRAMS
from station_ways import RADIUS, extract, replace_roads


def load_json(file_name):
    return orjson.loads(file_name.read_bytes())


def save_json(file_name, value):
    with file_name.open("xb") as stream:
        stream.write(orjson.dumps(value, option=orjson.OPT_INDENT_2))


class StationRoads:
    def __init__(self, source):
        self.rows = np.load(source, allow_pickle=False)
        midpoints = (self.rows[:, :2] + self.rows[:, 2:4]) * .5
        self.index = cKDTree(midpoints)

    def at(self, center):
        ids = sorted(self.index.query_ball_point(center, OUTER))
        rows = self.rows[ids].copy()
        rows[:, :4] = np.round((rows[:, :4] - np.tile(center, 2)) * [1, -1, 1, -1], 2)
        # 站区数据以厘米为单位，重复的 OSM 路段只铺一遍。
        return rows[np.sort(np.unique(rows, axis=0, return_index=True)[1])]


def road_keys(tiles):
    return Counter((x, z, xx, zz, width, lanes)
                   for tile in tiles.values()
                   for width, x, _, z, xx, _, zz, lanes in tile["r"])


def build(tiles, rows):
    grid = {name: {"c": block["c"], "e": block["e"]} for name, block in tiles.items()}
    # 先按站前半径铺设，再沿共用路口延长。禁止用单独的远端孤段填满整个圆。
    midpoints = (rows[:, :2] + rows[:, 2:4]) * .5
    dist = np.linalg.norm(midpoints, axis=1)
    replace_roads(grid, rows[dist <= RADIUS])
    append_links(grid, rows[dist > RADIUS])
    return grid


def refresh(source, output, old_rows, new_rows, report_file):
    if source.resolve() == output.resolve():
        raise ValueError("道路更新需要独立的输出目录")
    (output / "places").mkdir(parents=True, exist_ok=True)
    original = StationRoads(old_rows)
    updated = StationRoads(new_rows)
    places = load_json(source / "places.json")["places"]
    stations = [s for s in load_json(Path("station-refs.json")) if s.get("center")]
    report = {"checked": len(stations), "stations": []}
    for stop in stations:
        center = np.array(stop["center"])
        previous = original.at(center)
        current = updated.at(center)
        if set(map(tuple, previous)) == set(map(tuple, current)):
            continue
        key = "dltram-" + stop["name"] if TRAMS else stop["key"]
        point = places[key]["point"]
        name = f"{point}.gz"
        data = orjson.loads(gzip.decompress((source / "places" / name).read_bytes()))
        tiles = data["tiles"]
        before = road_keys(tiles)
        baseline = road_keys(build(tiles, previous))
        grid = build(tiles, current)
        after = road_keys(grid)
        entry = {
            "key": key, "point": point, "original": before.total(), "updated": after.total(),
            "added": (after - before).total(), "removed": (before - after).total(),
            "fromNewMap": (after - baseline).total(), "fromOldMap": (baseline - after).total(),
        }
        report["stations"].append(entry)
        print(orjson.dumps(entry).decode(), flush=True)
        if before == after or baseline == after:
            continue
        for tile_key, block in grid.items():
            tiles[tile_key]["r"] = block["r"]
        with (output / "places" / name).open("xb") as stream:
            stream.write(gzip.compress(orjson.dumps(data), compresslevel=6, mtime=0))
    save_json(report_file, report)


if __name__ == "__main__":
    parser = ArgumentParser()
    subcommands = parser.add_subparsers(dest="task", required=True)
    cache = subcommands.add_parser("extract", help="从当前目录的省级地图包提取站区道路片段")
    cache.add_argument("target", type=Path)
    update = subcommands.add_parser("refresh", help="只更新路网发生变化的站区")
    for name in ("source", "output", "old_rows", "new_rows", "report"):
        update.add_argument(name, type=Path)
    arguments = parser.parse_args()
    if arguments.task == "extract":
        stops = [s for s in load_json(Path("station-refs.json")) if s.get("center")]
        roads = extract(cKDTree(np.array([s["center"] for s in stops])))
        with arguments.target.open("xb") as stream:
            np.save(stream, roads)
    else:
        refresh(arguments.source, arguments.output, arguments.old_rows, arguments.new_rows, arguments.report)
