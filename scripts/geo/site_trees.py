"""按更改后的青岛站区和北九水沿线的实景网格重新摆放树木，坐标均为米。"""
from argparse import ArgumentParser
import gzip
from math import cos, sin, tau
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree
from shapely import LineString, Point, STRtree

from cover import local_uv, sample
from site_update import load_json, outline, pack, road_keys, save_json, scene_roads, street_polygon, unpack


def clearance(height):
    # 低矮地被在着色器内放大 2.1 倍。为俯视树冠、风摆和落点量化预留边界。
    return height * (1.7 if height < 1.75 else .83) + .28


def station_obstacles(data):
    tiles = data["tiles"]
    walls = [outline(b) for tile in tiles.values() for b in tile["b"]]
    roads = [street_polygon(row) for row in road_keys(tiles)]
    for _, x, _, z in data["exits"]:
        walls.append(Point(x, z).buffer(4.7))
    if data.get("rail"):
        route = LineString([(x, z) for x, _, z, _ in data["rail"]["rows"]])
        walls.append(route.buffer(10))
    return walls, roads


def route_obstacles(data, origin, center):
    walls = []
    for tile in data["tiles"].values():
        for row in tile["b"]:
            if abs(row[2] - center[0]) < 520 and abs(row[3] - center[1]) < 520:
                walls.append(outline(row))
    tracks = load_json(Path("tracks.json"))["qd11"]["track"]
    walls.append(LineString((np.asarray(tracks)[:, 1:] - origin) * [1, -1]).buffer(10))
    return walls, list(scene_roads(data, center))


class Planting:
    def __init__(self, walls, streets, roots):
        self.walls = STRtree(walls)
        self.streets = STRtree(streets)
        self.roots = cKDTree(roots)
        self.moved = []

    def obstructed(self, xy, radius):
        point = Point(xy)
        if self.walls.query(point, predicate="dwithin", distance=radius).size:
            return True
        return bool(self.streets.query(point, predicate="dwithin", distance=radius + .5).size)

    def available(self, tile, xy, height, snap):
        radius = clearance(height)
        # 优先保留原高度，按距离从近到远在同一地块内搜索，排除陡坎。
        phase = (xy[0] * .367 + xy[1] * .891) % tau
        spacing = max(1.05, height * .38)
        for step in range(1, 25):
            distance = step * 1.5
            for bearing in range(16):
                angle = phase + bearing * tau / 16 + step * .271
                test = snap(xy + distance * np.array([cos(angle), sin(angle)]))
                if self.obstructed(test, radius):
                    continue
                if self.roots.query(test)[0] < spacing:
                    continue
                if any(np.linalg.norm(test - other) < spacing for other in self.moved):
                    continue
                probes = test + np.array([[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]])
                uv = local_uv(tile, probes)
                if uv.min() < 0 or uv.max() > 1:
                    continue
                levels = sample(tile, probes)
                if levels[0] < .6 or np.ptp(levels) > 1.6:
                    continue
                self.moved.append(test)
                return test
        return None

    def move(self, tile, xy, height, snap, street=False):
        if not self.obstructed(xy, clearance(height)):
            return xy, height
        # 旧行道树若无法在街坊内留出整片树冠，改用小乔木或矮灌木，仍要通过同样的净空复核。
        options = [height]
        if street:
            options.extend(h for h in [4.5, 2.1, 1.8] if height > h)
        for size in options:
            position = self.available(tile, xy, size, snap)
            if position is not None:
                return position, size
        raise ValueError(f"落点附近 36 米内缺少空地 {xy}")


def move_station(data):
    trees = []
    for tile in data["tiles"].values():
        for row in tile["t"]:
            trees.append((tile, row, np.array([row[0], row[2]]), row[3]))
        grove = tile.get("grove", [])
        for i in range(0, len(grove), 4):
            trees.append((tile, i, np.array([grove[i], grove[i+2]]) * .1, grove[i+3] * .1))
    planner = Planting(*station_obstacles(data), [xy for _, _, xy, _ in trees])
    shorter = 0
    for tile, source, start, h in trees:
        new, size = planner.move(tile, start, h, lambda pt: np.round(pt, 1), street=True)
        if new is start:
            continue
        x, z = new.tolist()
        y = float(sample(tile, np.array([new]))[0])
        if isinstance(source, list):
            source[:4] = [x, round(y, 2), z, size]
        else:
            tile["grove"][source:source+4] = [round(x*10), round(y*10), round(z*10), round(size*10)]
        if size < h:
            shorter += 1
    return {"examined": len(trees), "moved": len(planner.moved), "shorter": shorter}


def move_woodland(tile, data, api, output):
    # 块内坐标按渲染器读取 Uint16 的方式还原。先量化后做避让检查，移动后再采样地面高程。
    file_name = "woodland/" + tile["forest"] + ".gz"
    raw = gzip.decompress((api / file_name).read_bytes())
    words = np.frombuffer(raw, dtype="<u2").reshape(-1, 4).copy()
    corners = np.asarray(tile["c"]).reshape(-1, 2)
    axes = corners[1:3] - corners[0]
    inverse = np.linalg.inv(axes)
    start = words[:, :2] / 65535 @ axes + corners[0]
    trees = np.asarray([[t[0], t[2]] for t in tile["t"]]).reshape(-1, 2)
    targets = [outline(tile["b"][int(index)]) for index in tile["surveyed"]]
    origin = np.asarray(load_json(Path("tracks.json"))["qd11"]["track"][0][1:])
    center = np.array(targets[0].centroid.coords[0])
    planner = Planting(*route_obstacles(data, origin, center), np.vstack((start, trees)))

    def encode(xy):
        return np.rint((xy - corners[0]) @ inverse * 65535)

    def snap(xy):
        return encode(xy) / 65535 @ axes + corners[0]

    for index in np.flatnonzero(np.linalg.norm(start - center, axis=1) < 78):
        h = int(words[index, 3] >> 2) * .01
        if not any(shape.distance(Point(start[index])) <= clearance(h) for shape in targets):
            continue
        new, _ = planner.move(tile, start[index], h, snap)
        words[index, :2] = encode(new)
        words[index, 2] = round(sample(tile, np.array([new]))[0] * 10)
    destination = output / file_name
    destination.parent.mkdir(exist_ok=True, parents=True)
    with destination.open("xb") as stream:
        stream.write(gzip.compress(words.tobytes(), compresslevel=7, mtime=0))
    return {"file": file_name, "examined": len(start), "moved": len(planner.moved)}


def apply(api, source, output):
    if output.resolve() in (api.resolve(), source.resolve()):
        raise ValueError("请使用独立输出目录")
    results = {}
    # 重庆由 plant.ts 按独立的地类图层和树种重新生成。
    places = load_json(api / "places.json")["places"]
    qingdao = {record["point"] for name, record in places.items() if name.startswith("qd-")}
    for entry in sorted(source.joinpath("places").glob("*.gz")):
        if int(entry.stem) not in qingdao:
            continue
        data = unpack(entry)
        results[entry.stem] = move_station(data)
        pack(output / "places" / entry.name, data)
    data = unpack(source / "scenes/qd11.gz")
    for tile in data["tiles"].values():
        if tile.get("surveyed") and tile.get("forest"):
            results[tile["forest"]] = move_woodland(tile, data, api, output)
    save_json(output / "trees.json", results)
    print(results)


if __name__ == "__main__":
    parser = ArgumentParser()
    for arg in ("api", "source", "output"):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    apply(args.api, args.source, args.output)
