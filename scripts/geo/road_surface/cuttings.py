"""只重做与下坡引道相交的地形面。切割线之外保持原坡面，切割线以内路床低于沥青 13 厘米。"""
import numpy as np
from numba import njit
import shapely as sh

from surfaces import compare, heights_at, oriented, overlap_one
from shoulder import conflicts
from wall_limits import limit_cut_walls


@njit(cache=True)
def beds(road, land, first, second):
    # 交叠多边形至多六边形，再按标高切一刀后至多七边形。
    points = np.empty((len(first), 8, 4))
    sizes = np.zeros(len(first), np.int32)
    polygon = np.empty((12,4))
    scratch = np.empty_like(polygon)
    for k in range(len(first)):
        n = overlap_one(road[first[k]], land[second[k]], polygon, scratch)
        prev = n-1
        left = polygon[prev,2]-polygon[prev,3]-.13
        count = 0
        for i in range(n):
            right = polygon[i,2]-polygon[i,3]-.13
            if (left<0) != (right<0):
                t = left/(left-right)
                for j in range(4):
                    points[k,count,j] = polygon[prev,j]+(polygon[i,j]-polygon[prev,j])*t
                count += 1
            if right < 0:
                for j in range(4):
                    points[k,count,j] = polygon[i,j]
                count += 1
            left = right
            prev = i
        sizes[k] = count
        for i in range(count,8):
            for j in range(4):
                points[k,i,j] = points[k,0,j]
    return points,sizes


def read_land(filename, net):
    with filename.open("rb") as stream:
        for name in net.names:
            n, m = map(int, np.fromfile(stream, "<u4", 2))
            xyz = np.fromfile(stream, "<f8", 3*n).reshape(n,3)
            tri = np.fromfile(stream, "<u4", 3*m).reshape(m,3)
            yield name, xyz, tri
        if stream.read(1):
            raise ValueError("地形面索引与当前游戏地图的地块数不一致")


def queries(paving, tree, vertices, faces, envelope):
    lo = vertices.min(axis=0)
    hi = vertices.max(axis=0)
    local = tree.query(sh.box(lo[0],lo[2],hi[0],hi[2]))
    if not len(local):
        return
    # 按地块分批建立查询，控制最大内存。实际剖分与浏览器使用同样的顶点和面编号。
    land = vertices[faces]
    oriented(land)
    low = land.min(axis=1)
    high = land.max(axis=1)
    index = sh.STRtree(sh.box(low[:,0],low[:,2],high[:,0],high[:,2]))
    a, j = index.query(tree.geometries[local])
    i = local[a]
    possible = high[j,1]+envelope > paving.lo[i,1]
    i, j = i[possible], j[possible]
    area, minimum, maximum = compare(paving.faces,land,i,j)
    return land,i,j,area,minimum,maximum


def retaining(points,sizes,outline,edges):
    # 只有路缘外侧才能成为挡墙。地形内的对角线、地块接缝和车道中间一律不立墙。
    idx, j = np.nonzero(np.arange(points.shape[1])[None,:] < sizes[:,None])
    v = (j+1) % sizes[idx]
    a, b = points[idx,j],points[idx,v]
    valid = (np.maximum(a[:,3]-a[:,2], b[:,3]-b[:,2]) > -.1)
    valid &= np.hypot(a[:,0]-b[:,0],a[:,1]-b[:,1]) > .002
    a, b = a[valid], b[valid]
    probe = sh.points((a[:,:2]+b[:,:2])*.5)
    src, edge = outline.query(probe, predicate="dwithin", distance=.00008)
    line = outline.geometries[edge]
    use = (sh.distance(line, sh.points(a[src,:2])) < .00013)
    use &= (sh.distance(line, sh.points(b[src,:2])) < .00013)
    # 斜跨路的桥边线可以恰好落在下层路面中间。用同一条路缘的三维断面核对
    # 两个墙脚，不能沿上层轮廓在下穿车道的沥青上生出一堵墙。
    start, stop = edges[edge].transpose(1,0,2)
    vector = (stop-start)[:,[0,2]]
    length2 = np.maximum(1.e-10,np.sum(vector*vector,axis=1))
    for foot in (a[src],b[src]):
        along = np.sum((foot[:,:2]-start[:,[0,2]])*vector,axis=1)/length2
        level = start[:,1]+np.clip(along,0.,1.)*(stop[:,1]-start[:,1])
        use &= abs(level-foot[:,2]) < .006
    ids = np.unique(src[use])
    return np.column_stack((a[ids],b[ids]))


