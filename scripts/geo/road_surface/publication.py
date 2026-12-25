"""将本机离线计算的断面和路口按行车地块打包。浏览器按原道路索引读取，无须实时布尔运算。"""
import numpy as np
import shapely as sh

from streets import dot,GRID,END_ARC_STEPS,norm
from fittings import DeckSpace
from tunnels import tunnel_entrances
from shoulder import plain_shoulders,junction_shoulders
from wall_limits import bridge_returns, over_traffic
from turning_areas import markings
from lane_markings import strip_runs, outer_distances, surface_ranks
from merge_stripes import merge_stripes
from quays import on_quay

REPLACED, NO_LEFT, NO_RIGHT, NO_LIGHT, ON_BRIDGE, NO_POST = (1, 2, 4, 8, 16, 32)
LEFT_BANK, RIGHT_BANK = 64,128


def mm(points):
    return np.rint(points*1000).astype(np.int64)


def road_marks(net, mesh, ends, runs, margins):
    """车道线只沿同一条路连续绘制。交叉口跨越不同道路时，不内插两个方向的 UV。"""
    seg = mesh.owner
    p = net.start[seg]
    t, center = net.along(seg, mesh.xz)
    normal = net.normal[p]*(1-t[:,None])+net.normal[p+1]*t[:,None]
    trim = net.trim[p]*(1-t[:,None])+net.trim[p+1]*t[:,None]
    across = dot(mesh.xz-center, normal)-(trim[:,0]-trim[:,1])*.5
    length = net.m[p]+(net.m[p+1]-net.m[p])*t
    half = net.half[p]+(net.half[p+1]-net.half[p])*t-trim.sum(axis=1)*.5
    lane_counts = np.array([r["lanes"]*(1 if r["one"] else -1) for r in net.roads])
    lane = lane_counts[net.sid[seg]]
    rank, gravel = surface_ranks(net, mesh)
    end = p+(t>.5)
    outer = np.zeros(len(net.xy),bool)
    outer[ends.outer] = True
    quiet = (((net.flags[end]&1) != 0) & ~runs.straight[end] & ~outer[end]) | (np.abs(across)>half+.15)
    group = runs.group[net.sid[seg]]
    meter = length+runs.shift[net.sid[seg]]
    tri = mesh.tri
    transition = np.ptp(group[tri],axis=1) > 0
    transition |= np.ptp(meter[tri],axis=1) > 16.
    quiet[tri[transition].ravel()] = True
    # 材质编号、车道数量和路口标记合为一个小整数。宽度、横向偏移和纵向里程为厘米。
    code = (rank+1)*64+(lane+10)*2+quiet.astype(int)
    head = net.head[net.sid[seg]]
    tail = net.tail[net.sid[seg]]
    before,after = margins[net.sid[seg]].T
    meters = np.minimum(before+length-net.m[head],after+net.m[tail]-length)
    code = code + 512*np.rint((1-np.clip(meters/83.,0.,1.))*255).astype(int)
    # 斜交及分流口的白线、黄线沿同一条车道收尖，不能沿一个三角形的整条边骤停。
    # 只在相同道路、相同横向位置传播。过街行人和交叉车道不参与此计算。
    edges = np.stack((tri,np.roll(tri,-1,axis=1)),axis=2).reshape(-1,2)
    a,b = edges.T
    along = (group[a]==group[b]) & (abs(across[a]-across[b])<1.6)
    along &= abs(meter[a]-meter[b])<10.
    a,b = a[along],b[along]
    distance = norm(mesh.xz[a]-mesh.xz[b])
    fade = np.where(quiet,0.,9.)
    for _ in range(3):
        source = fade.copy()
        np.minimum.at(fade,a,source[b]+distance)
        np.minimum.at(fade,b,source[a]+distance)
    taper = np.where(quiet | mesh.locked,0.,np.minimum(.78,1.-fade/9.))
    # 弯道回折时，另一股路面的收线会传播到直行接缝。只在已按完整路幅核实的
    # 直行端点附近恢复标线。真正的交叉口仍由 quiet 单独停画。
    continued = runs.straight[end] & ~quiet
    if np.any(continued):
        begin = np.where(runs.straight[head], length-net.m[head], np.inf)
        finish = np.where(runs.straight[tail], net.m[tail]-length, np.inf)
        distance = np.minimum(begin, finish)
        taper[continued] = np.minimum(taper[continued], distance[continued]/8.15)
    code += np.rint(taper*63).astype(int)<<17
    # 洞口不一定能放下两座翼墙，尤其是立交下的合流车道。保留实测入口，
    # 在同一个路面上完成进洞明暗过渡，绝不在上方叠第二层深色面片。
    tunnel = np.zeros(len(net.xy),bool)
    tunnel[[s.node for s in ends.portal]] = True
    approach = np.minimum(np.where(tunnel[head],length,16.),
                          np.where(tunnel[tail],net.m[tail]-length,16.))
    shadow = np.clip(1.-approach/16.,0.,1.)
    shadow[tri[transition].ravel()] = 0.
    code += np.rint(shadow*31).astype(int)<<23
    marks = np.column_stack((np.rint(mesh.xz[:,0]*GRID),mm(mesh.y),np.rint(mesh.xz[:,1]*GRID),
                             np.rint(across*100),np.rint(meter*100),np.rint(half*100),code)).astype(np.int64)
    return marks, gravel


