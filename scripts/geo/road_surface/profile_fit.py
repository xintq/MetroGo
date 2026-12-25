"""有轨电车路口、地形与跨线设施先定界，再同时解算地面、立交和接线的纵断面。"""
import numpy as np
from scipy.spatial import cKDTree
import shapely as sh

from limits import Limits
from streets import StreetMap, norm, zone
from survey import Terrain
from topology import Terminals, Intersections, tunnel_crossing, XINGSHENG_TUNNEL
from avenues import Avenue
from approach_levels import CONTROLS, tie_approaches
from fringe_relief import terrain_controls


def boundaries(net: StreetMap, allowance):
    lower = net.base-np.minimum(2.2, np.maximum(net.slack-.083, 0))-allowance
    raise_limit = getattr(net,"span_lift",np.zeros(len(net.xy)))
    upper = net.base+np.maximum(raise_limit,np.where(allowance>9.,23.,13.5))
    locked = net.deck_levels.copy()
    # 公铁合建桥、已实测洞口和专设上跨结构的支座、斜撑依赖原标高。
    custom = set()
    for i, r in enumerate(net.roads):
        if r.get("waterBridge"):
            span = r["waterBridge"]
            which = slice(net.head[i],net.tail[i]+1)
            span_m = net.m[which]
            locked[which] = (span_m>=span["from"]-4) & (span_m<=span["to"]+4)
        if r.get("underpass") or r.get("through"):
            custom.add(i)
            custom.update(r.get("through", []))
    for key in net.spans:
        span = net.girders[str(key)]
        active = (net.owner == key) & (net.m >= span["from"]-7.) & (net.m <= span["to"]+7.)
        locked[active] = True
    for key in custom:
        # 连续车流可跨越数公里。只固定带专用结构的隧道本身和相邻的渐变断面。
        subset = slice(net.head[key],net.tail[key]+1)
        if net.roads[key].get("underpass"):
            locked[subset] = True
        else:
            locked[subset] |= net.fixed[subset]
    # 公路在轨下时只可用剩余净高。轨道上方的公路不能下压到接触网内。
    near = np.flatnonzero(net.exposed < net.half+16)
    rail = net.rails
    neighbors = net.rail_tree.query_ball_point(net.xy[near], net.half[near]+12.)
    p = np.repeat(near, [len(row) for row in neighbors])
    v = np.concatenate(neighbors).astype(int)
    use = norm(net.xy[p]-rail[v][:, [0, 2]]) < net.half[p]+rail[v, 3]+5.5
    p, v = p[use], v[use]
    level = rail[v, 1]
    below = net.base[p] < level
    np.minimum.at(upper, p[below], level[below]-7.36)
    np.maximum.at(lower, p[~below], level[~below]+9.4)
    # 同层公铁两用桥的公路依赖同一座钢梁，与两侧引道不同步升降。
    if net.line in ("cq2","cq18","cqloop","cq5","cq6","cq3","cq4","cq10"):
        protected = {"鱼洞长江大桥","李家沱长江大桥复线桥","白居寺长江大桥","朝天门大桥下层",
                     "朝天门大桥","红岩村大桥","东水门大桥","千厮门大桥","菜园坝长江大桥",
                     "御临河大桥","曾家岩大桥"}
        for i,r in enumerate(net.roads):
            if r["name"] in protected and r["bridge"]:
                which = slice(net.head[i],net.tail[i]+1)
                shared_span = net.exposed[which] < 21.
                if net.line=="cq3" and r["name"]=="菜园坝长江大桥":
                    # 公铁合建主桥在 24485 米结束。北岸下桥后还有南区路跨线引桥，
                    # 后者必须能独立抬升，否则两幅公路都被锁在单轨上方同一标高。
                    shared_span &= net.rails[net.nearest[which],4] < 24512.
                locked[which] |= shared_span
    if len(net.avenue):
        tree = cKDTree(net.avenue[:, [0, 2]])
        gap, idx = tree.query(net.xy)
        height = net.avenue[idx,1]
        nearby = gap < net.half+net.avenue[idx, 3]+3.8
        # 电车街已有单独的铺装。重合的旧路降低到步道下，禁止露出旧车道的一截。
        same = nearby & (np.abs(net.base-height) < 3.65)
        upper[same] = np.minimum(upper[same], height[same]-.11)
        lower[same] = np.maximum(lower[same], height[same]-1.85)
        locked |= nearby & ~same
        locked |= (net.exposed < net.half+7.5) & (gap > net.avenue[idx, 3]+1.5)
    # 共用轨道梁、独立挡墙和住宅顶板均有固定梁底。道路可在保护范围外接坡。
    for tile in net.tiles.values():
        for wall in tile.get("slopeWalls", ()):
            rows = np.array(wall["rows"])*.01
            protected = sh.linestrings([rows[:, [1, 3]]])
            affected = net.index.query(protected, predicate="dwithin", distance=12.)[1]
            locked[net.start[affected]] = locked[net.start[affected]+1] = True
        for court in tile.get("courts", ()):
            poly = sh.Polygon(np.asarray(court["outline"]).reshape(-1, 2))
            affected = net.index.query(poly, predicate="dwithin", distance=8.)
            locked[net.start[affected]] = locked[net.start[affected]+1] = True
        for bridge in tile.get("railBridges", []):
            route = np.array(bridge["points"])[:,:3]*.01
            line = sh.LineString(route[:, [0, 2]])
            affected = net.index.query(line, predicate="dwithin", distance=bridge["gap"]+17.)
            if not len(affected):
                continue
            nodes = np.r_[net.start[affected],net.start[affected]+1]
            nearest = cKDTree(route[:,[0,2]]).query(net.xy[nodes])[1]
            heights = route[nearest,1]
            under = net.base[nodes] < heights
            np.minimum.at(upper,nodes[under],heights[under]-7.5)
            np.maximum.at(lower,nodes[~under],heights[~under]+8.7)
        if "crossingStation" in tile:
            # 牛角沱沿侧向的支座比站长窄得多。以实际方向保护站房和柱脚，
            # 让后方的四新路在匝道下方保留足够净空。
            x, z, yaw = tile["crossingStation"]["axis"][:3]
            lateral = (net.xy-[x,z]) @ np.array([np.cos(yaw),-np.sin(yaw)])
            along = (net.xy-[x,z]) @ np.array([-np.sin(yaw),-np.cos(yaw)])
            locked |= (abs(lateral)<net.half+24.) & (along>-30.) & (along<165.)
    lower = np.minimum(lower, net.base)
    upper = np.maximum(upper, net.base)
    if net.line in ("cq6", "cq6b"):
        # 刘家坪南侧有顶连廊（1021592532）的板底为 237.22 米。附近匝道并线时
        # 不能把茶园路整体抬到连廊内。两种地图原点不同，在实测同一截面保留净高。
        street, bridge, gates = ((3010, 2870, (141.37, 68.04)) if net.line == "cq6"
                                 else (334, 466, (138.94, 65.61)))
        assert net.roads[street]["name"] == "茶园路"
        rows = net.head[street] + np.arange(11, 16)
        upper[rows] = np.minimum(upper[rows], 237.22 - 4.78)
        # 北侧上下桥开口的位置取自行人楼梯平台，不让调坡改变踏步高差。
        assert net.roads[bridge]["bridge"] and net.roads[bridge]["rank"] == 0
        for at in gates:
            axis = net.m[net.head[bridge]:net.tail[bridge]+1]
            i = int(np.searchsorted(axis, at))
            locked[net.head[bridge]+i-1:net.head[bridge]+i+1] = True
    if len(net.avenue):
        net.boulevard = Avenue(net)
        net.boulevard.bounds(net,lower,upper,locked)
    lower[locked] = upper[locked] = net.base[locked]
    return lower, upper


