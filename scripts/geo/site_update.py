"""按地图增量更新青岛建筑和青岛、重庆的站区。输入与输出分开，保留其余模型和高度网格。"""
from argparse import ArgumentParser
from dataclasses import dataclass
import gzip
from pathlib import Path

import numpy as np
import orjson
from pyproj import Transformer
from scipy.spatial import cKDTree
from shapely import LineString, Polygon, STRtree
from shapely.ops import unary_union

from cover import local_uv, sample
from region_profile import EPSG, REGION
from update_streets import load_json, road_keys, save_json


def unpack(file_name):
    return orjson.loads(gzip.decompress(file_name.read_bytes()))


def pack(file_name, data):
    file_name.parent.mkdir(parents=True, exist_ok=True)
    with file_name.open("xb") as stream:
        stream.write(gzip.compress(orjson.dumps(data), compresslevel=6, mtime=0))


def outline(row):
    return Polygon(np.asarray(row[2:]).reshape(-1, 2)).buffer(0)


def ground_tile(tiles, location):
    point = np.asarray([location])
    for key, block in tiles.items():
        uv = local_uv(block, point)
        if np.all((uv >= 0) & (uv <= 1)):
            return key, float(sample(block, point)[0])
    raise ValueError(f"落点在地形之外 {location}")


def round_polygon(shape):
    return Polygon(np.round(np.asarray(shape.exterior.coords), 2))


def building_row(tiles, shape, height):
    center = np.asarray(shape.exterior.coords)[:-1].mean(axis=0)
    key, y = ground_tile(tiles, center)
    return key, [round(y, 2), round(height, 2), *np.asarray(shape.exterior.coords)[:-1].ravel().tolist()]


def street_polygon(record, extra=0):
    x, z, xx, zz, width, _ = record
    return LineString([(x, z), (xx, zz)]).buffer(width / 2 + extra, quad_segs=5)


def scene_roads(data, focus):
    for road in data["roads"]:
        points = np.asarray(road["points"]).reshape(-1, 5)[:, [0, 2]] * .01
        if np.min(np.linalg.norm(points - focus, axis=1)) < 900:
            yield LineString(points).buffer(road["width"] / 2, quad_segs=5)


def repair_old_walls(tiles, new_roads, report):
    """为新路面预留墙身、檐口的余量。仅裁掉相交处，保留足够大的独立部分。"""
    if not new_roads:
        return
    pavement = unary_union([street_polygon(row) for row in sorted(new_roads)])
    road = pavement.buffer(.7, quad_segs=5)
    for name, tile in tiles.items():
        replacement = []
        for index, row in enumerate(tile["b"]):
            current = outline(row)
            if current.distance(pavement) > .25:
                replacement.append(row)
                continue
            remains = current.difference(road)
            pieces = [remains] if remains.geom_type == "Polygon" else list(remains.geoms)
            kept = 0
            for part in pieces:
                # 不将被切下的窄条再绘制成一栋楼。小型既有建筑保留能容纳房间的主体。
                if part.geom_type != "Polygon" or part.area < 16 or part.buffer(-1.35).is_empty:
                    continue
                updated = round_polygon(part.simplify(.11))
                if (not updated.is_valid or updated.distance(pavement) < .35
                        or updated.difference(current).area > .2):
                    updated = round_polygon(part)
                if not updated.is_valid or updated.intersects(pavement):
                    raise ValueError(f"{name} 建筑 {index} 无法为路面留出净空")
                _, result = building_row(tiles, updated, row[1])
                replacement.append(result)
                kept += 1
            report["adjusted"].append({"tile": name, "index": index, "retained": kept,
                                       "originalArea": round(current.area, 1)})
        tile["b"] = replacement


@dataclass
class Building:
    osm_id: int
    center: np.ndarray
    shape: Polygon
    kind: str
    height: float

    def local(self, origin):
        return Polygon(np.round((np.asarray(self.shape.exterior.coords) - origin) * [1, -1], 2))


def building(record, project):
    meta, coords = record
    if len(coords) < 4 or meta[3] in ("roof", "shed", "garage", "garages", "hut"):
        return None
    xy = np.column_stack(project(*np.asarray(coords).T))
    shape = Polygon(xy).buffer(0)
    if shape.geom_type != "Polygon" or not 41 <= shape.area <= 55000:
        return None
    try:
        # 有层数但未给出建筑高度时，单层交通设施按较高的门厅净空估算。
        fallback = 4.3 if meta[3] == "transportation" else 3.04
        height = float(str(meta[1]).split(" ")[0]) if meta[1] else float(meta[2]) * fallback
    except (ValueError, TypeError):
        height = 8 if meta[3] in ("industrial", "warehouse", "house") else 14
    return Building(meta[0], xy[:-1].mean(axis=0), shape.simplify(1), meta[3] or "yes",
                    min(320, max(3.2, height)))


def changes(before, after):
    def records(source):
        return {meta[0]: (meta, pts) for city, meta, pts in load_json(source)["houses"] if city == "qd"}

    old = records(before)
    project = Transformer.from_crs(4326, EPSG, always_xy=True).transform
    candidates = []
    for key, item in records(after).items():
        if old.get(key) == item:
            continue
        model = building(item, project)
        if model:
            candidates.append((model, building(old[key], project) if key in old else None))
    return sorted(candidates, key=lambda pair: pair[0].osm_id)


