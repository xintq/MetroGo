"""较长的厂房、车辆段和公共建筑不能把两端的屋顶信号当成两座山。按完整场坪、门口和周边街面接坡。"""
import argparse
from dataclasses import dataclass
import math
from pathlib import Path

import numpy as np
import orjson
import shapely
from scipy.spatial import cKDTree

from bake import pack, sew
from bounded import constrain
from hill_streets import protect_shore
from lots import StreetEdges
from roadbed import adjust as adjust_ground_streets
from survey import Axis, grid_delta, interpolate, origin, read, save, smooth, tile_points, tile_uv


@dataclass(frozen=True)
class Site:
    line: str
    point: int
    center: tuple[float, float]
    way: int
    kind: str
    area: int
    label: str
    drives: tuple[int, ...] = ()


# 投影坐标沿用本机底图，向东、向南为正。平面位置按 OSM 轮廓，竖向按两份地形和现有路口估计。
SITES = [
    Site("cq4", 569, (660630.51, -3276705.65), 658745474, "depot", 20715, "唐家沱车辆段东北库", (862, 866, 867)),
    Site("cq6", 619, (652810.36, -3272479.95), 486221629, "theatre", 19521, "重庆大剧院", (1267,)),
    Site("cq6", 619, (652279., -3272505.4), 486221622, "bank", 4302, "农行重庆市分行"),
    Site("dl201", 431, (378306.72, -4308176.28), 962284511, "studio", 34704, "大连广播电视中心", (503, 515)),
    Site("dl202", 460, (371264.21, -4301694.15), 219328459, "factory", 42030, "华录集团厂房"),
    Site("cq3", 544, (654895.17, -3286198.17), 703447513, "industrial", 15902, "回兴厂房"),
    Site("cq5", 610, (640175.16, -3260164.15), 736571421, "workshop", 51354, "中梁山钢结构厂房"),
    Site("cq1", 482, (639371.54, -3276597.17), 0, "long", 34035, "双碑南北长楼"),
]


def locate(site, tiles, center):
    if site.kind == "studio":
        return shapely.Polygon(np.array([[-110.1,-74.6],[91.8,-96.7],[108.7,76.1],[-90.3,95.1]]) + center)
    for tile in tiles.values():
        for i, row in enumerate(tile["b"]):
            footprint = np.asarray(row[2:]).reshape(-1, 2)
            if np.linalg.norm(footprint.mean(axis=0) - center) > .3:
                continue
            polygon = shapely.Polygon(footprint)
            assert abs(polygon.area - site.area) < max(45, site.area * .007)
            if site.kind in ("depot", "workshop", "factory"):
                # 这三处约 48 米是行车图对缺少楼层时的默认值，改用站区中同一轮廓的高度。
                assert row[1] in (14, 48)
                row[1] = 14
            if site.way:
                tile.setdefault("surveyed", {})[str(i)] = [site.way, site.kind]
            return polygon
    raise ValueError(f"{site.label} 缺少原始轮廓")


def yard_axes(delta):
    # 从西南侧入库沿 1085235031 至 1085235044 向东北。与西侧另一座库房不共线。
    return (delta @ np.array([[.73262512, .68063237], [-.68063237, .73262512]])).T


def level(kind, delta):
    x, z = delta.T
    if kind == "depot":
        along, _ = yard_axes(delta)
        return 235.12 + .0013 * along
    if kind == "theatre":
        return 211.25 - .014 * x - .012 * z
    if kind == "bank":
        return 226.62 - .012 * x - .038 * z
    if kind == "studio":
        return 36.44 + .010 * x + .008 * z
    if kind == "factory":
        return 46.96 - .009 * x - .005 * z
    if kind == "workshop":
        return 286.45 + .006 * x - .004 * z
    if kind == "industrial":
        return 465.2 + .017 * x - .012 * z
    assert kind == "long"
    return 213.35 - .017 * x - .000065 * z**2


