"""对照另一条铁路经过本线的位置，保留交叉角和原始共用节点。"""
from argparse import ArgumentParser
import gzip
from pathlib import Path

import numpy as np
import orjson
import osmium as osm
from pyproj import Transformer
from shapely import get_parts
from shapely import LineString, Point


def return_only(inventory, runtime):
    """单独查找仅跨返程正线的车场桥。排除在同一个 OSM 节点上汇入正线的道岔。"""
    folder = Path(__file__).parent
    contacts = orjson.loads(gzip.decompress((folder/"direction-crossings.json.gz").read_bytes()))
    shared = orjson.loads(gzip.decompress((folder/"crossing-nodes.json.gz").read_bytes()))
    joins = {(line, index) for line, side, index, *_ in shared if side == 1}
    extra = {}
    for line, (_, back) in contacts.items():
        # 刘家坪靠车场的一股在洞口外相交，正线另一股的交点已在山内。
        existing = [c for c in inventory[line] if c["tags"].get("railway") and
                    [kind for begin, kind in runtime[line]["sections"] if begin <= c["start"]][-1]]
        for i, row in enumerate(back):
            tags = row["tags"]
            if not tags.get("railway") or tags.get("bridge", "no") == "no" or (line, i) in joins:
                continue
            if any(row["way"] == c["way"] and abs(row["start"]-c["start"]) < 85 for c in existing):
                continue
            assert tags.get("service") == "yard", (line, row)
            extra.setdefault(line, []).append(dict(row, returnRail=True))
    return extra


def read_ways(package, zone, desired):
    transform = Transformer.from_crs(4326, zone, always_xy=True).transform
    ways = {}
    stream = osm.FileProcessor(str(package)).with_locations()
    for feature in stream.with_filter(osm.filter.EntityFilter(osm.osm.WAY)).with_filter(osm.filter.IdFilter(list(desired))):
        coordinates = [(n.lon, n.lat) for n in feature.nodes]
        xy = np.column_stack(transform(*zip(*coordinates)))
        ways[feature.id] = (xy, [node.ref for node in feature.nodes])
    return ways


def continue_tracks(package, zone, features, selected):
    """按桥头节点查下一段。保留原有拓扑，隧道与道岔在洞口或分岔位置结束。"""
    targets = {}
    for key in selected:
        _, nodes = features[key]
        for end in (0, -1):
            targets.setdefault(nodes[end], []).append((key, end))
    options = {}
    transform = Transformer.from_crs(4326, zone, always_xy=True).transform
    stream = osm.FileProcessor(str(package)).with_locations()
    for feature in stream.with_filter(osm.filter.EntityFilter(osm.osm.WAY)).with_filter(osm.filter.KeyFilter("railway")):
        if len(feature.nodes) < 2 or feature.tags.get("railway") not in {"rail", "monorail", "subway", "light_rail"}:
            continue
        for other_end in (0, -1):
            ref = feature.nodes[other_end].ref
            if ref not in targets:
                continue
            coordinates = [(n.lon, n.lat) for n in feature.nodes if n.location.valid()]
            if len(coordinates) < 2:
                continue
            xy = np.column_stack(transform(*zip(*coordinates)))
            if other_end == -1:
                xy = xy[::-1]
            for key, end in targets[ref]:
                if key == feature.id:
                    continue
                route = features[key][0]
                before = route[end]-route[1 if end == 0 else -2]
                after = xy[1]-xy[0]
                scale = np.linalg.norm(before)*np.linalg.norm(after)
                if scale < .001:
                    continue
                cosine = np.dot(before, after)/scale
                if cosine < .87:
                    continue
                previous = options.get((key, end))
                if previous and previous[0] >= cosine:
                    continue
                distance = np.cumsum(np.linalg.norm(np.diff(xy, axis=0), axis=1))
                keep = int(np.searchsorted(distance, 502))+2
                options[(key, end)] = (cosine, feature.id, feature.tags.get("tunnel", "no") != "no", xy[:keep])
    return options