def group_rows(ids):
    order = np.argsort(ids,kind="stable")
    for group in np.split(order,np.flatnonzero(np.diff(ids[order]))+1):
        if len(group):
            yield int(ids[group[0]]),group


def pack_paving(net, ends, mesh, marks, raised, paving, tree, runs):
    """路口分块只改变三角形的归属，共用边始终来自同一组毫米坐标。"""
    tile = net.tile[mesh.owner]
    faces = mesh.tri
    sides = mesh.sides
    upper = raised[mesh.owner]
    y = mesh.y
    depth = np.clip(y-mesh.ground+.48,.52,80.)
    depth[~np.isfinite(depth)] = 2.
    depth[upper] = .9
    # 斜交时只有外挑路缘盖住下层车道，原道路轴线并不相交。两端都要接到梁底。
    spans = over_traffic(paving,tree,mesh.xz[sides],y[sides],y[sides]-depth[sides],.19)
    upper[sides[spans].ravel()] = True
    depth[upper] = .9
    # exterior 的边沿朝向对应三角形的外侧。写回时只保留外边界，不画内部收口墙。
    a,b,c = faces.T
    start = np.r_[a,b,c].astype(np.int64)
    end = np.r_[b,c,a].astype(np.int64)
    keys = np.sort(start*len(y)+end)
    direction = np.isin(sides[:,0].astype(np.int64)*len(y)+sides[:,1],keys,kind="sort")
    sides = np.where(direction[:,None], sides, sides[:,::-1])
    limited,right = junction_shoulders(net,mesh,sides,paving,tree)
    if net.quays:
        apron = on_quay(net, mesh.owner)
        depth[apron] = .25
        limited |= apron[sides].any(axis=1)
    rail = (upper[sides[:,0]] | upper[sides[:,1]]).astype(int)
    # 桥牌结束时接线常仍在高路堤上。栏杆跟着实际落差走到坡脚，
    # 不把这段路堤误当作另一座桥，也不在两条来路之间竖横栏。
    fall = np.max(depth[sides],axis=1)>2.02
    along = net.dir[mesh.owner[sides[:,0]]]
    tangent = mesh.xz[sides[:,1]]-mesh.xz[sides[:,0]]
    lateral = abs(dot(along,tangent))>.24*np.linalg.norm(tangent,axis=1)
    # 高路堤尽端的圆弧在顶点处必然垂直于行车方向。只对真实尽端闭合防护，
    # 不能把圆弧判成普通路口的横向开口，也不能横跨相邻支路。
    terminal = np.zeros(len(net.xy),bool)
    terminal[ends.turn] = True
    owners = net.start[mesh.owner[sides[:,0]]]
    middle = mesh.xz[sides].mean(axis=1)
    for node, sign in ((owners,-1), (owners+1,1)):
        candidates = np.flatnonzero(terminal[node] & ~lateral)
        delta = middle[candidates]-net.xy[node[candidates]]
        forward = sign*dot(delta,along[candidates])
        radius = np.minimum(net.half[node[candidates]],3.8)
        cap = (forward>.86*radius) & (norm(delta)<1.02*net.half[node[candidates]])
        lateral[candidates[cap]] = True
    protect = (fall&lateral) | (rail==1)
    # 从高路堤向两端顺坡延伸至多三段。在同一高度附近小幅起伏时，避免反复出现一截护栏。
    near = lateral & (np.max(depth[sides],axis=1)>1.33) & ~limited
    for _ in range(3):
        past = np.zeros(len(y),bool)
        past[sides[protect & ~limited].ravel()] = True
        protect |= near & np.any(past[sides],axis=1)
    rail[protect & (rail==0)] |= 4
    rail[limited] |= 2
    # 端帽按整条边界判断。地块接缝和不足六厘米的圆整边都不是真实的栏杆尽头。
    present = protect & ~limited
    links = np.bincount(sides[present].ravel(),minlength=len(y))
    tiny = np.linalg.norm(tangent,axis=1)<.06
    links[sides[tiny].ravel()] = 2
    rail[present & (links[sides[:,0]]==1)] |= 8
    rail[present & (links[sides[:,1]]==1)] |= 16
    borders = np.column_stack((sides,np.rint(depth[sides]*100),rail)).astype(np.int64)
    by_tile = dict(group_rows(tile[sides[:,0]]))
    by_face = dict(group_rows(tile[faces[:,0]]))
    across = np.zeros(len(y),bool)
    across[sides[tile[sides[:,0]]!=tile[sides[:,1]],1]] = True
    mapping = np.empty(len(y), dtype=int)
    paint = merge_stripes(net,mesh,markings(net,ends,mesh),runs)
    blocks = {}
    for key in sorted(set(by_tile) | set(by_face)):
        edge = borders[by_tile.get(key,[])].copy()
        idx = by_face.get(key,[])
        surface = faces[idx]
        refs = np.unique(np.r_[surface.ravel(), edge[:,:2].ravel()])
        mapping[refs] = np.arange(len(refs))
        edge[:,:2] = mapping[edge[:,:2]]
        indices = mapping[surface]
        soffit = np.flatnonzero(np.any(upper[surface],axis=1))
        # 只在跨瓦片的路缘端点下发法线，普通转角由当前地块的相邻边计算。
        use = np.unique(sides[by_tile.get(key,[]),:2])
        boundary = use[across[use] | mesh.locked[use]]
        normals = np.column_stack((mapping[boundary],mm(right[boundary]))).ravel()
        blocks[net.names[key]] = {"points":marks[refs].ravel(), "faces":indices.ravel(),
                                  "sides":edge.ravel(), "soffit":soffit,"normals":normals}
        if paint is not None:
            ids = np.flatnonzero(paint[refs,3])
            if len(ids):
                blocks[net.names[key]]["paint"] = np.column_stack((ids,paint[refs[ids]])).ravel()
    return blocks,int(limited.sum()),int(spans.sum())


