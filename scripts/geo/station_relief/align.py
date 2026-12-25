"""用实际行车地形和去地物高程共同核对山地站区。只调整驾驶地图也能确认的连续坡面。"""
import argparse
from collections import defaultdict
from pathlib import Path
import math
import orjson
import numpy as np
from scipy.ndimage import gaussian_filter, minimum_filter
from scipy.spatial import cKDTree
from scipy.optimize import linprog
from scipy.sparse import csr_matrix, vstack, eye
from survey import (Axis, Terrain, read, save, origin, station_id, elevations, tile_points, tile_uv,
                    grid_delta, interpolate, smooth)
from bake import pack, sew, keep_shore
from audit import footprints
from structures import YARD_CENTER


def support_matrix(tiles, blocks, index, dimension, points):
    """把实际地形的三角形内插写成稀疏矩阵，线性约束直接作用于楼角和道路端点。"""
    rows,cols,data = [],[],[]
    remaining = np.ones(len(points),bool)
    for name,tile in tiles.items():
        uv = tile_uv(tile["c"],points)
        valid = np.flatnonzero(remaining & ((uv>=-1e-8) & (uv<=1+1e-8)).all(axis=1))
        if not len(valid):
            continue
        remaining[valid] = False
        ids = index[blocks[name]]
        size = len(ids)-1
        exact = np.clip(uv[valid],0,1)*size
        lower = np.minimum(exact.astype(int),size-1)
        x,y = lower.T
        u,v = (exact-lower).T
        for i,j,w in [(0,0,np.maximum(0,1-u-v)),(1,0,np.minimum(u,1-v)),
                      (0,1,np.minimum(1-u,v)),(1,1,np.maximum(0,u+v-1))]:
            var = ids[y+j,x+i]
            keep = (var>=0) & (w>1e-8)
            rows.extend(valid[keep])
            cols.extend(var[keep])
            data.extend(w[keep])
    return csr_matrix((data,(rows,cols)),shape=(len(points),dimension))


def road_grades(routes):
    # 按路宽区分的补坡上限是游戏拟合参数。原有更陡的石阶与山路不再增加纵坡。
    return np.where(routes[:,7]==0, .15, np.where(routes[:,0]>=7, .075, .095))


def round_roads(routes, probe, ground, rate, cm):
    """同步地形增量和道路端点的两次厘米取整，避免把原有陡坡继续抬高一厘米。"""
    n = len(routes)
    endpoints = np.r_[0:n,4*n:5*n]
    weights = probe[endpoints]
    levels = (ground[[0,4]].ravel()+.39)*100
    before = np.rint(routes[:,[2,5]]*100)
    distance = np.hypot(routes[:,1]-routes[:,4],routes[:,3]-routes[:,6])
    allowed = np.maximum(abs(before[:,1]-before[:,0]),np.floor(distance*rate*100))
    for _ in range(120):
        heights = np.floor(levels+weights@cm+.5).reshape(2,n)
        difference = heights[1]-heights[0]
        bad = np.flatnonzero(abs(difference)>allowed)
        if not len(bad):
            return
        high = bad+(difference[bad]>0)*n
        # 只从高端撤去已加的填土。轨面、原始高程和没有调整的地块都不受影响。
        active = np.unique(weights[high].indices)
        assert np.any(cm[active]>0), "原站区路端与地面不一致"
        cm[active] = np.maximum(0,cm[active]-1)
    raise ArithmeticError("站区道路取整没有收敛")