def regrade(data, site, center):
    """以原路口和周边路缘为端点。对闭环使用同一高程，避免出现折返处的竖向断口。"""
    changes = []
    strips = []
    for index in site.drives:
        road = data["roads"][index]
        assert road["rank"] == 0 and not road["bridge"] and road["width"] == 4
        points = np.array(road["points"]).reshape(-1, 5)
        coords = points[:, [0, 2]] * .01
        distance = points[:, 3] * .01
        previous = points[:, 1] * .01
        desired = level(site.kind, coords - center) + .64
        if index == 867:
            assert np.linalg.norm(coords[0] - coords[-1]) < .02
            # 北侧支路经 862 上坡。将原来横穿车场的 25% 纵坡移到西北角。
            run = np.minimum(distance, distance[-1] - distance)
            desired = np.maximum(desired, 241.92 - .103 * run)
        elif index == 862:
            crest = np.interp(95.6, distance, previous)
            desired = np.where(distance < 95.6, 241.92 + (crest - 241.92)*distance/95.6, previous)
        elif index == 866:
            desired = np.interp(distance, [0., 55., 112.], [235.57, 237.04, np.interp(112., distance, previous)])
            desired[distance >= 112.] = previous[distance >= 112.]
        elif index in (503, 1267):
            desired += (previous[0] - desired[0]) * smooth(1. - distance/28.)
        else:
            assert index == 515
            # 两条内部车道的交点在同一片缓坡，不能继承原屋顶的局部高度。
        points[:, 1] = np.rint(desired * 100)
        road["points"] = points.ravel().tolist()
        after = points[:, 1] * .01
        maximum = float(np.max(np.abs(np.diff(after)) / np.diff(distance)))
        assert maximum < .15, (index, maximum)
        changes.append(dict(road=index, maxGrade=round(maximum, 4), first=round(after[0], 2), last=round(after[-1], 2)))
        # 只影响接坡路段及相邻的原样路端。
        end = {862: 122, 866: 125}.get(index, np.inf)
        active = distance <= end
        strips.append((shapely.LineString(coords[active]), distance[active], after[active]))
    return changes, strips


def approach(xy, current, step, strips):
    if not strips:
        return current
    points = shapely.points(xy)
    closest = np.full(len(xy), np.inf)
    surface = current.copy()
    for line, meters, heights in strips:
        separation = shapely.distance(points, line)
        use = (separation < closest) & (separation < 19)
        if not use.any():
            continue
        along = shapely.line_locate_point(line, points[use])
        target = np.interp(along, meters, heights) - .64
        # 支路末端以原坡衔接，禁止将末点的标高延伸到下一段下坡上。
        beyond = along >= meters[-1] - .12
        target[beyond] = np.minimum(target[beyond], current[use][beyond])
        surface[use] = target
        closest[use] = separation[use]
    # 行车道下保留土路基。两侧留出三角网的插值过渡区。
    return current + (surface - current) * smooth((17. - closest)/(15. - 1.21*step))


