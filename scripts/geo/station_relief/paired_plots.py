"""对四城排查中仍相差十米以上的重庆房屋，按实际重合的建筑轮廓校准两种视角。跨江大桥、错位的站房和相邻的院子不配对。"""
import argparse
from collections import defaultdict
from pathlib import Path
import math

import numpy as np
import orjson
import shapely
from scipy.spatial import cKDTree

from hill_streets import local_fields, STREET_AREAS
from audit import footprints
from bake import keep_shore, pack, sew
from bounded import constrain
from lots import StreetEdges
from survey import (Axis, Terrain, elevations, grid_delta, origin, read, save, smooth,
                    station_id, tile_points, tile_uv, interpolate)


def outline(tiles, label):
    key, index = label
    ring = tiles[key]["b"][index][2:]
    return np.asarray(ring).reshape(-1, 2)


def matched(tiles, offset, area, area_offset, labels, indices):
    """楼号可能因轨道、站台和建筑裁减而变化。取两轮廓交并面积比超过 80% 的配对。"""
    candidates = []
    polygons = []
    for key, tile in area.items():
        skip = set(tile.get("railBuildings", ()))
        for j, building in enumerate(tile["b"]):
            if j in skip or str(j) in tile.get("surveyed", {}):
                continue
            polygon = shapely.Polygon(np.asarray(building[2:]).reshape(-1, 2))
            if polygon.is_valid and polygon.area >= 20:
                polygons.append(polygon)
                candidates.append((key, j))
    search = shapely.STRtree(polygons)
    for i in indices:
        key, index = labels[i]
        if str(index) in tiles[key].get("surveyed", {}):
            continue
        shape = shapely.Polygon(outline(tiles, labels[i]) + offset - area_offset)
        if not shape.is_valid:
            continue
        for j in search.query(shape):
            target = polygons[j]
            shared = shape.intersection(target).area
            ratio = shared / (shape.area + target.area - shared)
            if ratio >= .8:
                yield i, candidates[j], ratio
                break


def extend_partial_plots(api):
    """恢复正线中已有、站区里缺少的轮廓。按实际占地核对重叠、路缘和股道距离。"""
    source = read(api/"scenes/cq2.gz")["tiles"]
    source_origin = origin(source,32648)
    restored = set()
    # OSM 1395536551 吴铁城官邸同时出现在两个相邻站的核查范围内。
    # 天堂堡南侧仅有半栋落在原鸟瞰图的 518 米选房半径内，中心距站约 521 米。
    for site, key, index, block in [
        (494, "26080-13566", 46, "14-13040-6783"),
        (495, "26080-13566", 46, "14-13040-6783"),
        (505, "26074-13575", 15, "14-13037-6787"),
    ]:
        file_name = api/"places"/f"{site}.gz"
        area = read(file_name)
        tiles = area["tiles"]
        offset = origin(tiles,32648)
        ring = np.round(outline(source,(key,index)) + source_origin - offset, 2)
        poly = shapely.Polygon(ring)
        if site == 505:
            assert poly.distance(shapely.Point(0,0)) < 518 < np.linalg.norm(ring.mean(axis=0))
            assert 255 < poly.area < 259
        else:
            assert 174 < poly.area < 177
        for arm in [area["rail"], *area.get("connections",[])]:
            track = shapely.LineString(np.asarray(arm["rows"])[:,[0,2]])
            assert poly.distance(track) > 14
        for tile in tiles.values():
            for house in tile["b"]:
                other = shapely.Polygon(np.asarray(house[2:]).reshape(-1,2))
                assert poly.distance(other) > 1
            for row in tile["r"]:
                street = shapely.LineString([row[1:4:2],row[4:7:2]])
                assert poly.distance(street) > .5*row[0]+.5
        level = elevations(tiles,ring.mean(axis=0)[None])[0]
        tile = tiles[block]
        restored.add((site,block,len(tile["b"])))
        tile["b"].append([round(float(level),2),source[key]["b"][index][1],*ring.ravel().tolist()])
        # 下一步 fit-buildings 用所有三角形重新测量，包括原有楼和新增轮廓。
        save(file_name, area)
    return restored