def road_masks(net, mesh, crossovers):
    masks = np.zeros(len(net.xy),dtype=np.uint8)
    raised = net.high.copy()
    # 保证下层车道上方只出现一块桥板。紧贴桥下公路的两侧不画落地挡墙。
    height = crossovers.gap()
    high = np.where(height>0,crossovers.first,crossovers.second)
    low = np.where(height>0,crossovers.second,crossovers.first)
    above = np.abs(height)>4.12
    raised[high[above]] = True
    masks[net.start[low[above]]] |= NO_LIGHT
    masks[net.start[mesh.changed]] |= REPLACED
    masks[net.start[raised]] |= ON_BRIDGE
    # 禁止在平交路口、急弯重排面和进出口处再叠加路灯、路牌。
    masks[net.start[mesh.changed]] |= NO_LIGHT
    return masks,raised


def shoulders(net, mesh, raised, masks, paving, tree):
    """按路缘与地面的真实距离封住高边；在下穿车道、轨道及高架间不落竖墙。"""
    pts = net.start
    straight = np.flatnonzero(~(mesh.changed|mesh.omitted|raised))
    if net.quays:
        straight = straight[~on_quay(net,straight)]
    idx = np.unique(np.r_[pts[straight],pts[straight]+1])
    ground = net.ground.heights(net.rim[idx].reshape(-1,2)).reshape(-1,2)
    depth = np.zeros((len(net.xy),2))
    depth[idx] = net.y[idx,None]-ground
    deep = np.maximum(depth[pts],depth[pts+1])+.57
    deep = deep[straight]
    deep[~np.isfinite(deep)] = 1.92
    # 桥边跨越下层街道的短接段沿用相邻跨支座，不在原有墩柱之间再落一根柱。
    returns = bridge_returns(net,paving,tree,straight,deep)
    masks[pts[returns]] |= ON_BRIDGE | NO_POST
    deep[np.isin(straight,returns)] = .9
    masks[pts[straight[deep[:,0]>2.11]]] |= LEFT_BANK
    masks[pts[straight[deep[:,1]>2.11]]] |= RIGHT_BANK
    choose = np.max(deep,axis=1) > 1.92
    values = np.maximum(1.92,deep[choose])
    groups = pts[straight[choose]]
    rendered = np.column_stack((net.owner[groups], net.local[groups]+1, np.ceil(values*100))).astype(int)
    return rendered.ravel(), len(returns)