def excavation(net, ends, crossings):
    """只在下穿公路、隧道前端及过陡的坡脚允许局部挖方。禁止把整条道路抬到楼顶。"""
    depth = np.zeros(len(net.xy))
    prefer = np.zeros_like(depth)
    gap = crossings.original*crossings.direction
    use = crossings.separated & (gap < 6.05)
    low = np.where(crossings.direction[use] > 0, crossings.second[use], crossings.first[use])
    need = np.clip(5.96-gap[use], 0., 6.7)
    for p in (net.start[low], net.start[low]+1):
        np.maximum.at(depth, p, np.minimum(8.7, need+1.65))
        np.maximum.at(prefer, p, np.minimum(2.15, .34*need))
    # 只有明确标注了两层的桥孔才能增加高差预算。旧航片在山谷里常把上层贴到
    # 谷底、把下层投在桥面，允许两边共同恢复高度，随后仍受铁路及坡度约束。
    lift = np.zeros(len(net.xy))
    extra = np.zeros_like(lift)
    if net.line=="cq3b":
        # 渝都大道上方还有独立跨线桥，再上层是单轨。下方环岛与相连地面道路
        # 一同留足下挖范围，不能把三层车流挤进两个桥孔。
        assert net.roads[134]["name"]=="渝都大道"
        extra[net.head[138]:net.tail[138]+1] = 10.1
    changed = crossings.measured & (gap<1.)
    for edge,delta in ((crossings.first,1),(crossings.second,-1)):
        upper = changed & (crossings.direction==delta)
        lower = changed & (crossings.direction==-delta)
        for side in (0,1):
            np.maximum.at(lift,net.start[edge[upper]]+side,10.+.73*(5.8-gap[upper]))
            np.maximum.at(extra,net.start[edge[lower]]+side,8.+.72*(5.8-gap[lower]))
    # 地图编号确认相通的两条街，旧高程差可能超过原本预留的接坡范围。
    # 让低处有上调空间、高处有开挖空间。固定桥梁和轨道净空另在 boundaries 中约束。
    shared = crossings.source_join & (abs(crossings.original)>4.)
    for edge,direction in ((crossings.first,1),(crossings.second,-1)):
        upper = shared & (crossings.original*direction>0)
        lower = shared & (crossings.original*direction<0)
        for side in (0,1):
            np.maximum.at(lift,net.start[edge[lower]]+side,3.+abs(crossings.original[lower]))
            np.maximum.at(extra,net.start[edge[upper]]+side,2.1+.63*abs(crossings.original[upper]))
    # 真实隧道前的下坡需要沿来路延伸。路口过近时让洞口后移，不能带着横街一起下沉。
    if ends.portal:
        origins = [mouth.node for mouth in ends.portal]
        ground = net.ground.heights(net.xy[origins])
        for mouth, grade in zip(ends.portal, ground):
            if mouth.covered or not np.isfinite(grade):
                continue
            start = mouth.node
            road = net.owner[start]
            remaining = net.m[net.tail[road]]
            index = np.arange(net.head[road],net.tail[road]+1)
            distance = np.abs(net.m[index]-net.m[start])
            junction = (distance>10.) & ((net.flags[index] & 2) > 0)
            room = np.min(distance[junction],initial=remaining)
            amount = min(7.7, max(0.,net.base[start]-grade+5.25), room*.079)
            if tunnel_crossing(net, mouth) or mouth.way == XINGSHENG_TUNNEL:
                # 为过街顶板、车道和路面留出下挖范围。实际深度仍由轨道净空及纵坡求解。
                amount = max(amount, 6.65)
            prefer[start] = max(prefer[start], amount)
            depth[start] = max(depth[start], amount+.27)
    # 只从已知交点向两端传递。滨江路匝道在旧图中有高出地面数十米的孤立端头。
    # 允许落到已有地面，不把原有悬空高度当成最低约束。
    for joint in ends.joins:
        diff = abs(joint.rise)
        if diff < 1.15:
            continue
        first = net.start[joint.target]
        for node in (joint.node, first, first+1):
            room = max(net.slack[node]-.1, 0)
            drop = min(diff+2., max(2.2,room)+min(13.5, .99*diff))
            depth[node] = max(depth[node],drop)
            if net.y[node] > min(net.y[joint.node],net.y[first])+.5:
                prefer[node] = max(prefer[node],min(drop,.65*diff))
    rise = np.abs(net.base[net.start+1]-net.base[net.start])
    steep = net.start[rise > .145*net.len]
    for i in [steep, steep+1]:
        np.maximum.at(depth, i, 3.8)
    own,other,run = ties(net,ends)
    plane = crossings.intersection & ~crossings.separated
    a,b = paired_sections(net,crossings,plane)
    own = np.r_[own, a]
    other = np.r_[other, b]
    run = np.r_[run, norm(net.xy[a]-net.xy[b])]
    # 同层支路也要有下挖余量。只放开允许的范围，实际接头仍由约束求解确定。
    for iteration in range(5):
        for i, j in zip(net.head, net.tail):
            ids = slice(i,j+1)
            if max(np.max(depth[ids]),np.max(lift[ids]),np.max(extra[ids])) < .02:
                continue
            meters = net.m[ids]
            for values, grade in [(depth, .061), (prefer, .078),(lift,.074),(extra,.074)]:
                if iteration and values is prefer:
                    continue
                budget = meters*grade
                span = values[ids]
                span[:] = np.maximum.accumulate(span+budget)-budget
                span[:] = np.maximum.accumulate((span-budget)[::-1])[::-1]+budget
        difference = 0.
        for values in (depth,lift,extra):
            before = values.copy()
            np.maximum.at(values, own, before[other]-.063*run)
            np.maximum.at(values, other, before[own]-.063*run)
            difference = max(difference,np.max(values-before,initial=0.))
        if difference < .01:
            break
    excess = np.where(depth > 9., 13.5, 8.7)
    net.span_lift = lift
    return np.maximum(extra,np.minimum(depth,np.maximum(0.,net.slack-2.2)+excess)), prefer