def carve(land, paving, i, j, outline):
    points, sizes = beds(paving.faces, land, i, j)
    # 原三角形编号用于在渲染前一次性替换。重叠区不能使用凸包，以免盖回中央分隔带。
    slots, remap = np.unique(j, return_inverse=True)
    inputs = sh.polygons(land[slots][:,:,[0,2]])
    regions = sh.polygons(points[:,:,:2])
    polys = sh.set_precision(regions, .000001)
    sort = np.argsort(remap, kind="stable")
    start = np.r_[0,np.flatnonzero(np.diff(remap[sort]))+1]
    count = np.diff(np.r_[start,len(sort)])
    mask = polys[sort[start]].copy()
    for k in np.flatnonzero(count>1):
        ids = sort[start[k]:start[k]+count[k]]
        mask[k] = sh.union_all(polys[ids],grid_size=.000001)
    # 不能把竖向断面放到三角形边上。长线路上的 WebGL 浮点坐标会有几毫米舍入，
    # 在实际路缘下向外保留 3 厘米平肩，防止远处窄条地面反穿进沥青。
    expanded = sh.buffer(mask, .032, join_style="mitre", mitre_limit=1.25)
    remains = sh.difference(inputs, expanded, grid_size=.000001)
    groups = sh.constrained_delaunay_triangles(remains)
    parts, rows = sh.get_parts(groups,return_index=True)
    xy = sh.get_coordinates(parts).reshape(-1,4,2)[:,:3].reshape(-1,2)
    y = heights_at(land[slots[rows]].repeat(3,axis=0),xy)
    outside = np.column_stack((xy[:,0],y,xy[:,1])).reshape(-1,3,3)
    border = sh.difference(expanded,mask,grid_size=.000001)
    apron = sh.intersection(inputs,border,grid_size=.000001)
    fringe = sh.get_parts(sh.constrained_delaunay_triangles(apron))
    xy = sh.get_coordinates(fringe).reshape(-1,4,2)[:,:3].reshape(-1,2)
    # 同一地形三角形内可能有重叠的上层桥板与下层公路。不能把不同层的
    # 最近点随机配在同一片路肩的两头，否则会拉出一条直立的细三角。
    candidates = sh.STRtree(regions)
    sample = sh.points(xy)
    nearest = candidates.nearest(sample)
    owner = i[nearest]
    y = np.clip(heights_at(paving.faces[owner],xy),paving.lo[owner,1]-.016,paving.hi[owner,1]+.016)
    which,matching = candidates.query(sample,predicate="dwithin",distance=.043)
    owner = i[matching]
    level = np.clip(heights_at(paving.faces[owner],xy[which]),paving.lo[owner,1]-.016,paving.hi[owner,1]+.016)
    # 细长的相邻三角形只能在其有效坡面内插，不能把偶然的尖角外推到路床以下。
    lower = level<y[which]-1.
    np.minimum.at(y,which[lower],level[lower])
    y -= .13
    lips = np.column_stack((xy[:,0],y,xy[:,1])).reshape(-1,3,3)
    # 新路床与邻坡相切时保留同一个接触点。路面和地面之间始终有独立的实体基础。
    faces = []
    for k in range(2,points.shape[1]):
        p = points[sizes > k][:,[0,k-1,k]][:,:,[0,2,1]]
        p[:,:,1] -= .13
        faces.append(p)
    inside = np.concatenate(faces)
    area = oriented(inside)
    inside = inside[area>1.e-8]
    merged = np.concatenate((outside,inside,lips))
    # 索引按去重后的三维点保存，不把所有原始地块装入修正层。
    verts = np.rint(merged.reshape(-1,3)*1000).astype(np.int32)
    unique, index = np.unique(verts,axis=0,return_inverse=True)
    # 约束剖分与裁剪得到的三角形绕序可能不同。必须翻转实际写回的索引，
    # 并用显卡会收到的单精度水平坐标判断方向，避免背面光照留下三角色块。
    new = (unique[index].reshape(-1,3,3)*.001).astype(np.float32).astype(float)
    a,b,c = new.transpose(1,0,2)
    upward = (b[:,2]-a[:,2])*(c[:,0]-a[:,0])-(b[:,0]-a[:,0])*(c[:,2]-a[:,2])
    tri = index.reshape(-1,3).copy()
    tri[upward<0] = tri[upward<0,::-1]
    tri = tri[np.abs(upward)>.0000001]
    walls = retaining(points,sizes,outline,paving.edges)
    data = {"skip":slots, "corners":unique.ravel(), "faces":tri.ravel(),
            "walls":np.rint(walls*1000).astype(int).ravel()}
    return data, float(sh.area(mask).sum())


