"""对陡坡上一整排住宅按院落接坡。两种视角共享外墙控制点，各自保留道路和轨道净空。"""
import argparse
import math
from pathlib import Path

import numpy as np
import orjson
import shapely
from scipy.spatial import cKDTree

from bake import Roads, pack, sew
from bounded import constrain
from hill_streets import protect_shore
from lots import StreetEdges
from survey import Axis, grid_delta, interpolate, origin, read, save, smooth, tile_points, tile_uv


# 每个控制点为一栋楼的水平中心、楼高、估计地面和两向缓坡。按 48N 东向和南向找回同一外墙，
# 不依赖瓦片内楼号。站口的高架步道、架空站房、车辆段与已经校准的校舍不在其中。
TIANJIANG = [
    (648990.87, -3271116.61, 24., 210.2, .068, .02),
    (649042.47, -3271164.68, 3.2, 219.1, .027, .016),
    (649040.92, -3271094.73, 3.2, 227.2, .025, .018),
]
FOTUGUAN = [
    (648143.44, -3270166.79, 4.2, 263.45, .025, .052),
    (648097.02, -3270135.76, 5.2, 264.16, .008, .041),
    (648198., -3270192.47, 3.7, 272.14, .041, .034),
]
NIUJIAOTUO = [
    (649231.29, -3271480.65, 3.2, 242.34, .031, -.01),
    (649283.26, -3271477.8, 3.2, 246.37, .029, .01),
    (649234.39, -3271509.1, 3.2, 243.42, .038, -.015),
    (649215.66, -3271536.13, 3.2, 238.14, .045, .031),
    (649234.48, -3271657.33, 18.5, 231.71, .047, .017),
    (649222.44, -3271603.99, 7.1, 231.85, .041, .011),
    (649265.99, -3271599.98, 7.8, 241.62, .036, .015),
    (649230.09, -3271574.88, 6., 237.8, .048, .014),
]
# 6 号线已入隧道，低位的火炬街和桂花街从高层楼下绕行。
JIANGBEI = [
    (652158.31, -3272560.79, 30., 232.75, .018, -.043),
    (652250.03, -3272651.19, 9.1, 237.86, .032, -.037),
]
# 龙汇路与匝道位于不同标高，仅按两条道路各自的低侧界面估计台地。
BABIN = [
    (646905.73, -3257362.89, 8.4, 219.18, -.03, -.093),
    (646930.16, -3257364.6, 8.4, 222.38, .041, -.064),
]
GROUPS = {
    "cq2": TIANJIANG + FOTUGUAN + NIUJIAOTUO,
    "cq3": TIANJIANG + NIUJIAOTUO,
    493: TIANJIANG + NIUJIAOTUO,
    495: FOTUGUAN,
    "cq6": JIANGBEI,
    "cq18": BABIN,
}


def match(tiles, offset, controls):
    lookup = cKDTree(controls[:, :2] - offset)
    polygons = [None] * len(controls)
    labels = [None] * len(controls)
    protected = []
    for name, tile in tiles.items():
        if not tile["b"]:
            continue
        coords = [np.asarray(row[2:]).reshape(-1, 2) for row in tile["b"]]
        mid = np.array([points.mean(axis=0) for points in coords])
        distance, index = lookup.query(mid)
        for i in np.flatnonzero(distance < .32):
            n = index[i]
            assert polygons[n] is None and abs(tile["b"][i][1] - controls[n,2]) < .02
            assert str(i) not in tile.get("surveyed", {})
            polygons[n] = shapely.Polygon(coords[i])
            labels[n] = [name, int(i)]
        for idx in tile.get("surveyed", {}):
            protected.append(shapely.Polygon(coords[int(idx)]))
    if None in polygons:
        raise ValueError(f"缺少校准轮廓 {controls[polygons.index(None)]}")
    return np.array(polygons), labels, protected