def collect(args):
    archive = {}
    for folder in (args.archive, args.archive/"cqdata", args.archive/"dalian"):
        archive.update(orjson.loads((folder/"tracks.json").read_bytes()))
    inventory = orjson.loads(gzip.decompress(args.inventory.read_bytes()))
    # 只取有桥标记的交叉，地铁和地铁在地下交叉时不参与室外建模。
    runtime = orjson.loads(args.tracks.read_bytes())
    extra = return_only(inventory, runtime)
    assert sum(map(len, extra.values())) == 7
    output = {}
    for province, cities, zone in [("liaoning", ("dl", "sy"), 32651),
                                    ("shandong", ("qd",), 32651),
                                    ("chongqing", ("cq",), 32648)]:
        candidates = []
        for line, records in inventory.items():
            if not line.startswith(cities):
                continue
            for record in records + extra.get(line, []):
                tags = record["tags"]
                if not tags.get("railway") or tags.get("bridge", "no") == "no":
                    continue
                at = record["start"]
                if not [kind for begin, kind in runtime[line]["sections"] if begin <= at][-1]:
                    continue
                candidates.append((line, record))
        ids = {num for _, row in candidates for num in (row["way"], row["rail"])}
        features = read_ways(args.source/(province+".osm.pbf"), zone, ids)
        nearby = continue_tracks(args.source/(province+".osm.pbf"), zone, features, {row["way"] for _, row in candidates})
        for line, row in candidates:
            entry = output.setdefault(line, dict(ways={}, crossings=[], extensions={}))
            coords, nodes = features[row["way"]]
            local_coords, local_nodes = features[row["rail"]]
            point = np.asarray(archive[line]["track"])
            at = row["start"]

            def center(distance):
                return np.array([np.interp(distance, point[:, 0], column) for column in point[:, 1:].T])

            target = Point(center(at))
            shape = LineString(coords)
            if row.get("returnRail"):
                # 重庆龙凤溪两股正线相距三十余米。里程只用来选交点，不把引桥拉回正向轨道。
                other = LineString(local_coords)
                hits = list(get_parts(shape.intersection(other)))
                assert hits and all(p.geom_type == "Point" for p in hits)
                target = min(hits, key=target.distance)
                assert target.distance(Point(center(at))) < 42
            mid = shape.project(target)
            a = shape.interpolate(max(0, mid-5))
            b = shape.interpolate(min(shape.length, mid+5))
            cross = np.subtract(a.coords[0], b.coords[0])
            axis = center(at-7)-center(at+7)
            cosine = np.dot(cross, axis)/(np.linalg.norm(cross)*np.linalg.norm(axis))
            angle = np.rad2deg(np.arccos(min(1., abs(cosine))))
            common = set(nodes).intersection(local_nodes)
            separation = min([target.distance(Point(coords[nodes.index(n)])) for n in common], default=None)
            local = (coords-point[0, 1:])*[1, -1]
            entry["ways"][str(row["way"])] = local.round(2).tolist()
            extensions = []
            for end in (0, -1):
                match = nearby.get((row["way"], end))
                if match is None:
                    extensions.append(None)
                    continue
                _, neighbor, tunnel, points = match
                alignment = ((points-point[0, 1:])*[1, -1]).round(2).tolist()
                extensions.append(dict(id=neighbor, tunnel=tunnel, points=alignment))
            entry["extensions"][str(row["way"])] = extensions
            contact = dict(way=row["way"], rail=row["rail"], at=at, mid=round(mid, 2),
                           angle=round(float(angle), 2), nodes=sorted(common),
                           separation=None if separation is None else round(separation, 2))
            if row.get("returnRail"):
                contact["returnRail"] = True
            entry["crossings"].append(contact)
        print(province, len(candidates), "条铁路相交记录", flush=True)
    with args.output.open("xb") as stream:
        raw = orjson.dumps(output, option=orjson.OPT_SORT_KEYS)
        stream.write(gzip.compress(raw, compresslevel=9, mtime=0))


if __name__ == "__main__":
    parser = ArgumentParser()
    for arg in ("source", "archive", "inventory", "tracks", "output"):
        parser.add_argument(arg, type=Path)
    collect(parser.parse_args())