def find_pairs(api, terrain, restored):
    places = read(api/"places.json")["places"]
    tracks = read(api/"tracks.json")
    controls = defaultdict(lambda: defaultdict(list))
    pairs = []
    for line in read(api/"network.json"):
        key = line["id"]
        stops = [i for i, stop in enumerate(line["stations"]) if stop["type"] != "tunnel"]
        if not stops or line["city"] != "cq":
            continue
        tiles = read(api/"scenes"/f"{key}.gz")["tiles"]
        axis = Axis(key, tracks[key], tiles, stops)
        rows, labels = footprints(axis, tiles, axis.offset)
        for i in stops:
            stop = line["stations"][i]
            site = station_id(places, line, stop)
            near = np.flatnonzero(abs(rows[:, 0] - axis.meters[i]) <= 450)
            if not len(near):
                continue
            area = read(api/"places"/f"{site}.gz")["tiles"]
            offset = origin(area, axis.epsg)
            levels = elevations(area, rows[near, 5:7] - offset)
            selected = near[abs(rows[near, 3] - levels) > 10.]
            if not len(selected):
                continue
            for idx, other, ratio in matched(tiles, axis.offset, area, offset, labels, selected):
                label = labels[idx]
                a = rows[idx, 3]
                b = levels[np.searchsorted(near, idx)]
                ring = outline(tiles, label) + axis.offset
                center = ring.mean(axis=0)
                # 中心、内圈和外墙共同取样，降低屋顶、树冠和悬崖边缘单个像元的影响。
                probe = np.vstack((center, ring, .5*(center+ring)))
                bare = float(np.median(terrain.reference(probe, axis.epsg)[0]))
                # 让参考坡面决定主要方向，保留两个原视角各 11% 的权重。单一像元不能
                # 把院子抬到两个既有街区之上，或把院子挖到两片地面之下。
                target = .78 * np.clip(bare, min(a,b), max(a,b)) + .11 * (a+b)
                controls[key][label].append(target)
                controls[site][other].append(target)
                pairs.append(dict(line=key, station=stop["name"], site=site, model=label,
                                  areaModel=other, restored=(site,*other) in restored, overlap=round(ratio, 3), bare=round(bare, 2),
                                  before=[round(float(a), 2), round(float(b), 2)]))
    return controls, pairs

