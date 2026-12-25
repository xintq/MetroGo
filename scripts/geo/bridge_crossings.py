"""从道路侧反查铁路桥漏标。独立于运行时桥段分类，逐线求实测中心线与道路、轨道及水系交点。"""
from argparse import ArgumentParser
import gzip
from pathlib import Path

import numpy as np
import orjson
import osmium as osm
from pyproj import Transformer
import shapely
from shapely import LineString, STRtree, Polygon, Point

CATEGORIES = ("railway", "highway", "waterway", "natural", "bridge", "man_made")
FIELDS = (*CATEGORIES, "embankment", "tunnel", "layer", "covered", "location", "name", "service")
AREAS = {
    "dl": (121.07, 38.72, 122.11, 39.52), "sy": (123.06, 41.49, 123.78, 42.01),
    "qd": (119.60, 35.6, 120.9, 36.57), "cq": (105.90, 29.13, 107.06, 29.99),
}


def map_objects(package, bounds):
    stream = osm.FileProcessor(str(package)).with_locations()
    for obj in stream.with_filter(osm.filter.KeyFilter(*CATEGORIES)):
        if not obj.is_way() or not obj.nodes or not obj.nodes[0].location.valid():
            continue
        first = obj.nodes[0]
        if not any(west-.04 < first.lon < east+.04 and south-.04 < first.lat < north+.04
                   for west, south, east, north in bounds):
            continue
        tag = obj.tags
        if tag.get("natural") and tag.get("natural") not in ("water", "coastline", "strait", "wetland") and not tag.get("bridge"):
            continue
        if tag.get("man_made") and tag.get("man_made") not in ("bridge", "embankment", "pier", "tunnel", "dyke", "causeway") and not tag.get("bridge"):
            continue
        if tag.get("railway") in ("platform", "station", "halt", "abandoned", "construction", "proposed"):
            continue
        coords = [(v.lon, v.lat) for v in obj.nodes if v.location.valid()]
        if len(coords) < 2:
            continue
        area = tag.get("natural") == "water" or tag.get("man_made") == "bridge"
        if len(coords) > 3 and coords[0] == coords[-1] and area:
            geometry = Polygon(coords)
            if not geometry.is_valid:
                geometry = shapely.make_valid(geometry)
        else:
            geometry = LineString(coords)
        yield obj.id, tag, geometry


def intersect(province, info, catalog, package):
    zone = 32648 if province == "chongqing" else 32651
    to_wgs = Transformer.from_crs(zone, 4326, always_xy=True).transform
    local = Transformer.from_crs(4326, zone, always_xy=True).transform
    labels, parts, ways = [], [], {}
    records = {ref: (tags, coords) for ref, tags, coords in info["records"]}
    tracks = {}
    for key, refs in info["members"].items():
        ways[key] = set(refs)
        points = np.asarray(catalog[key]["track"])
        # 用线路关系本身的成员找最近轨道，排除平行的空港支线、折返线和联络线。
        ids = [ref for ref in refs if ref in records]
        shapes = [LineString(np.column_stack(local(*zip(*records[ref][1])))) for ref in ids]
        tracks[key] = ids, STRtree(shapes)
        # 将长线路分成局部片段，环线首尾、并行折返和交叉处的里程不会彼此替换。
        for start in range(0, len(points)-1, 60):
            xy = points[start:start+61]
            parts.append(LineString(np.column_stack(to_wgs(*xy[:, 1:].T))))
            labels.append((key, xy))
    tree = STRtree(parts)
    bounds = [AREAS[key] for key in {k[:2] for k in ways}]
    total = 0
    contacts = {key: [] for key in ways}
    for ref, tag, geometry in map_objects(package, bounds):
        total += 1
        for i in tree.query(geometry, predicate="intersects"):
            key, xy = labels[i]
            if ref in ways[key]:
                continue
            cut = parts[i].intersection(geometry)
            distance = np.r_[0, np.cumsum(np.linalg.norm(np.diff(xy[:, 1:], axis=0), axis=1))]
            rail = LineString(xy[:, 1:])
            for sub in shapely.get_parts(cut):
                points = shapely.get_coordinates(sub)
                if not len(points):
                    continue
                actual = shapely.points(np.column_stack(local(*points.T)))
                using = np.interp(shapely.line_locate_point(rail, actual), distance, xy[:, 0])
                start, end = round(float(using.min()), 1), round(float(using.max()), 1)
                # 同时记录公路和铁路的 layer，公路标桥不代表它总在铁路上方。
                ids, alignment = tracks[key]
                pos = Point(*[np.interp(start, xy[:, 0], col) for col in xy[:, 1:].T])
                track_id = ids[alignment.nearest(pos)]
                rail_tags = records[track_id][0]
                contacts[key].append(dict(start=start, end=end, way=ref,
                    tags={k: tag[k] for k in FIELDS if k in tag}, rail=track_id,
                    railLayer=rail_tags.get("layer"), railBridge=rail_tags.get("bridge")))
    for rows in contacts.values():
        rows.sort(key=lambda r: (r["start"], r["end"], r["way"]))
    print(province, total, "个地图要素", sum(map(len, contacts.values())), "条交点记录", flush=True)
    return contacts


def collect(args):
    catalog = {}
    for folder in (args.archive, args.archive/"cqdata", args.archive/"dalian"):
        catalog.update(orjson.loads((folder/"tracks.json").read_bytes()))
    data = orjson.loads(gzip.decompress(args.cache.read_bytes()))
    lines = {}
    for province, bundle in data.items():
        lines.update(intersect(province, bundle, catalog, args.source/(province+".osm.pbf")))
    if set(lines) != set(catalog):
        raise ValueError(f"未逐条覆盖 {set(catalog) ^ set(lines)}")
    with args.output.open("xb") as stream:
        raw = orjson.dumps(lines, option=orjson.OPT_SORT_KEYS)
        stream.write(gzip.compress(raw, compresslevel=9, mtime=0))


if __name__ == "__main__":
    parser = ArgumentParser()
    for arg in ("source", "archive", "cache", "output"):
        parser.add_argument(arg, type=Path)
    collect(parser.parse_args())