def adjust(data, key, tracks, lines):
    aerial = isinstance(key, int)
    tiles = data["tiles"]
    offset = origin(tiles, 32648)
    controls = np.asarray(GROUPS[key])
    shapes, labels, protected = match(tiles, offset, controls)
    local = controls[:, :2] - offset
    plots = shapely.STRtree(shapes)
    if aerial:
        arms = [data["rail"], *data.get("connections", [])]
        rails = cKDTree(np.vstack([np.asarray(arm["rows"])[:, [0,2]] for arm in arms]))
        entrances = np.array([entry[1::2] for entry in data["exits"]])
        streets = StreetEdges(data, None)
    else:
        stops = [i for i,s in enumerate(lines[key]) if s["type"] != "tunnel"]
        axis = Axis(key, tracks[key], tiles, stops)
        rails = cKDTree(axis.xy[axis.visible] - offset)
        streets = Roads([r for r in data["roads"] if not r.get("retired")], True)
    boxes = np.asarray(shapely.bounds(shapes)).reshape(-1,2,2)
    changes = {}
    halo = 25.
    for name, tile in tiles.items():
        coarse = math.isqrt(len(tile["e"])) - 1
        factor = tile.get("slopes",{}).get("divisions", 8 if aerial else 256//coarse)
        n = coarse * factor
        step = np.linalg.norm(np.subtract(tile["c"][2:4], tile["c"][:2]))/n
        windows = tile_uv(tile["c"], boxes.reshape(-1,2)).reshape(boxes.shape)*n
        mask = np.zeros((n+1,n+1), bool)
        margin = 2 + math.ceil(halo/step)
        for window in windows:
            x,z = np.clip(np.floor(window.min(axis=0)-margin), 0, n+1).astype(int)
            u,v = np.clip(np.ceil(window.max(axis=0)+margin), 0, n+1).astype(int)
            mask[z:v,x:u] = True
        if not mask.any():
            continue
        j,i = np.nonzero(mask)
        uv = np.column_stack((i,j)) / n
        xy = tile_points(tile["c"], *uv.T)
        vertices = shapely.points(xy)
        ids,k = plots.query(vertices, predicate="dwithin", distance=halo)
        if not len(ids):
            continue
        gap = shapely.distance(vertices[ids], shapes[k])
        desired = controls[k,3] + np.sum((xy[ids]-local[k])*controls[k,4:], axis=1)
        alpha = smooth((halo-gap)/(halo-step*1.35))
        # 同一网格受两座楼牵制时，以更靠近的建筑为主，院墙之间留一段连续坡面。
        weight = alpha/(1.+(.21*gap)**4)
        influence = np.zeros(len(xy))
        np.maximum.at(influence, ids, alpha)
        grid = grid_delta(tile) if "slopes" in tile else np.zeros_like(mask,dtype=np.int16)
        raw = interpolate(np.asarray(tile["e"]).reshape(coarse+1,coarse+1), uv)*.2
        old = raw + grid[j,i]*.01
        total = np.bincount(ids, weight, minlength=len(xy))
        change = np.bincount(ids, weight*(desired-old[ids]), minlength=len(xy))/np.maximum(total,1.e-10)
        # 双向单轨中心和两侧 2.4 米采样带，加上细格对角线的插值余量。
        safety = smooth((rails.query(xy)[0]-11.65)/3.2)
        if aerial:
            safety *= smooth(streets.setback(xy,step)/.28)
            if len(entrances):
                safety *= smooth((cKDTree(entrances).query(xy)[0]-8.)/8.)
        for protected_plot in protected:
            safety *= smooth((shapely.distance(vertices,protected_plot)-1.48*step)/8.)
        goal = old + change * influence * safety
        if not aerial:
            goal = streets.limit(xy,old,goal,step)
        delta = np.zeros_like(grid)
        delta[j,i] = np.rint((goal-old)*100).astype(np.int16)
        protect_shore(tile, delta)
        if delta.any():
            changes[name] = grid+delta

    patches = {name:(changes[name] if name in changes else grid_delta(t))
               for name,t in tiles.items() if name in changes or "slopes" in t}
    sew(patches)
    guarded = constrain(tiles, patches)
    for name, grid in patches.items():
        tile = tiles[name]
        pack(tile, grid, (len(grid)-1)//(math.isqrt(len(tile["e"]))-1))
    return dict(map=key, plots=labels, guarded=guarded)


def run(api):
    records = []
    tracks = read(api/"tracks.json")
    lines = {row["id"]:row["stations"] for row in read(api/"network.json")}
    for key in GROUPS:
        file_name = api/("places" if isinstance(key,int) else "scenes")/f"{key}.gz"
        data = read(file_name)
        result = adjust(data, key, tracks, lines)
        save(file_name, data)
        records.append(result)
        print(key, flush=True)
    return records


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    api = args.api.resolve()
    if api in (Path("public/api").resolve(), Path("dist/api").resolve()):
        parser.error("必须传入未发布的独立工作副本")
    args.report.write_bytes(orjson.dumps(run(api), option=orjson.OPT_INDENT_2) + b"\n")