def fit(tiles, blocks, ceiling, controls):
    """求每个格点可恢复的山坡高度。在所有上限内最大化总抬升，原地面始终是可行解。"""
    base = np.minimum(ceiling, gaussian_filter(ceiling, 2.6))
    for _ in range(24):
        limited = np.minimum(base,minimum_filter(base,size=3)+1.08)
        if np.array_equal(base,limited):
            break
        base = limited
    base = np.minimum(ceiling,gaussian_filter(base,1.3))
    variables = base>.0099
    bound = base[variables]
    if not len(bound):
        return np.zeros_like(ceiling,dtype=np.int16)
    n = len(bound)
    index = np.full(ceiling.shape,-1,dtype=np.int32)
    index[variables] = np.arange(n)

    def probes(xy):
        return support_matrix(tiles,blocks,index,n,xy)

    constraints = []

    def add(matrix,limit):
        if len(limit):
            constraints.append((matrix,limit))

    # 限制坡面的新增斜率，上下、左右和两条对角线都核对。
    iy,ix = np.nonzero(variables)
    bend = csr_matrix((n,n))
    for dx,dy in [(1,0),(-1,0),(0,1),(0,-1),(1,1),(-1,-1),(1,-1),(-1,1)]:
        other = index[np.clip(iy+dy,0,len(index)-1),np.clip(ix+dx,0,index.shape[1]-1)]
        keep = (other>=0)
        diff = eye(n,format="csr")-csr_matrix((np.ones(keep.sum()),(np.flatnonzero(keep),other[keep])),shape=(n,n))
        constraints.append((diff,np.full(n,.91*math.hypot(dx,dy))))
        if dx*dy==0:
            bend = bend+diff*.25
    constraints.extend([(bend,np.full(n,.18)),(-bend,np.full(n,.18))])
    routes = np.asarray([row[:8] for tile in tiles.values() for row in tile["r"]])
    if len(routes):
        a,b = routes[:,[1,3]],routes[:,[4,6]]
        # 逐段核对四分点、中点和端点。分开限制每段的正负坡度。
        rate = road_grades(routes)
        samples = np.vstack([a+(b-a)*t for t in (0,.25,.5,.75,1)])
        ground = elevations(tiles,samples).reshape(5,-1)
        test = probes(samples)
        size = len(routes)
        for start,end in [(0,1),(1,2),(2,3),(3,4),(0,2),(2,4),(0,4)]:
            least = np.linalg.norm(b-a,axis=1)*rate*(end-start)*.25
            delta = ground[end]-ground[start]
            change = test[size*end:size*(end+1)]-test[size*start:size*(start+1)]
            for sign in [1,-1]:
                limit = np.maximum(least-sign*delta-.015,0)
                usable = np.logical_and(np.isfinite(limit),change.getnnz(axis=1)>0)
                add(change[usable]*sign,limit[usable])
    # 楼角和各边中点与中心的高差，按现有起伏或 39 厘米两者中较大值留 24 厘米余量。
    plots = []
    for tile in tiles.values():
        for row in tile["b"]:
            ring = np.asarray(row[2:]).reshape(-1,2)
            center = ring.mean(axis=0)
            sides = (ring+np.roll(ring,1,axis=0))*.5
            outer = np.vstack((ring,sides))
            plots.append(np.hstack((outer,np.broadcast_to(center,outer.shape))))
    if plots:
        xy = np.vstack(plots)
        wall = probes(xy[:,:2])-probes(xy[:,2:])
        diff = elevations(tiles,xy[:,:2])-elevations(tiles,xy[:,2:])
        valid = np.isfinite(diff) & (wall.getnnz(axis=1)>0)
        for sign in [1,-1]:
            add(wall[valid]*sign,np.maximum(.39,np.abs(diff[valid]))+.24-sign*diff[valid])
    samples = probes(controls[:,:2])
    inside = samples.getnnz(axis=1)>0
    add(samples[inside],np.maximum(0,controls[inside,2]-.03))
    matrix = vstack([c[0] for c in constraints],format="csr")
    limits = np.concatenate([c[1] for c in constraints])
    # 即使相邻顶点被别的约束压低，若所有正项都取上界仍满足则可以提前排除。
    needed = (matrix.maximum(0)@bound)>limits+1e-8
    sol = linprog(-np.ones(n),A_ub=matrix[needed],b_ub=limits[needed],
                  bounds=np.column_stack((np.zeros(n),bound)),method="highs")
    assert sol.success,sol.message
    result = np.zeros_like(ceiling,dtype=np.int16)
    quantized = np.floor(sol.x*100).astype(np.int16)
    if len(routes):
        round_roads(routes,test,ground,rate,quantized)
    result[variables] = quantized
    return result


