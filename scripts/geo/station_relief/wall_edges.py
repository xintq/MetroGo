"""对露天站周围的外墙向外取样，识别紧贴首层窗户突起的尖坡。保留真实台地和远处正常遮挡。"""
import argparse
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
from survey import Axis, elevations, grid_delta, interpolate, read, save, smooth, tile_points, tile_uv


def samples(tiles, axis):
    """逐段查外墙，分栋之间的切线和跨过另一段楼体的探针不参与。"""
    sites = axis.normal_points(axis.meters[axis.stops], np.zeros(len(axis.stops))) - axis.offset
    tree = cKDTree(sites)
    probes = []
    properties = []
    walls = []
    for key, tile in tiles.items():
        ignore = set(tile.get("railBuildings", ())) | set(tile.get("waterPlots", ()))
        if tile.get("crossingStation"):
            ignore.add(tile["crossingStation"]["index"])
        elif axis.key == "cq3" and key == "26081-13565":
            # 这一步先于下层站房定位。架空层没有需要回退的整圈外墙，仍按 12 根柱脚复查。
            assert tile["b"][149][2:5] == [3285.1, -20464.2, 3332.7]
            ignore.add(149)
        for index, row in enumerate(tile["b"]):
            if index in ignore:
                continue
            outline = np.asarray(row[2:]).reshape(-1, 2)
            center = outline.mean(axis=0)
            near, closest = tree.query(center)
            if near > 490:
                distance, slot = axis.tree.query(center + axis.offset)
                if distance > 200 or not axis.visible[slot]:
                    continue
                meter = axis.at[slot] + (center + axis.offset-axis.xy[slot]) @ axis.tangent[slot]
                if not axis.in_station_band(meter, distance, slot):
                    continue
            poly = shapely.Polygon(outline)
            if not poly.is_valid:
                raise ValueError(f"{axis.key} {key} {index} 建筑外墙不是简单多边形")
            number = len(walls)
            walls.append((key, index, axis.stops[closest], poly))
            pieces = tile.get("terraces", {}).get(str(index))
            if not pieces:
                pieces = [[*tile["footings"][2*index:2*index+2], *row[2:]]]
            for piece in pieces:
                ring = np.asarray(piece[2:]).reshape(-1, 2)
                sign = 1 if shapely.is_ccw(shapely.LinearRing(ring)) else -1
                for a,b in zip(ring, np.roll(ring, -1, axis=0)):
                    vector = b-a
                    length = np.linalg.norm(vector)
                    if length < 1.6:
                        continue
                    count = math.ceil(length/4.)
                    along = (np.arange(count)+.5)/count
                    mid = a + along[:,None]*vector
                    normal = sign*vector[[1,0]]*[1,-1]/length
                    probes.append(mid[:,None] + np.array([.22,1.3,2.4])[None,:,None]*normal)
                    properties.append(np.tile([number, piece[1]*.01+.2], (count,1)))
    if not probes:
        return [], [], 0
    points = np.vstack(probes)
    info = np.vstack(properties)
    owners = info[:,0].astype(int)
    shapes = np.array([row[3] for row in walls])
    external = ~shapely.contains_xy(shapes[owners], *points[:,0].T)
    external &= ~shapely.contains_xy(shapes[owners], *points[:,1].T)
    ground = elevations(tiles, points[external].reshape(-1,2)).reshape(-1,3)
    rise = ground - info[external,1,None]
    rows = []
    for i, j in zip(np.flatnonzero(rise[:,1] > .8), np.flatnonzero(external)[rise[:,1] > .8]):
        rows.append((owners[j], points[j,1], info[j,1], rise[i]))
    return rows, walls, int(np.isfinite(ground[:,1]).sum())