def roadbed(net, paving, folder):
    tree = paving.extent()
    outline = sh.STRtree(sh.linestrings(paving.edges[:,:,[0,2]]))
    layer = {}
    totals = dict(tiles=0, before=0, cut=0, changed=0, walls=0, capped=0, floor=0., lower=100., missed=0)
    for name, vertices, faces in read_land(folder / (net.line+".land"),net):
        # 线路局部坐标可能有数万米。原格和切坡格均按实际 Float32 坐标相交，
        # 否则斜交时两层地面间仅毫米宽的陡边可能在最后一次取整后露出路面。
        query = queries(paving, tree, vertices.astype(np.float32).astype(float), faces, .132)
        if query is None:
            continue
        land,i,j,area,gap,_ = query
        totals["before"] += int((area>.000001).sum())
        use = gap < .128
        if not use.any():
            continue
        new, square = carve(land,paving,i[use],j[use],outline)
        totals["cut"] += int(use.sum())
        totals["tiles"] += 1
        totals["changed"] += len(new["skip"])
        totals["floor"] += square
        layer[name] = new
        # 按再次解码后的三角面独立核查。不接受改变顶点顺序导致的斜三角压到路面上。
        for fit in range(4):
            if not len(new["faces"]):
                break
            vertices = (new["corners"].reshape(-1,3)*.001).astype(np.float32).astype(float)
            trial = queries(paving, tree, vertices, new["faces"].reshape(-1,3), .13)
            trial_land, first, second, touch, clearance, _ = trial
            important = touch > .000005
            failed = important & (clearance < .052)
            if failed.any() and fit == 2:
                # 在几厘米的平肩内，重复剖分仍会把顶点舍入到同一浮点位置。
                # 只使同时贴着下层铺装的路肩顶点回落到本层路床标高，再重新复核。
                selected = new["faces"].reshape(-1,3)[second[failed]].ravel()
                roads = paving.faces[first[failed]].repeat(3,axis=0)
                xy = vertices[selected][:,[0,2]]
                distance = sh.distance(sh.polygons(roads[:,:,[0,2]]),sh.points(xy))
                close = distance<.006
                below = np.floor(1000.*(heights_at(roads[close],xy[close])-.13)).astype(np.int32)
                np.minimum.at(new["corners"].reshape(-1,3)[:,1],selected[close],below)
                continue
            if failed.any() and fit < 2:
                # 双层下穿会在同一片陡坡上先后切两次。对下层道路继续按已合并的上层地面放样。
                patch, _ = carve(trial_land,paving,first[failed],second[failed],outline)
                keep = np.delete(new["faces"].reshape(-1,3),patch["skip"],axis=0)
                new["faces"] = np.r_[keep.ravel(),patch["faces"]+len(new["corners"])//3]
                new["corners"] = np.r_[new["corners"],patch["corners"]]
                new["walls"] = np.r_[new["walls"],patch["walls"]]
                continue
            totals["lower"] = min(totals["lower"],float(clearance[important].min(initial=100.)))
            totals["missed"] += int((important & (clearance < .035)).sum())
            break
        # 坡脚伸到另一幅公路边缘时，保留竖直挡墙，把会越过车道的压顶收回墙面。
        rows = new["walls"].reshape(-1,2,4)*.001
        if len(rows):
            capped = limit_cut_walls(rows,paving,tree)
            if capped:
                new["walls"] = np.rint(rows*1000).astype(int).ravel()
                totals["capped"] += capped
            top = rows[:,:,[0,3,1]].copy()
            top[:,:,1] += .024
            normal = (top[:,1]-top[:,0])[:,[2,0]]*[1.,-1.]
            normal *= (.07/np.maximum(np.linalg.norm(normal,axis=1),.001))[:,None]
            cap = top.copy()
            cap[:,:,[0,2]] += normal[:,None,:]
            trim = conflicts(paving,tree,top[:,0],top[:,1],cap[:,0],cap[:,1])
            if trim.any():
                new["flush"] = np.flatnonzero(trim)
        totals["walls"] += len(rows)
    totals["floor"] = round(totals["floor"],2)
    totals["lower"] = round(totals["lower"],4)
    return layer, totals
