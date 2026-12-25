"""对照站区轮廓修正行车图上的院区和被市政道路切过的建筑。仅处理已定位的地块。"""
import argparse
from pathlib import Path

import numpy as np
import orjson
import shapely

from survey import origin, read, save


def ring(row):
    return np.asarray(row[2:]).reshape(-1, 2)


def road_shape(scene, index):
    road = scene["roads"][index]
    assert not road["bridge"] and not road.get("retired")
    coords = np.array(road["points"]).reshape(-1, 5)[:, [0, 2]] * .01
    return shapely.LineString(coords).buffer(road["width"] * .5 + .55)


def remove_block(tile, index):
    # 数据处于重新生成临街入口、台地和换乘线路的前一阶段。保留其他楼栋和其分段的对应关系。
    assert not any(tile.get(key) for key in ("railBuildings", "surveyed", "crossingStation", "waterPlots"))
    del tile["b"][index]
    del tile["footings"][2*index:2*index+2]
    tile["terraces"] = {str(int(k) - (int(k) > index)): value for k, value in tile.get("terraces", {}).items()
                        if int(k) != index}
    tile.pop("aprons", None)


def campus(data, aerial):
    # OSM 962284511 覆盖整个广播电视中心，院内 815791634、815791635 是两条独立道路。
    key, index = ("14-13725-6266", 122) if aerial else ("27451-12533", 200)
    tile = data["tiles"][key]
    outer = shapely.Polygon(ring(tile["b"][index]))
    assert 32000 < outer.area < 35000
    offices = []
    for name, block in data["tiles"].items():
        for i, row in enumerate(block["b"]):
            if (name, i) == (key, index):
                continue
            building = shapely.Polygon(ring(row))
            if building.area > 550 and outer.contains(building.centroid):
                assert building.is_valid and building.intersection(outer).area > building.area * .98
                offices.append(building)
    assert len(offices) == 6
    if not aerial:
        for i in (503, 515):
            driveway = road_shape(data, i)
            assert outer.intersection(driveway).area > 560
            assert not any(driveway.intersects(building) for building in offices)
    remove_block(tile, index)
    return dict(boundary=962284511, buildings=len(offices), roads=[815791634, 815791635])


# 站区底图保留了路缘两侧的分栋。使用和原屋面相交的部分，不向路面外猜测新建筑。
# 依次为行车块、原楼号、站区、该站地块的原楼号、相交的道路和原轮廓面积。
CUTS = {
    "cq1": ("26072-13563", 157, 480, [98], [333], 2218),
    "cq2": ("26077-13579", 31, 509, [13], [2145], 372),
    "cq18": ("26079-13578", 11, 693, [7, 6], [311, 690, 692], 1450),
}
# 四公里、花石沟的道路碎片没有对应的站区房屋，行车道外也放不下一间宽 3 米的房间。
ROAD_EDGES = {
    "cq3": ("26084-13569", [53], 1202),
    "cq9": ("26085-13545", [42], 2573),
    "cqloop": ("26084-13569", [51, 50], 1815),
}


def restore(scene, area, spec):
    key, index, point, ids, lanes, expected = spec
    tile = scene["tiles"][key]
    old = tile["b"][index]
    outline = shapely.Polygon(ring(old))
    assert abs(outline.area - expected) < 1
    zone = 32648
    shift = origin(area["tiles"], zone) - origin(scene["tiles"], zone)
    x, y = map(int, key.split("-"))
    block = area["tiles"][f"14-{x//2}-{y//2}"]
    paving = shapely.union_all([road_shape(scene, i) for i in lanes])
    assert outline.intersection(paving).area > 80
    replacements = []
    for i in ids:
        reference = block["b"][i]
        assert reference[1] == old[1]
        shape = shapely.Polygon(ring(reference) + shift)
        assert shape.intersection(outline).area > .97 * shape.area
        # 按实际行车路宽给墙脚留出余量。保留主体，去掉只能容纳路缘的条状残片。
        patch = max(shapely.get_parts(shape.difference(paving)), key=lambda g: g.area)
        assert patch.area > shape.area * .72 and not patch.interiors
        coords = np.round(np.array(patch.simplify(.06).exterior.coords)[:-1], 2)
        assert shapely.Polygon(coords).is_valid
        replacements.append([*old[:2], *coords.ravel().tolist()])
    tile["b"][index] = replacements[0]
    tile.get("terraces", {}).pop(str(index), None)
    for row in replacements[1:]:
        tile["b"].append(row)
        tile["footings"].extend([0, 0])
    tile.pop("aprons", None)
    return dict(site=point, source=ids, streets=lanes, area=expected,
                retained=[round(shapely.Polygon(ring(r)).area, 1) for r in replacements])


def monorail_median(data):
    """曾家岩的细长轮廓位于两股单轨之间。对照真实股道后才能从普通楼体中移除。"""
    key, index = "26082-13564", 183
    block = data["tiles"][key]
    b = block["b"][index]
    shape = shapely.Polygon(ring(b))
    assert b[1] == 8.8 and abs(shape.area-59.781) < .02
    survey = read(Path(__file__).parent.parent / "rail-crossings.json.gz")["cq10"]["ways"]
    tracks = []
    for way in ("815816609", "815816610"):
        nodes = np.array(survey[way])
        segment = nodes[(nodes[:,0] > -951.) & (nodes[:,0] < -820.)]
        assert len(segment) >= 3
        tracks.append(segment[np.argsort(segment[:,0])])
    between = shapely.Polygon(np.vstack((tracks[0],tracks[1][::-1])))
    assert between.is_valid and between.contains(shape)
    offsets = [shapely.LineString(track).distance(shape.centroid) for track in tracks]
    assert 3.5 < sum(offsets) < 3.95
    remove_block(block,index)
    return dict(tile=key, index=index, rail=[815816609,815816610], area=round(shape.area,3),
                inMedian=round(between.intersection(shape).area,3), offsets=[round(q,3) for q in offsets])


def run(api):
    report = {}
    for key in ["dl201", 431, "cq10", *CUTS, *ROAD_EDGES]:
        file_name = api / ("places" if isinstance(key, int) else "scenes") / f"{key}.gz"
        data = read(file_name)
        if key == "cq10":
            result = monorail_median(data)
        elif key in CUTS:
            spec = CUTS[key]
            area = read(api / f"places/{spec[2]}.gz")
            result = restore(data, area, spec)
        elif key in ROAD_EDGES:
            tile_key, indices, road = ROAD_EDGES[key]
            tile = data["tiles"][tile_key]
            lane = road_shape(data, road)
            fractions = []
            for index in indices:
                fragment = shapely.Polygon(ring(tile["b"][index]))
                covered = fragment.intersection(lane).area / fragment.area
                assert covered > .89 and fragment.difference(lane).buffer(-1.5).is_empty
                fractions.append(round(covered, 3))
                remove_block(tile, index)
            result = dict(street=road, fragments=indices, covered=fractions)
        else:
            result = campus(data, key == 431)
        report[str(key)] = result
        save(file_name, data)
        print(key, flush=True)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    api = args.api.resolve()
    if api in (Path("public/api").resolve(), Path("dist/api").resolve()):
        parser.error("必须传入未发布的独立工作副本")
    args.report.write_bytes(orjson.dumps(run(api), option=orjson.OPT_INDENT_2) + b"\n")