def cutback(data, axis, rows):
    """只后退紧邻外墙的过陡坡面。约束整栋高差，避开轨道和相邻路面。"""
    tiles = data["tiles"]
    fixed = [shapely.Polygon(np.asarray(t["b"][int(i)][2:]).reshape(-1,2))
             for t in tiles.values() for i in t.get("surveyed",{})]
    targets = np.array([xy for _,xy,_,_ in rows])
    heights = np.array([level for _,_,level,_ in rows])
    excess = np.array([rise[1] for _,_,_,rise in rows])
    tree = shapely.STRtree(shapely.points(targets))
    edges = StreetEdges(data, None)
    changes = {}
    for name, tile in tiles.items():
        if not tile.get("slopes"):
            continue
        coarse = math.isqrt(len(tile["e"])) - 1
        grid = grid_delta(tile)
        n = len(grid)-1
        cells = tile_uv(tile["c"], targets)*n
        cover = np.zeros_like(grid,dtype=bool)
        for x,z in np.rint(cells).astype(int):
            if -5<=x<=n+5 and -5<=z<=n+5:
                cover[max(0,z-5):z+6, max(0,x-5):x+6] = True
        if not cover.any():
            continue
        step = np.linalg.norm(np.subtract(tile["c"][2:4], tile["c"][:2]))/n
        j,i = np.nonzero(cover)
        uv = np.column_stack((i,j))/n
        xy = tile_points(tile["c"], *uv.T)
        points = shapely.points(xy)
        ids,k = tree.query(points, predicate="dwithin", distance=12.)
        if not len(ids):
            continue
        raw = interpolate(np.asarray(tile["e"]).reshape(coarse+1, coarse+1), uv)*.2
        old = raw + grid[j,i]*.01
        gap = np.linalg.norm(xy[ids] - targets[k], axis=1)
        reach = smooth((12.-gap) / (12.-1.16*step))
        # 外墙往外约 2 米保留散水或坡脚。再向外顺坡退回旧地面，不能在另一侧留下高坎。
        limit = heights[k] + .24 + np.maximum(0.,gap-2.2)*.48
        amount = np.minimum(np.maximum(0.,old[ids]-limit),np.minimum(8.5,2.1*excess[k]+1.2))
        cut = np.zeros(len(xy))
        np.maximum.at(cut, ids, amount*reach)
        meter,side,_,distance,_ = axis.locate(xy+axis.offset)
        guard = smooth((distance-13.)/6.)*smooth(edges.setback(xy,step*.88)/.092)
        if axis.key in ("dl201","dl202"):
            guard *= smooth((np.abs(side)-31.)/9.)
        if axis.key=="dl202":
            guard[(meter>6790)&(meter<7850)&(np.abs(side)<145)] = 0.
        for shape in fixed:
            guard *= smooth((shapely.distance(points,shape)-step*1.48)/6.)
        delta = np.zeros_like(grid)
        delta[j,i] = np.rint(-cut*guard*100).astype(np.int16)
        protect_shore(tile, delta)
        if delta.any():
            changes[name] = grid+delta
    if not changes:
        return None
    patches = {name:(changes[name] if name in changes else grid_delta(t))
               for name,t in tiles.items() if name in changes or "slopes" in t}
    sew(patches)
    guarded = constrain(tiles, patches)
    for name, grid in patches.items():
        tile = tiles[name]
        pack(tile, grid, (len(grid)-1)//(math.isqrt(len(tile["e"]))-1))
    return dict(blocks=len(changes),guarded=guarded)

def run(api, apply, only):
    report = []
    review = []
    tracks = read(api/"tracks.json")
    for line in read(api/"network.json"):
        key = line["id"]
        stops = [i for i, stop in enumerate(line["stations"]) if stop["type"] != "tunnel"]
        if not stops or only and key not in only:
            continue
        file_name = api / f"scenes/{key}.gz"
        scene = read(file_name)
        axis = Axis(key, tracks[key], scene["tiles"], stops)
        rows, walls, count = samples(scene["tiles"], axis)
        stats = dict(line=key, plots=len(walls), samples=count, over80cm=len(rows),
                     wallsOver80cm=len({r[0] for r in rows}),
                     wallsOver2m=len({r[0] for r in rows if r[3][1] > 2.}))
        report.append(stats)
        if apply and rows:
            result = cutback(scene, axis, rows)
            if result:
                stats.update(result)
                save(file_name, scene)
                print(key, flush=True)
        for plot, xy, level, rise in rows:
            if rise[1] < 2:
                continue
            tile, index, stop, _ = walls[plot]
            review.append(dict(line=key, station=line["stations"][stop]["name"], tile=tile, index=index,
                               xy=xy.round(2).tolist(), base=round(level,2), outsideRise=rise.round(2).tolist()))
    totals = {k:sum(item[k] for item in report) for k in ("plots","samples","over80cm","wallsOver80cm","wallsOver2m")}
    return dict(totals=totals, perLine=report, review=review)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--only", nargs="+")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    api = args.api.resolve()
    if args.apply and api in (Path("public/api").resolve(), Path("dist/api").resolve()):
        parser.error("必须传入未发布的独立工作副本")
    result = run(api, args.apply, args.only)
    if not args.apply:
        print(result["totals"])
    args.report.write_bytes(orjson.dumps(result, option=orjson.OPT_INDENT_2 | orjson.OPT_SERIALIZE_NUMPY) + b"\n")