def atlas_index(layer):
    points = []
    for atlas in sorted(Path("atlas").glob("*." + layer)):
        for _, poly in load_json(atlas):
            pts = np.asarray(poly).reshape(-1, 2)
            if len(pts) >= 3:
                points.append(pts.mean(axis=0))
    return cKDTree(points)


def fit_models(tiles, candidates, origin, road, rail, report):
    """沿用已有楼体。只在旧轮廓可辨认时更新它，避免把同一栋楼从两个来源叠建。"""
    for model, previous in candidates:
        shape = model.local(origin)
        result = {"way": model.osm_id, "kind": model.kind, "area": round(shape.area, 2)}
        report["buildings"].append(result)
        if not shape.is_valid or shape.is_empty:
            result["status"] = "invalid"
            continue
        if rail is not None and rail.distance(shape) < 11.2:
            result["status"] = "rail"
            continue
        collision = road.query(shape.buffer(.28), predicate="intersects")
        if len(collision):
            result["status"] = "road"
            continue
        match = previous.local(origin) if previous else None
        replace = None
        overlap = 0.
        for tile_key, tile in tiles.items():
            for n, row in enumerate(tile["b"]):
                # 旧贴图批次的坐标只保留到分米，使用面积比容纳这部分量化差异。
                plot = outline(row)
                if match is not None and plot.intersects(match):
                    covered = plot.intersection(match).area
                    if covered > .96 * max(plot.area, match.area):
                        replace = (tile_key, n)
                        continue
                if plot.intersects(shape):
                    overlap += plot.intersection(shape).area
        if overlap > .01:
            result.update(status="existing", overlap=round(overlap, 2))
            continue
        tile_key, row = building_row(tiles, shape, model.height)
        if replace:
            tile_key, index = replace
            tiles[tile_key]["b"][index] = row
            status = "updated"
        else:
            index = len(tiles[tile_key]["b"])
            tiles[tile_key]["b"].append(row)
            status = "added"
        tiles[tile_key].setdefault("surveyed", {})[str(index)] = [model.osm_id, model.kind]
        result.update(status=status, index=index, tile=tile_key)


def process(args):
    source, output = args.source, args.output
    if source.resolve() == output.resolve():
        raise ValueError("请在独立的输出目录重建场景")
    summary = []
    places = load_json(source / "places.json")["places"]
    candidates = []
    if REGION == "northeast":
        candidates = changes(args.archive / "shandong.geo", args.survey / "shandong.geo")
        nearby = atlas_index("around")
    for station in load_json(Path("station-refs.json")):
        if not station.get("center"):
            continue
        key = station["key"]
        point = places[key]["point"]
        file_name = f"places/{point}.gz"
        road_file = args.streets / file_name
        origin = np.asarray(station["center"])
        local = []
        if key.startswith("qd-"):
            for model, prior in candidates:
                if np.linalg.norm(model.center - origin) > 590 or nearby.query(model.center)[0] < 12:
                    continue
                if model.shape.area >= 44 and np.linalg.norm(model.local(origin).centroid.coords[0]) <= 518:
                    local.append((model, prior))
        if not local and not road_file.exists():
            continue
        original = unpack(source / file_name)
        data = unpack(road_file) if road_file.exists() else original
        tiles = data["tiles"]
        report = {"site": key, "file": file_name, "adjusted": [], "buildings": []}
        new_roads = set(road_keys(tiles)) - set(road_keys(original["tiles"]))
        repair_old_walls(tiles, new_roads, report)
        if local:
            road = STRtree([street_polygon(row) for row in road_keys(tiles)])
            rail = LineString([(x, z) for x, _, z, _ in data["rail"]["rows"]]) if data.get("rail") else None
            fit_models(tiles, local, origin, road, rail, report)
        summary.append(report)
        if road_file.exists() or any(v["status"] in ("added", "updated") for v in report["buildings"]):
            pack(output / file_name, data)
    if REGION == "northeast":
        # 仅修改露天线路实际可见的地块。8、13 号线的变化点在地下区间上方。
        line = "qd11"
        file_name = "scenes/qd11.gz"
        data = unpack(source / file_name)
        survey = load_json(Path("tracks.json"))[line]
        track = np.asarray(survey["track"])
        origin = track[0, 1:]
        sections = np.asarray(survey["sections"])
        kinds = sections[np.searchsorted(sections[:, 0], track[:, 0], side="right") - 1, 1]
        outdoor = cKDTree(track[kinds != 0, 1:])
        atlas = atlas_index("near")
        local = [(model, previous) for model, previous in candidates
                 if outdoor.query(model.center)[0] < 745 and atlas.query(model.center)[0] >= 9]
        report = {"site": line, "file": file_name, "adjusted": [], "buildings": []}
        rail = LineString((track[:, 1:] - origin) * [1, -1])
        for item, previous in local:
            focus = (item.center - origin) * [1, -1]
            roads = STRtree(list(scene_roads(data, focus)))
            fit_models(data["tiles"], [(item, previous)], origin, roads, rail, report)
        summary.append(report)
        pack(output / file_name, data)
    save_json(output / f"{REGION}.json", summary)
    for row in summary:
        print(row["site"], "修边", len(row["adjusted"]),
              [(b["way"], b["status"]) for b in row["buildings"]], flush=True)


if __name__ == "__main__":
    parser = ArgumentParser()
    for arg in ("source", "archive", "survey", "streets", "output"):
        parser.add_argument(arg, type=Path)
    process(parser.parse_args())