def propose(tiles, shape, value, offset, axis, edges, terrain, fixed, entrances):
    """限于建筑占地和周围 25 米过渡带。不改变轨面、道路铺装、出入口、临水网格和重点实测轮廓。"""
    search = shapely.STRtree(shape)
    plots = np.asarray(shapely.bounds(shape)).reshape(-1, 2, 2)
    changes = {}
    for key, tile in tiles.items():
        coarse = math.isqrt(len(tile["e"])) - 1
        factor = tile.get("slopes", {}).get("divisions", 8 if entrances is not None else 256//coarse)
        n = coarse * factor
        uv = tile_uv(tile["c"], plots.reshape(-1, 2)).reshape(plots.shape) * n
        mask = np.zeros((n+1,n+1), bool)
        for corners in uv:
            left, top = np.clip(np.floor(corners.min(axis=0)-9), 0, n+1).astype(int)
            right, bottom = np.clip(np.ceil(corners.max(axis=0)+9), 0, n+1).astype(int)
            mask[top:bottom,left:right] = True
        if not mask.any():
            continue
        j, i = np.nonzero(mask)
        uv = np.column_stack((i,j)) / n
        xy = tile_points(tile["c"], *uv.T)
        points = shapely.points(xy)
        idx, k = search.query(points, predicate="dwithin", distance=25.)
        if not len(idx):
            continue
        step = np.linalg.norm(np.subtract(tile["c"][2:4], tile["c"][:2]))/n
        gap = shapely.distance(points[idx], shape[k])
        reach = smooth((25.-gap) / (25.-step))
        weights = reach / (1.+(.27*gap)**4)
        weight = np.bincount(idx, weights, minlength=len(xy))
        influence = np.zeros(len(xy))
        np.maximum.at(influence, idx, reach)
        grid = grid_delta(tile) if "slopes" in tile else np.zeros(mask.shape, np.int16)
        raw = interpolate(np.asarray(tile["e"]).reshape(coarse+1, coarse+1), uv)*.2
        old = raw + grid[j,i]*.01
        desired = np.bincount(idx, weights*value[k], minlength=len(xy)) / np.maximum(weight,1e-10)
        change = desired - old
        # 首先在外墙下拟合台地。地块外只允许向去地物高程修正，墙脚至山坡逐渐过渡。
        ref, _ = terrain.reference(xy + offset, 32648)
        toward = np.clip(change, np.minimum(0., ref-old), np.maximum(0., ref-old))
        distance = np.full(len(xy), 25.)
        np.minimum.at(distance, idx, gap)
        change += (toward - change) * smooth((distance - step) / 8.)
        safety = edges.setback(xy, step)
        rails = axis.query(xy)[0]
        safety *= smooth((rails-16.)/11.)
        if entrances is not None and len(entrances):
            safety *= smooth((cKDTree(entrances).query(xy)[0]-9.)/9.)
        for protected in fixed:
            safety *= smooth((shapely.distance(points,protected)-step*1.45)/9.)
        motion = np.clip(change, -12., 12.) * influence * safety
        delta = np.rint(motion*100).astype(np.int16)
        if not np.any(delta):
            continue
        grid[j,i] += delta
        keep_shore(tile, grid, lots=True)
        changes[key] = grid
    if not changes:
        return False
    patches = {key:(changes[key] if key in changes else grid_delta(tile))
               for key,tile in tiles.items() if key in changes or "slopes" in tile}
    sew(patches)
    constrain(tiles, patches)
    for name, grid in patches.items():
        tile = tiles[name]
        pack(tile, grid, (len(grid)-1)//(math.isqrt(len(tile["e"]))-1))
    return True


def align_heights(key, data, offset):
    """原鸟瞰图的 14 米是缺少楼高时的默认值，四处住宅保留正线模型的估计楼高。"""
    if key == 493:
        home = data["tiles"]["14-13040-6782"]["b"][45]
        center = np.asarray(home[2:]).reshape(-1,2).mean(axis=0)
        assert np.linalg.norm(center+offset-[648990.80,-3271116.65]) < .2
        assert home[1] == 14
        home[1] = 24
    if key == 495:
        roofs = data["tiles"]["14-13040-6783"]["b"]
        for index, east, height in [(74,648219.7,18),(75,648178.8,12),(77,648150.8,18)]:
            center = np.asarray(roofs[index][2:]).reshape(-1,2).mean(axis=0)
            assert abs(center[0]+offset[0]-east) < .3
            assert roofs[index][1] == 14
            roofs[index][1] = height


def run(api, terrain, report, streets):
    if streets:
        pairs = read(report)
        regions = STREET_AREAS
    else:
        restored = extend_partial_plots(api)
        controls, pairs = find_pairs(api, terrain, restored)
        assert {(p["site"],*p["areaModel"]) for p in pairs if p["restored"]} == restored
        regions = list(controls)
    tracks = read(api/"tracks.json")
    updates = {}
    for key in regions:
        aerial = isinstance(key, int)
        folder = "places" if aerial else "scenes"
        file_name = api/folder/f"{key}.gz"
        data = read(file_name)
        tiles = data["tiles"]
        offset = origin(tiles, 32648)
        if aerial:
            arms = [data["rail"], *data.get("connections", [])]
            rails = cKDTree(np.vstack([np.asarray(arm["rows"])[:,[0,2]] for arm in arms]))
            entrances = [r[1::2] for r in data["exits"]]
        else:
            axis = Axis(key, tracks[key], tiles, [0])
            assert axis.epsg == 32648
            rails = cKDTree(axis.xy - offset)
            entrances = None
        if streets:
            local_fields(key, data, offset, rails)
        else:
            align_heights(key, data, offset)
            group = controls[key]
            edges = StreetEdges(data, None)
            fixed = [shapely.Polygon(outline(tiles,(item,int(j))))
                     for item,tile in tiles.items() for j in tile.get("surveyed",{})]
            shape = np.asarray([shapely.Polygon(outline(tiles, label)) for label in group])
            goal = np.asarray([np.median(levels) for levels in group.values()])
            propose(tiles, shape, goal, offset, rails, edges, terrain, fixed, entrances)
        save(file_name, data)
        print(key, flush=True)
        updates[key] = tiles, offset

    def surface(key):
        if key not in updates:
            folder = "places" if isinstance(key,int) else "scenes"
            tiles = read(api/folder/f"{key}.gz")["tiles"]
            updates[key] = tiles, origin(tiles,32648)
        return updates[key]

    for pair in pairs:
        tiles, offset = surface(pair["line"])
        area, origin_area = surface(pair["site"])
        point = outline(tiles, pair["model"]).mean(axis=0)[None]
        first = elevations(tiles, point)[0]
        second = elevations(area, point+offset-origin_area)[0]
        pair["after"] = [round(float(first), 2), round(float(second), 2)]
    return pairs


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", type=Path, required=True)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--streets", action="store_true", help="在第一轮重算地基后，校准相邻巷道和台地")
    args = parser.parse_args()
    api = args.api.resolve()
    if api in (Path("public/api").resolve(), Path("dist/api").resolve()):
        parser.error("必须传入未发布的独立工作副本")
    results = run(api, Terrain(args.reference), args.report, args.streets)
    args.report.write_bytes(orjson.dumps(results, option=orjson.OPT_INDENT_2)+b"\n")