def ties(net, ends: Terminals):
    first = np.array([s.node for s in ends.joins], dtype=int)
    target = np.array([net.start[s.target] for s in ends.joins], dtype=int)
    nearest = np.array([int(s.along > .5) for s in ends.joins], dtype=int)
    own = np.r_[first, first, ends.loop[::2]].astype(int)
    other = np.r_[target+nearest, target+1-nearest, ends.loop[1::2]].astype(int)
    gap = norm(net.xy[own]-net.xy[other])
    return own, other, gap


def paired_sections(net, cross: Intersections, which):
    a = net.start[cross.first[which]]
    b = net.start[cross.second[which]]
    # 在路缘与路缘处也要有净空。用两段的四组端点覆盖其任意内插高程。
    return np.concatenate([a,a,a+1,a+1]), np.concatenate([b,b+1,b,b+1])


def target(net: StreetMap, dem):
    desired = net.base.copy()
    left = np.maximum(net.head[net.owner], np.arange(len(desired))-5)
    right = np.minimum(net.tail[net.owner], np.arange(len(desired))+5)
    length = net.m[right]-net.m[left]
    # 原始地图的大范围平段只在去除地物后的高程支持同一坡向时才参与。桥面以桥头纵坡为准。
    flat = (length >= 27.) & (np.abs(net.base[right]-net.base[left]) < .087)
    flat &= ~net.bridge & ((net.flags & 64) == 0)
    active = np.flatnonzero(flat)
    if len(active):
        a = left[active]
        b = right[active]
        pos = np.concatenate((net.xy[a], net.xy[active], net.xy[b])) + net.offset
        lo, mid, hi = np.split(dem.heights(pos, zone(net.line), "fabdem"), 3)
        delta = (hi-lo)/length[active]
        stable = (np.abs(delta) > .009) & (np.abs(delta) < .14) & (np.abs(lo+hi-2*mid) < 1.5)
        stable &= (mid-lo)*(hi-mid) >= 0
        # 用两端的趋势补回沿街坡度，避免把住宅顶部的绝对高程当作路面。
        h = np.clip(mid-net.base[active], -.75, .75)
        offset = (net.m[active]-(net.m[a]+net.m[b])*.5)*delta
        desired[active[stable]] += (.35*h+.55*offset)[stable]
        active = active[stable]
    return desired, active


