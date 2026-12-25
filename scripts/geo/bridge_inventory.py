"""对齐开放地图的铁路桥标注和游戏里程。使用独立的投影采样，不读取游戏的高架标记。"""
from argparse import ArgumentParser
from pathlib import Path
import gzip

import numpy as np
import orjson
import osmium as osm
from pyproj import Transformer
from scipy.spatial import cKDTree


def read(file_name):
    return orjson.loads(file_name.read_bytes())


def extract(directory, cache):
    """以每条线路的关系成员为主，另取同一区域内的平行股道，排查只在对向标出的桥。"""
    output = {}
    for province in ("liaoning", "shandong", "chongqing"):
        relations = read(directory / (province + ".geo"))["routes"]
        package = str(directory / (province + ".osm.pbf"))
        if province == "liaoning":
            trams = {383433: "dl201", 383716: "dl202"}
            for rel in osm.FileProcessor(package, osm.osm.RELATION).with_filter(osm.filter.IdFilter(list(trams))):
                relations[trams[rel.id]] = [[m.type, m.ref, m.role] for m in rel.members]
        members = {line: [ref for kind, ref, role in group if kind == "w" and "platform" not in role]
                   for line, group in relations.items()}
        selected = {ref for refs in members.values() for ref in refs}
        records = []
        stream = osm.FileProcessor(package).with_locations().with_filter(osm.filter.KeyFilter("railway"))
        for item in stream:
            if not item.is_way():
                continue
            tags = item.tags
            railway = tags.get("railway")
            if item.id not in selected and railway not in ("light_rail", "monorail", "subway", "tram"):
                continue
            if railway in ("platform", "station", "halt", "stop", "proposed", "construction", "abandoned"):
                continue
            if item.id not in selected and tags.get("service"):
                continue
            coords = [(v.lon, v.lat) for v in item.nodes if v.location.valid()]
            if len(coords) < 2:
                continue
            keys = ("railway", "bridge", "bridge:name", "layer", "location", "tunnel", "name",
                    "embankment", "cutting", "covered")
            records.append([item.id, {key: tags[key] for key in keys if key in tags}, coords])
        output[province] = dict(members=members, records=records)
        print(province, len(members), "条线路", len(records), "条轨道记录", flush=True)
    with cache.open("xb") as stream:
        stream.write(gzip.compress(orjson.dumps(output), compresslevel=4, mtime=0))
    return output


def take_samples(points):
    delta = np.diff(points, axis=0)
    lengths = np.linalg.norm(delta, axis=1)
    count = np.ceil(lengths / 2).astype(int)
    index = np.repeat(np.arange(len(count)), count)
    fraction = (np.arange(index.size) - (np.cumsum(count) - count)[index] + .5) / count[index]
    return np.column_stack((points[index] + delta[index] * fraction[:, None],
                            delta[index] / lengths[index, None]))


def elevated_hint(tags):
    if tags.get("bridge") not in (None, "no", "false", "0") or tags.get("location") == "elevated":
        return "bridge"
    if tags.get("layer", "").lstrip("+").isdigit() and int(tags["layer"]) > 0:
        return "layer"
    return "other"


def spans(mask, ways):
    runs = np.flatnonzero(np.diff(np.r_[False, mask, False])).reshape(-1, 2)
    return [[int(a), int(b), [int(n) for n in np.unique(ways[a:b])]] for a, b in runs]


def align(key, survey, records, members, project):
    rail = np.asarray(survey["track"])
    length = survey["at"][-1]
    meters = np.arange(length) + .5
    xy = np.column_stack([np.interp(meters, rail[:, 0], values) for values in rail[:, 1:].T])
    axis = np.gradient(xy, axis=0)
    axis /= np.maximum(1e-8, np.linalg.norm(axis, axis=1))[:, None]
    proximity = cKDTree(xy[::8])
    main, parallel = [], []
    labels, refs, properties = [], [], []
    tram = key in ("dl201", "dl202")
    for ref, tags, coords in records:
        if ref not in members:
            if elevated_hint(tags) == "other" or (tags.get("railway") == "tram") != tram:
                continue
        nodes = np.column_stack(project(*zip(*coords)))
        if ref not in members and proximity.query(nodes)[0].min() > 25:
            continue
        points = take_samples(nodes)
        if not len(points):
            continue
        bucket = main if ref in members else parallel
        bucket.append(np.column_stack((points, np.full(len(points), len(refs)))))
        refs.append(ref)
        labels.append(elevated_hint(tags))
        properties.append(tags)
    if not main:
        raise ValueError(f"{key} 未找到关系成员")
    result = {"length": length, "ways": len(main)}
    for group, samples, limit in [("route", main, 50), ("near", parallel, 9.5)]:
        if not samples:
            result[group] = []
            continue
        values = np.vstack(samples)
        gap, index = cKDTree(values[:, :2]).query(xy, distance_upper_bound=limit)
        nearest = values[np.minimum(index, len(values) - 1)]
        aligned = np.abs(np.sum(nearest[:, 2:4] * axis, axis=1)) > (.77 if group == "route" else .955)
        valid = (gap <= limit) & aligned
        rows = nearest[:, 4].astype(int)
        kind = np.array(labels)[rows]
        ids = np.array(refs)[rows]
        result[group] = spans(valid & (kind == "bridge"), ids)
        result[group+"Layer"] = spans(valid & (kind == "layer"), ids)
        if group == "route":
            # 露天不等于高架。站房通道、路堑、路堤和有顶盖的桥梁应分别核对。
            for category, field in (("cuttings", "cutting"), ("banks", "embankment"), ("covers", "covered")):
                active = np.array([attrs.get(field) not in (None, "no", "false", "0") for attrs in properties])
                result[category] = spans(valid & active[rows], ids)
            passages = np.array([attrs.get("tunnel") == "building_passage" for attrs in properties])
            result["passages"] = spans(valid & passages[rows], ids)
            result["matched"] = int(valid.sum())
            result["unmatched"] = [[a, b] for a, b, _ in spans(~valid, ids)]
            result["p95"] = round(float(np.percentile(gap[valid], 95)), 2)
    return result


def compare(args):
    raw = read(args.archive / "tracks.json")
    for folder in ("dalian", "cqdata"):
        raw.update(read(args.archive / folder / "tracks.json"))
    cache = args.cache
    data = orjson.loads(gzip.decompress(cache.read_bytes())) if cache.exists() else extract(args.source, cache)
    audited = {}
    for province, bundle in data.items():
        project = Transformer.from_crs(4326, 32648 if province == "chongqing" else 32651, always_xy=True).transform
        for key, members in bundle["members"].items():
            result = align(key, raw[key], bundle["records"], set(members), project)
            audited[key] = result
            print(key, result["matched"], "/", result["length"], len(result["route"]), len(result["near"]), flush=True)
    if set(audited) != set(raw):
        raise ValueError(f"未逐条覆盖 {set(raw) ^ set(audited)}")
    with args.output.open("xb") as stream:
        if args.output.suffix == ".gz":
            stream.write(gzip.compress(orjson.dumps(audited, option=orjson.OPT_SORT_KEYS), compresslevel=9, mtime=0))
        else:
            stream.write(orjson.dumps(audited, option=orjson.OPT_INDENT_2 | orjson.OPT_SORT_KEYS))


if __name__ == "__main__":
    parser = ArgumentParser()
    for arg in ("source", "archive", "cache", "output"):
        parser.add_argument(arg, type=Path)
    compare(parser.parse_args())