def plan(net, ends, mesh, crossovers, paving, land):
    masks,raised = road_masks(net,mesh,crossovers)
    obstacles = DeckSpace(net,paving)
    posts,stats = obstacles.adjusted_posts(raised,mesh.omitted)
    piers,girders = obstacles.box_girders()
    stats.update(girders)
    stats.update(obstacles.occupied_sides(net,mesh,masks,NO_LEFT,NO_RIGHT,NO_LIGHT))
    runs = strip_runs(net,mesh)
    margins = outer_distances(net,ends,runs)
    marks,stats["gravelCorners"] = road_marks(net,mesh,ends,runs,margins)
    tree = plain_shoulders(net,mesh,paving,masks,NO_LEFT,NO_RIGHT)
    blocks,restricted,stats["junctionReturns"] = pack_paving(net,ends,mesh,marks,raised,paving,tree,runs)
    stats["kerbs"] = int(np.count_nonzero(masks&(NO_LEFT|NO_RIGHT)))
    stats["inside"] = restricted
    mouths,vaults,hidden = tunnel_entrances(net,ends,masks,paving,obstacles,NO_LIGHT|NO_LEFT|NO_RIGHT|NO_POST)
    banks,stats["bridgeReturns"] = shoulders(net,mesh,raised,masks,paving,tree)
    outer = [[int(net.owner[v]), -1 if net.local[v]==0 else 1] for v in ends.outer]
    # 未接通的桥头按原有护栏收口。保留桥梁模型，但不能从悬空的一端发车。
    closed = sorted({int(net.owner[node]) for node in ends.turn if net.bridge[node]})
    restrictions = {"endArcSteps": END_ARC_STEPS}
    if net.quays:
        restrictions["quays"] = net.quays
    if closed:
        restrictions["closedSpurs"] = closed
    if runs.rows:
        restrictions["stripes"] = runs.rows
    carry = np.flatnonzero(np.any((margins>.001)&(margins<83.),axis=1))
    if len(carry):
        restrictions["fadeRoutes"] = np.column_stack((carry,np.rint(margins[carry]*100))).astype(int)
    if ends.areas:
        restrictions["endAreas"] = list(ends.areas.values())
    if net.court_entries:
        for node in net.court_entries:
            if node not in ends.turn or mesh.changed[ends.edges[node]] or abs(net.y[node]-net.input[node])>.0005:
                raise ValueError(f"{net.line} 庭院入口被其他路面改写")
        restrictions["courtTies"] = list(net.court_entries.values())
    if obstacles.bents:
        restrictions["bents"] = obstacles.bents
    base = mm(net.input)
    changes = mm(net.y)-base
    clipped = np.flatnonzero(np.any(net.trim>.0001,axis=1))
    trim = np.column_stack((net.owner[clipped],net.local[clipped],mm(net.trim[clipped]))).ravel()
    return {"version":2,"roads":len(net.roads),"delta":changes,"flags":masks,"omit":sorted(ends.hidden),
            "outer":outer,"portals":mouths,"banks":banks,"tiles":blocks,"cuts":land,"trim":trim,
            **restrictions,
            "posts":posts,"frames":obstacles.frames,"piers":piers,
            "truncated":list(net.truncated.items()),"vaults":vaults,
            "entrances":[[int(net.owner[m.node]),int(m.side)] for m in ends.portal]}, hidden,stats