def end_levels(net, ends, dem):
    """街巷尽头优先接回原地面。崖边台地保留地形高差，不能把车库入口拉到楼下。"""
    nodes = np.asarray(ends.turn, dtype=int)
    eligible = ~net.bridge[nodes] & ~net.fixed[nodes] & ~net.deck_levels[nodes]
    eligible &= (net.flags[nodes] & 64) == 0
    eligible &= net.exposed[nodes] > net.half[nodes]+12.
    nodes = nodes[eligible]
    if not len(nodes):
        return nodes, np.empty(0)
    ground = net.ground.heights(net.xy[nodes])
    ref = dem.heights(net.xy[nodes]+net.offset, zone(net.line), "fabdem")
    # 端部遇到陡崖时每个断面只能在可行区间内下调，原测点最多退让两米。
    native = net.base[nodes]
    target = np.maximum(ground+.46, np.clip(ref+.42, native-2., native+.16))
    # 短院路有时直接接在相邻立交的合流段上。给邻接路口留出完整的
    # 进出坡长度，剩下的里程才可用来下调原图标高（如朝东路旁的 17 米支路）。
    rows = net.owner[nodes]
    available_run = net.m[net.tail[rows]]-net.m[net.head[rows]]
    target = np.maximum(target, native-np.maximum(0.,available_run-18.)*.085)
    available = np.isfinite(target) & (net.upper[nodes] > net.lower[nodes]+.05)
    return nodes[available], np.maximum(target, net.lower[nodes])[available]