def reform(data, axis, site, offset, aerial, drive):
    tiles = data["tiles"]
    center = np.array(site.center) - offset
    polygon = locate(site, tiles, center)
    roads, strips = [], []
    if not aerial:
        roads, strips = regrade(data, site, center)
    elif site.kind == "depot":
        # 行车图里的地面已经接好坡。投影同一条环路和两条支路，避免站区路面横向倾斜。
        for index in site.drives:
            points = np.array(drive["roads"][index]["points"]).reshape(-1,5)*.01
            end = {862:141, 866:183}.get(index, np.inf)
            rows = points[points[:,3] <= end]
            strips.append((shapely.LineString(rows[:,[0,2]] + axis.offset-offset), rows[:,3], rows[:,1]))
    shoulder = 36. if site.kind in ("industrial", "depot", "theatre") else 23.
    envelope = shapely.union_all([polygon, *(row[0].buffer(4.) for row in strips)])
    if aerial:
        arms = [data["rail"], *data.get("connections", [])]
        rails = cKDTree(np.vstack([np.asarray(arm["rows"])[:, [0,2]] for arm in arms]))
        entrances = np.array([entry[1::2] for entry in data["exits"]])
        streets = StreetEdges(data, None)
    else:
        rails = cKDTree(axis.xy - offset)
        streets = StreetEdges({"roads":[road for i,road in enumerate(data["roads"]) if i not in site.drives]}, None)

    changes = {}
    for key, tile in tiles.items():
        coarse = math.isqrt(len(tile["e"])) - 1
        factor = tile.get("slopes", {}).get("divisions", 8 if aerial else 256//coarse)
        n = coarse * factor
        step = np.linalg.norm(np.subtract(tile["c"][2:4], tile["c"][:2]))/n
        bounds = shapely.box(*envelope.buffer(shoulder+2*step).bounds)
        corners = np.array(bounds.exterior.coords)[:-1]
        rect = tile_uv(tile["c"], corners) * n
        first = np.clip(np.floor(rect.min(axis=0)), 0, n+1).astype(int)
        last = np.clip(np.ceil(rect.max(axis=0)), 0, n+1).astype(int)
        if np.any(last <= first):
            continue
        i,j = (a.ravel() for a in np.meshgrid(np.arange(first[0],last[0]), np.arange(first[1],last[1])))
        uv = np.column_stack((i,j)) / n
        coords = tile_points(tile["c"], *uv.T)
        grid = grid_delta(tile) if "slopes" in tile else np.zeros((n+1,n+1),np.int16)
        raw = interpolate(np.asarray(tile["e"]).reshape(coarse+1, coarse+1), uv)*.2
        old = raw + grid[j,i]*.01
        gap = shapely.distance(shapely.points(coords), polygon)
        desired = level(site.kind, coords - center)
        weight = smooth((shoulder - gap) / (shoulder - 1.23*step))
        safety = smooth((rails.query(coords)[0] - 14.)/7.)
        if aerial and len(entrances):
            safety *= smooth((cKDTree(entrances).query(coords)[0]-10.)/6.)
        guard = streets.setback(coords, step)
        if site.kind == "depot":
            along, across = yard_axes(coords-center)
            # OSM 1085235059 的附楼、库后场、环形通道与主库共用场坪。
            yard = smooth((177.-abs(along))/20.) * smooth((across+70.)/9.) * smooth((103.-across)/24.)
            weight = np.maximum(weight, yard)
            if not aerial:
                safety *= np.where(along < -163., 1., smooth((across+70.)/9.))
        if aerial and site.kind in ("depot", "theatre", "studio"):
            # 这三个院内的站区图只有贴地路面，院内道路同地坪一起调整。
            if site.kind == "depot":
                # 四条厂区边路都要落在同一平台内，不能以建筑边界截断路缘下的填方。
                guard = np.ones(len(coords))
                weight = smooth((205.-abs(along))/49.)*smooth((across+70.)/7.)*smooth((112.-across)/32.)
                # 库门前的路口向西接入较高的既有支路，向南接到另一座库房。
                west = smooth((-along-147.)/90.)
                north = smooth((-across-10.)/36.)
                weight *= 1. - west * north
                weight *= 1. - smooth((-along-151.)/41.) * smooth((across-9.)/37.)
            elif site.kind == "theatre":
                # 临江侧另有下层道路，文华街和临江路保留原高度，门前小路稍后接坡。
                guard = streets.setback(coords, step * .8)
            else:
                guard = np.maximum(guard, smooth((shoulder-gap)/14.))
        strength = smooth(guard/.27)
        if not aerial and site.kind == "depot":
            # 862 的旧坡道从库角向西延伸到 865，与环路交点共用新高程。
            strength = np.maximum(strength, smooth((along+252.)/32.)*smooth((83.+across)/12.)*
                                  smooth((117.-across)/31.)*smooth((178.-along)/18.))
        proposal = old+(desired-old)*weight
        proposal = approach(coords, proposal, step, strips)
        if site.kind == "depot":
            # 西南库门比西北坡道路口低，挡墙收在路缘与库房外墙之间。
            if aerial:
                # 站区支路贴地渲染，以更宽的弧线从库门平台起坡，避免将西北角的高程带到门洞。
                arc = np.maximum(0., -across-42.) + .95*np.maximum(0., -along-143.)
                proposal = np.minimum(proposal, desired + np.minimum(.146*arc, np.maximum(0., gap-2.35)*1.18)
                                      + np.maximum(0., gap-25.)*.068)
            else:
                proposal = np.minimum(proposal, desired + np.maximum(0., gap-2.95)*1.25)
        movement = np.zeros_like(grid)
        movement[j,i] = np.rint((proposal-old)*safety*strength*100).astype(np.int16)
        protect_shore(tile, movement)
        if movement.any():
            changes[key] = grid+movement

    patches = {key:(changes[key] if key in changes else grid_delta(t))
               for key, t in tiles.items() if key in changes or "slopes" in t}
    sew(patches)
    guarded = constrain(tiles, patches)
    for name, grid in patches.items():
        tile = tiles[name]
        pack(tile, grid, (len(grid)-1)//(math.isqrt(len(tile["e"]))-1))
    detail = dict(name=site.label, way=site.way or None, blocks=list(changes), constrained=guarded, roads=roads)
    if aerial and site.kind == "depot":
        detail["curb"] = adjust_ground_streets(data, site.point)
    return detail


def run(api, selection):
    tracks = read(api / "tracks.json")
    routes = {r["id"]:r["stations"] for r in read(api / "network.json")}
    report = []
    for line in dict.fromkeys(site.line for site in SITES):
        if selection and line not in selection:
            continue
        scenes = [site for site in SITES if site.line == line]
        file_name = api / f"scenes/{line}.gz"
        scene = read(file_name)
        stops = [i for i,s in enumerate(routes[line]) if s["type"] != "tunnel"]
        axis = Axis(line, tracks[line], scene["tiles"], stops)
        for key in [line, *dict.fromkeys(site.point for site in scenes)]:
            aerial = isinstance(key, int)
            data = read(api / f"places/{key}.gz") if aerial else scene
            offset = origin(data["tiles"], axis.epsg) if aerial else axis.offset
            for site in scenes:
                if not aerial or key == site.point:
                    detail = reform(data, axis, site, offset, aerial, scene)
                    report.append(dict(map=key, **detail))
            save(api / f"places/{key}.gz" if aerial else file_name, data)
            print(key, flush=True)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", type=Path, required=True)
    parser.add_argument("--only", nargs="+")
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    api = args.api.resolve()
    if api in (Path("public/api").resolve(), Path("dist/api").resolve()):
        parser.error("必须传入未发布的独立工作副本")
    result = run(api, args.only)
    args.report.write_bytes(orjson.dumps(result, option=orjson.OPT_INDENT_2 | orjson.OPT_SERIALIZE_NUMPY) + b"\n")
