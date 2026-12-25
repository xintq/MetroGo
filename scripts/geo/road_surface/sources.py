"""只读四城 OSM 道路。保留共用节点、桥隧分层和支路用途，供街口与路端放样。"""
from argparse import ArgumentParser
from pathlib import Path
import sys

import numpy as np
import osmium as osm
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "station_relief"))
from survey import origin, read, save, transform, zone

REGIONS = {"chongqing": ("cq",), "liaoning": ("dl", "sy"), "shandong": ("qd",)}
MOTOR = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified",
         "residential", "service", "living_street", "track", "road", "busway"}
WALK = {"footway", "path", "pedestrian", "cycleway", "steps"}
# 坐标仍在原始分区，重庆用 48N，东北和山东与行车图一样用 51N。
FIELDS = ("name", "ref", "service", "bridge", "tunnel", "layer", "oneway", "junction",
          "covered", "location", "access", "noexit", "surface", "lanes", "incline", "indoor")


def terminal_use(tags, last):
    """保留标志依据的原图编号。同一条道路首末两端可能通向不同场所。"""
    side = int(last)
    if tags.get("works") and tags["works"][side]:
        return dict(kind="construction", works=tags["works"][side])
    if tags.get("parkingNode") and tags["parkingNode"][side]:
        return dict(kind="parking_aisle", parkingNode=tags["parkingNode"][side])
    return dict(kind=tags.get("service", tags["highway"]))


def access_role(tags):
    """只认机动车道实际使用的入口节点。人行出入口不能误当成可供车辆穿行的路口。"""
    if tags.get("amenity") == "parking_entrance":
        return "parking_entrance"
    if tags.get("barrier") in ("gate", "lift_gate", "swing_gate"):
        return tags["barrier"]
    if tags.get("highway") in ("turning_loop", "turning_circle"):
        return tags["highway"]
    if tags.get("railway") in ("level_crossing", "tram_level_crossing", "crossing"):
        return tags["railway"]
    if tags.get("entrance", "no") != "no":
        return "entrance"


def surroundings(api):
    axes = {}
    tracks = read(api / "tracks.json")
    for filename in sorted((api / "scenes").glob("*.gz")):
        line = filename.stem
        first = origin(read(filename)["tiles"], zone(line))
        xy = np.cumsum(np.array(tracks[line]["d"]).reshape(-1, 2), axis=0)*.01
        axes.setdefault(line[:2], []).append(np.vstack(([0., 0.], xy))+first)
    return {city: cKDTree(np.vstack(rows)) for city, rows in axes.items()}


def extract(region, cities, nearby, source, output):
    project = transform(4326, zone(cities[0]))
    found = {city: [] for city in cities}
    references = {}
    parking = set()
    uses = {}
    works = {}
    batch = []

    def store():
        if not batch:
            return
        lengths = [len(item[1]) for item in batch]
        start = np.cumsum(lengths) - lengths
        points = np.vstack([np.asarray(item[1]) for item in batch])
        east, north = project(*points.T)
        xy = np.column_stack((east, -north))
        centers = (xy[:-1] + xy[1:]) * .5
        for city in cities:
            distance = nearby[city].query(xy, distance_upper_bound=1300)[0]
            mid = nearby[city].query(centers, distance_upper_bound=1300)[0]
            distance[:-1] = np.minimum(distance[:-1], mid)
            for i in np.flatnonzero(np.isfinite(np.minimum.reduceat(distance, start))):
                way, _, tags, nodes = batch[i]
                references[way] = nodes
                local = xy[start[i]:start[i]+lengths[i]]
                found[city].append([way, tags, np.rint(local * 100).astype(np.int32)])
        batch.clear()

    reader = osm.FileProcessor(source / (region+".osm.pbf")).with_locations()
    keys = ("highway", "amenity", "barrier", "railway", "entrance")
    for feature in reader.with_filter(osm.filter.KeyFilter(*keys)):
        if feature.is_node():
            if feature.tags.get("amenity") in ("parking", "parking_entrance"):
                parking.add(feature.id)
            role = access_role(feature.tags)
            if role:
                uses[feature.id] = role
            continue
        if not feature.is_way() or len(feature.nodes) < 2:
            continue
        tags = feature.tags
        kind = tags.get("highway", "")
        # 在建路仅用于识别相连的道路尽头，不能作为已通车的路口或路面导入。
        if kind == "construction":
            future = tags.get("construction", "").removesuffix("_link")
            if (not future or future in MOTOR) and tags.get("area") != "yes":
                for v in feature.nodes:
                    works.setdefault(v.ref, feature.id)
            continue
        if kind.removesuffix("_link") not in MOTOR and kind not in WALK:
            continue
        if tags.get("area") == "yes":
            continue
        vertices = [(v.lon, v.lat, v.ref) for v in feature.nodes if v.location.valid()]
        if len(vertices) < 2:
            continue
        coords = [(lon, lat) for lon, lat, _ in vertices]
        nodes = [node for _, _, node in vertices]
        attrs = {key: tags[key] for key in FIELDS if key in tags}
        attrs["highway"] = kind
        batch.append((feature.id, coords, attrs, nodes))
        if len(batch) >= 5000:
            store()
    store()
    for city, ways in found.items():
        # 按 OSM 共享节点匹配，避免把紧邻路边的另一幅道路或隔层车库算作本路的去向。
        for way, attrs, _ in ways:
            chain = references[way]
            nodes = (chain[0],chain[-1])
            if any(node in works for node in nodes):
                attrs["works"] = [works.get(node) for node in nodes]
            if any(node in parking for node in nodes):
                attrs["parkingNode"] = [node if node in parking else None for node in nodes]
            if any(node in uses for node in nodes):
                attrs["atNode"] = [[node, uses[node]] if node in uses else None for node in nodes]
        save(output / (city+".gz"), ways)
        # 坐标已取整到厘米。另存真实节点号，供斜交路、桥下道路和同一街道的分幅核对。
        save(output / (city+".nodes.gz"), [
            [way, references[way]] for way, tags, _ in ways if tags["highway"] not in WALK
        ])
        print(city, len(ways), "条地图道路和通道", flush=True)


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("api", type=Path)
    parser.add_argument("maps", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    nearby = surroundings(args.api)
    for region, cities in REGIONS.items():
        extract(region, cities, nearby, args.maps, args.output)