def adjust(net: StreetMap, ends: Terminals, cross: Intersections, dem: Terrain):
    depth, deficit = excavation(net, ends, cross)
    hill_nodes, hill_caps, hill_levels = terrain_controls(net)
    room_for_cut = np.clip(net.base[hill_nodes]-hill_levels+1.5, 0., 20.)
    depth[hill_nodes] = np.maximum(depth[hill_nodes], room_for_cut)
    lo, hi = boundaries(net, depth)
    p, q, d = ties(net, ends)
    same_layer = ~cross.separated & ~cross.approach_divider
    if net.line in CONTROLS:
        nodes = paired_sections(net, cross, cross.intersection & same_layer)
        tie_approaches(net, lo, hi, (p, q, d), nodes)
    net.lower,net.upper = lo,hi
    # 末项是固定在零米的参照点，用来给临近路端的地面设置有优先级的标高上界。
    limits = Limits(np.r_[lo,0.], np.r_[hi,0.])
    start = net.start
    major = net.rank[start] >= 3
    # 第一道约束限制山坡最陡的一小段。再保道路上下层，最后按道路等级收紧目标坡度。
    grades = np.where(major, .123, .173)
    # 锁定的站房、轨道净空和陡坡路床可能限制局部改坡，禁止在已陡地段增加任何折角。
    previous = np.abs(net.base[start+1]-net.base[start])
    limits.add(start, start+1, -np.maximum(previous, net.len*grades), "safety", True)
    order = np.argsort(d)
    consistent = order
    limits.add(p[consistent], q[consistent], -.121*d[consistent], "joins", True)
    for step in [.19, 0]:
        g = np.maximum(step, grades)
        limits.add(start, start+1, -net.len*g, "maximum", True)
    # OSM 同一个道路节点，重采样后可能落在相邻两个断面之间。
    shared = cross.intersection & same_layer & ((np.abs(cross.original)<3.6) | cross.source_join)
    a, b = paired_sections(net, cross, shared)
    limits.add(a, b, -.136*norm(net.xy[a]-net.xy[b]), "node", True)
    core = cross.crossing | cross.cores
    groups = [cross.measured & core,cross.measured & ~core]
    groups += [(cross.priority == k) & mask & ~cross.measured for mask in (core,~core) for k in range(3)]
    for priority in groups:
        use = cross.separated & priority
        a, b = paired_sections(net, cross, use)
        higher = np.tile(cross.direction[use], 4) > 0
        above = np.where(higher, a, b)
        below = np.where(higher, b, a)
        # 0.9 米桥板和约 4.7 米车道空间。额外余量供施工圆整及路缘起伏。
        limits.add(below, above, 5.79, "span")
    # 等高路缘上的控制点尽量共面。已判为独立匝道的点不参与路口平顺。
    a, b = paired_sections(net, cross, same_layer & ((np.abs(cross.original)<4.4) | cross.source_join))
    dist = norm(net.xy[a]-net.xy[b])
    limits.add(a, b, -.138*dist, "flush", True)
    landings, levels = end_levels(net,ends,dem)
    net.landings = landings
    # 先保证原图接线、上下层净空、路面安全坡度。若接地空间不足则逐步退让，
    # 避免为了整条街的舒适坡度把原来落地的一端抬高几层楼。
    for room in (0., .6, 1.8, 3.6):
        limits.add(landings, np.full(len(landings), len(lo)), -levels-room, "landings")
    # 坡谷处的道路不能因一整条街偏好缓坡，被远处的山脊重新抬高数层。
    for room in (0., 1.4, 3., 5., 8., 12.):
        limits.add(hill_nodes, np.full(len(hill_nodes), len(lo)), -hill_caps-room, "hills")
    preferred = np.where(major, .078, np.where(net.rank[start] >= 2, .106, .129))
    limits.add(start, start+1, -net.len*preferred, "ordinary", True)
    limits.add(p[consistent], q[consistent], -.071*d[consistent], "junction", True)
    limits.add(a, b, -.097*dist, "level", True)
    follow, flat = target(net, dem)
    follow[hill_nodes] = np.minimum(follow[hill_nodes], hill_levels)
    follow -= deficit
    joints = np.unique(np.r_[p,q,a,b])
    # 在坡顶和谷底按路长加权，压低频繁的微小折角。先处理参考地势，再代入全部硬约束。
    left, right = net.left, net.right
    weight = (net.m-net.m[left])/np.maximum(net.m[right]-net.m[left], .01)
    for _ in range(3):
        blend = follow[left]+weight*(follow[right]-follow[left])
        follow = .46*follow+.54*blend
    grade, counts = limits.evaluate(np.r_[follow,0.])
    grade = grade[:-1]
    hi[landings] = np.minimum(hi[landings], np.maximum(levels,grade[landings])+.04)
    # 对受约束的落地段再放圆一次，保留原顶点的里程、车辆方向与接线。
    for _ in range(3):
        blend = grade[left]+weight*(grade[right]-grade[left])
        next_y = .55*grade+.45*blend
        next_y[joints] = grade[joints]
        grade = np.maximum(lo, np.minimum(hi, next_y))
    net.y = np.round(grade, 3)
    return counts, flat
