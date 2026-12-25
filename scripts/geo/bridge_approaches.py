"""对轨道上方的公路桥，再以原始道路节点和层级反查引桥下的交叉道路。"""
from argparse import ArgumentParser
import gzip
from pathlib import Path

import numpy as np
import orjson
import osmium as osm
from pyproj import Transformer
from shapely import LineString, STRtree


def highway_features(package, bounds):
    stream = osm.FileProcessor(str(package)).with_locations()
    west, south, east, north = bounds
    for feature in stream.with_filter(osm.filter.EntityFilter(osm.osm.WAY)).with_filter(osm.filter.KeyFilter("highway")):
        if len(feature.nodes) < 2 or not feature.nodes[0].location.valid():
            continue
        p = feature.nodes[0]
        if not (west < p.lon < east and south < p.lat < north):
            continue
        if feature.tags["highway"] in {"path", "footway", "steps", "pedestrian", "cycleway",
                                      "construction", "proposed", "track", "service"}:
            continue
        nodes = [v for v in feature.nodes if v.location.valid()]
        if len(nodes) < 2:
            continue
        keys = ("name", "layer", "bridge", "tunnel", "highway", "oneway", "lanes")
        tags = {k: feature.tags[k] for k in keys if k in feature.tags}
        yield LineString([(v.lon, v.lat) for v in nodes]), feature.id, tags, [v.ref for v in nodes]


def collect(args):
    catalog = {}
    for folder in (args.archive, args.archive/"cqdata", args.archive/"dalian"):
        catalog.update(orjson.loads((folder/"tracks.json").read_bytes()))
    bridges = orjson.loads(args.decks.read_bytes())
    output = {}
    for province, prefix, zone, bounds in [
        ("liaoning", "dl", 32651, (121.12, 38.72, 122.1, 39.52)),
        ("chongqing", "cq", 32648, (105.90, 29.13, 107.06, 29.99)),
    ]:
        convert = Transformer.from_crs(4326, zone, always_xy=True).transform
        roads = list(highway_features(args.source/(province+".osm.pbf"), bounds))
        lookup = STRtree([r[0] for r in roads])
        labels = {row[1]: i for i, row in enumerate(roads)}
        for line, spans in bridges.items():
            if not line.startswith(prefix):
                continue
            origin = np.asarray(catalog[line]["track"][0][1:])
            entries = []
            for row in spans.values():
                way = row["way"]
                i = labels[way]
                own, _, info, nodes = roads[i]
                for j in lookup.query(own, predicate="intersects"):
                    other, second, tags, ids = roads[j]
                    if i == j or set(nodes).intersection(ids):
                        continue
                    if tags.get("tunnel", "no") != "no":
                        continue
                    upper = int(info.get("layer", 1))
                    lower = int(tags.get("layer", int(tags.get("bridge", "no") != "no")))
                    # 金七线与沈海高速其中一幅都标作 1 层。保留这个点，供双幅道路对照。
                    if upper == lower and (way, second) != (655037129, 222595723):
                        continue
                    cut = own.intersection(other)
                    for contact in getattr(cut, "geoms", [cut]):
                        if contact.geom_type != "Point":
                            continue
                        location = np.array(convert(contact.x, contact.y))
                        x, z = np.round((location-origin)*[1, -1], 2)
                        entries.append(dict(way=way, other=second, upper=upper, lower=lower,
                                            tags=tags, x=float(x), z=float(z)))
            output[line] = sorted(entries, key=lambda a: (a["way"], a["other"], a["x"]))
            print(line, len(output[line]), "处独立的引桥交叉", flush=True)
    if set(output) != set(bridges):
        raise ValueError(f"未逐条覆盖 {set(bridges) ^ set(output)}")
    with args.output.open("xb") as stream:
        raw = orjson.dumps(output, option=orjson.OPT_SORT_KEYS)
        stream.write(gzip.compress(raw, compresslevel=9, mtime=0))


if __name__ == "__main__":
    parser = ArgumentParser()
    for arg in ("source", "archive", "decks", "output"):
        parser.add_argument(arg, type=Path)
    collect(parser.parse_args())