def slopes(terrain, branches, area, point):
    """以相邻建筑和两套高程共同支持的区域为起点。换乘站必须考虑其他线路。"""
    tiles = area["tiles"]
    offset = origin(tiles, 32648)
    centers = []
    for tile in tiles.values():
        for i, row in enumerate(tile["b"]):
            if i not in tile.get("railBuildings", ()):
                centers.append(np.asarray(row[2:]).reshape(-1,2).mean(axis=0))
    if not centers:
        return
    plots = cKDTree(centers)
    supports = []
    controls = []
    for _,_,near in branches:
        if not len(near):
            continue
        local = near[:,5:7]-offset
        before = elevations(tiles,local)
        reference, _ = terrain.reference(near[:,5:7],32648)
        # 所有同坐标采样都限制最大抬升量。只在两图可匹配的楼栋附近恢复连续坡面。
        headroom = np.minimum(reference,near[:,3])-before
        inside = np.isfinite(headroom)
        controls.append(np.column_stack((local,headroom,before))[inside])
        matched = plots.query(local)[0] < 2.5
        use = matched & (near[:,3] > before+5.25) & (reference > before+2.5)
        if use.any():
            supports.append(local[use])
    if not supports:
        return
    supports = np.vstack(supports)
    controls = np.vstack(controls)
    focus = cKDTree(supports)
    # 站区地面统一使用 14 级、64 格，每格细分 8 份。相邻瓦片展开在同一个索引平面上。
    keys = np.array([list(map(int,k.split("-"))) for k in tiles])
    divisions = 8
    side = 64
    step = side*divisions
    relative = keys[:,1:]-keys[:,1:].min(axis=0)
    width,height = relative.max(axis=0)*step + step + 1
    assert np.all(keys[:,0] == 14) and max(width,height)<=2049
    shape = (height,width)
    ceiling = np.zeros(shape)
    frozen = np.zeros(shape,dtype=bool)
    corners = {}
    patches = {}
    # 地形里所有现有轨道的两侧都受保护，包含不经过本线站台的分支。
    rail_xy = np.vstack([np.asarray(r["rows"])[:,[0,2]]
                         for r in [area["rail"],*area.get("connections",[])]])
    rail = cKDTree(rail_xy)
    exits = [row[1::2] for row in area["exits"]]
    access = cKDTree(exits) if exits else None
    for (name,tile), (x,y) in zip(tiles.items(),relative*step):
        assert len(tile["e"])==(side+1)**2
        corner = np.asarray(tile["c"]).reshape(4,2)
        corners[name] = np.s_[y:y+step+1,x:x+step+1]
        if "slopes" in tile:
            assert tile["slopes"]["divisions"]==divisions
            patches[name] = grid_delta(tile)
        else:
            patches[name] = np.zeros((step+1,step+1),np.int16)
        keep_shore(tile,frozen[corners[name]],True)
        uv = tile_uv(tile["c"],supports).T*step
        left,top = np.clip(np.floor(uv.min(axis=1)-32),0,step).astype(int)
        right,bottom = np.clip(np.ceil(uv.max(axis=1)+32),0,step).astype(int)
        if right<=left or bottom<=top:
            continue
        i,j = np.meshgrid(np.arange(left,right+1), np.arange(top,bottom+1))
        i,j = i.ravel(),j.ravel()
        xy = tile_points(corner,i/step,j/step)
        distance = focus.query(xy,distance_upper_bound=110)[0]
        used = np.isfinite(distance)
        if not used.any():
            continue
        xy,i,j = xy[used],i[used],j[used]
        # 在 110 米范围内自然退坡，同一片山腰上相邻住宅采用连续的坡面。
        blend = smooth((110-distance[used])/68)
        blend *= smooth((616-np.linalg.norm(xy,axis=1))/100)
        blend *= smooth((rail.query(xy)[0]-26)/20)
        if access:
            blend *= smooth((access.query(xy)[0]-10)/20)
        if point==493:
            blend *= smooth((np.linalg.norm(xy-[-18.15,190.675],axis=1)-50)/28)
        blend *= smooth((np.linalg.norm(xy+offset-YARD_CENTER,axis=1)-320)/75)
        grade = interpolate(np.asarray(tile["e"]).reshape(side+1,side+1),np.column_stack((i,j))/step)*.2
        grade += patches[name][j,i]*.01
        bare, surface = terrain.reference(xy+offset,32648)
        limit = bare - .35 - np.clip(surface-bare,0,20)*.047
        for axis,scene,_ in branches:
            drive = elevations(scene,xy+offset-axis.offset)
            limit = np.minimum(limit,np.nan_to_num(drive,nan=-1))
            blend *= smooth((axis.tree.query(xy+offset)[0]-25)/18)
        ceiling[j+y,i+x] = np.clip(limit-grade,0,22)*blend
    ceiling[frozen] = 0
    gain = fit(tiles,corners,ceiling,controls)
    if gain.max(initial=0)<25:
        return
    for name in patches:
        patches[name] += gain[corners[name]]
    sew(patches)
    for name,delta in patches.items():
        pack(tiles[name],delta,divisions)
    # 按最终厘米网格再测一次，换乘站取各线路共同允许的范围。
    change = elevations(tiles,controls[:,:2])-controls[:,3]
    assert np.min(change)>=-1e-5 and (change<=np.maximum(controls[:,2],0)+1e-5).all(),point
    road_count,raised = check_roads(tiles)
    return {"site":point,"lines":[axis.key for axis,_,_ in branches],
            "anchorSamples":len(supports),"verticesAbove25cm":int(np.sum(gain>=25)),
            "peakCm":int(gain.max()),"roads":road_count,"changedRoads":raised}


def check_roads(tiles):
    routes = np.asarray([row[:8] for tile in tiles.values() for row in tile["r"]])
    if not len(routes):
        return 0,0
    before = np.rint(routes[:,[2,5]]*100)
    xy = routes[:,[1,3,4,6]].reshape(-1,2)
    height = elevations(tiles,xy).reshape(-1,2)
    after = np.floor((height+.39)*100+.5)
    distance = np.hypot(routes[:,1]-routes[:,4],routes[:,3]-routes[:,6])
    grade = np.floor(distance*road_grades(routes)*100)
    max_change = np.maximum(grade,np.abs(before[:,0]-before[:,1]))
    assert np.all(abs(after[:,0]-after[:,1])<=max_change)
    return len(routes),int(np.any(after!=before,axis=1).sum())


def run(api,terrain):
    tracks = read(api/"tracks.json")
    places = read(api/"places.json")["places"]
    areas = defaultdict(list)
    for line in read(api/"network.json"):
        if line["city"]!="cq":
            continue
        key = line["id"]
        stops = [i for i,s in enumerate(line["stations"]) if s["type"]!="tunnel"]
        if not stops:
            continue
        scene = read(api/"scenes"/f"{key}.gz")["tiles"]
        axis = Axis(key,tracks[key],scene,stops)
        rows,_ = footprints(axis,scene,axis.offset)
        for i in stops:
            point = station_id(places,line,line["stations"][i])
            near = rows[abs(rows[:,0]-axis.meters[i])<=450]
            areas[point].append((axis,scene,near))
    result_rows = []
    for point,branches in areas.items():
        file_name = api/"places"/f"{point}.gz"
        area = read(file_name)
        result = slopes(terrain,branches,area,point)
        if result is None:
            continue
        save(file_name,area)
        result_rows.append(result)
        print(point,flush=True)
    return result_rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api",type=Path,required=True)
    parser.add_argument("--reference",type=Path,required=True)
    parser.add_argument("--report",type=Path,required=True)
    args = parser.parse_args()
    api = args.api.resolve()
    if api in (Path("public/api").resolve(),Path("dist/api").resolve()):
        parser.error("必须传入未发布的独立工作副本")
    rows = run(api,Terrain(args.reference))
    args.report.write_bytes(orjson.dumps(rows,option=orjson.OPT_INDENT_2)+b"\n")


if __name__=="__main__":
    main()
