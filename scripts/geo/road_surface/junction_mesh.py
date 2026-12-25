"""把同层的路口和急弯重排成单层三角网。保留各条接线的共边和真实的高架层。"""
from collections import defaultdict
from dataclasses import dataclass

import numpy as np
from numba import njit
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
import shapely as sh
import triangle

from limits import Limits
from dividers import shape_dividers
from branch_portal import split_lane
from streets import StreetMap, norm, cross, dot, GRID, END_ARC_STEPS, align
from topology import Terminals, Intersections
from turning_areas import enlarge


def hull(parts):
    cloud = align(np.vstack(parts))
    return sh.convex_hull(sh.MultiPoint(cloud))


def expand_ends(net: StreetMap, ends: Terminals):
    """原路口的两条直截面在斜交时会缺一个扇形。用两幅实际路缘围成的区域补齐。"""
    extra = defaultdict(list)
    angles = np.arange(24)*np.pi/12.
    circle = np.column_stack((np.cos(angles),np.sin(angles)))
    for record in ends.joins:
        s, j, node = record.segment, record.target, record.node
        target = net.start[j]
        here = net.xy[node]
        other = net.a[j]*(1.-record.along)+net.b[j]*record.along
        diff = abs(net.projected_height(j, record.along)-net.y[node])
        if diff > 4.1:
            continue
        if np.linalg.norm(other-here) < .045:
            close = target+int(record.along > .5)
            if close != net.head[net.owner[close]] and close != net.tail[net.owner[close]]:
                continue
            if np.array_equal(net.rim[node],net.rim[close]) or np.array_equal(net.rim[node],net.rim[close,::-1]):
                continue
            extra[s].append(net.rim[close])
        else:
            # 投影落在弯道外角或道路端面时，中心线距离小于半幅宽度也可能有缺口。
            # 精确核对进入目标道路的整条短线，不把主路的宽度当成端部延伸长度。
            axis = sh.LineString([here,other])
            if not sh.covers(net.poly[j],axis):
                widths = min(net.half[node]*.92,net.half[target]*.9)
                edge = net.normal[node]*widths
                extra[s].append(np.asarray([other-edge,other+edge]))
            # 两条线的端头沿切向相擦时，轴线虽在两幅路内，取整后仍可能悬在
            # 共边外侧。补出圆形转角，给两端的接线都留出实际宽度。
            if record.along<.001 or record.along>.999:
                pad = min(1.38,net.half[node]*.56,net.half[target]*.56)
                extra[s].extend([here+circle[::2]*pad,other+circle[::2]*pad])
    for portal in ends.portal:
        branch = split_lane(net, portal)
        if branch is not None:
            extra[portal.segment].append(branch.apron)
    for node in ends.loop:
        other = net.tail[net.owner[node]] if net.local[node] == 0 else net.head[net.owner[node]]
        extra[ends.edges[node]].append(net.rim[other])

    # 院内直角急弯的短边可能不足半幅路宽，单靠前后两条直截面会在圆心留下针孔。
    # 加入小于半幅的内接圆，让两臂和转向区域共用连续的实体面。
    bend = np.flatnonzero((net.sid[1:]==net.sid[:-1]) & (dot(net.dir[1:],net.dir[:-1])<.43))
    for s in bend:
        node = net.start[s]+1
        # 近乎折返的多车道（如渝江大道汇入唐凤路）必须把最外车道也放进回转区。
        # 一般小区直角弯仍使用较小的圆角，避免无故扩大路口。
        road = net.roads[net.sid[s]]
        hairpin = road["one"] and road["lanes"]>=2 and net.dir[s]@net.dir[s+1]<-.44
        arc = net.xy[node]+(circle if hairpin else circle[::2])*net.half[node]*(1.02 if hairpin else .67)
        extra[s].append(arc)
        extra[s+1].append(arc)

    # 实际小区门前与回车场保留弧形收口。路口、隧道与地图边界绝不布置封路柱。
    ends.areas = enlarge(net,ends,extra)
    t = np.linspace(0., np.pi, END_ARC_STEPS+1)
    for node in ends.turn:
        if node in net.court_entries:
            continue
        s = ends.edges[node]
        facing = -1 if net.local[node] == 0 else 1
        radius = min(net.half[node], 3.8)
        f = np.sin(t)[:,None]*radius*facing
        r = np.cos(t)[:,None]*net.half[node]
        extra[s].append(net.xy[node]+net.dir[s]*f+net.normal[node]*r)
    geom = net.poly.copy()
    for s, extension in extra.items():
        geom[s] = hull([net.quads[s], *extension])
    return geom, list(extra)


def sets(net, ends, crossings):
    shapes, extras = expand_ends(net, ends)
    omitted = np.isin(net.sid, list(ends.hidden))
    # 补路肩后重新求交，避免只有新加弧边伸入相邻车道的漏检。
    shaped = net.folded.copy()
    shaped[extras] = True
    tree = sh.STRtree(shapes)
    i, j = tree.query(shapes)
    use = (i > j) & ~omitted[i] & ~omitted[j]
    use &= (net.sid[i] != net.sid[j]) | (i-j > 1) | shaped[i] | shaped[j]
    i, j = i[use], j[use]
    hit = sh.intersects(shapes[i], shapes[j])
    i, j = i[hit], j[hit]
    overlap = sh.intersection(shapes[i], shapes[j])
    mid = sh.get_coordinates(sh.centroid(overlap))
    a = net.projected_height(i, net.along(i, mid)[0])
    b = net.projected_height(j, net.along(j, mid)[0])
    difference = np.abs(a-b)
    together = difference < 4.12
    # 斜交的一个桥孔会切到多对铺装。以同一个交叉区的高度关系决定分层，
    # 避免弯道内侧在下层、外侧却被错误缝到上层。
    count = len(net.start)
    pair = cKDTree(np.column_stack((i,j))).query_pairs(1.43,output_type="ndarray")
    u,v = pair.T
    matching = (net.sid[i[u]]==net.sid[i[v]]) & (net.sid[j[u]]==net.sid[j[v]])
    u,v = u[matching],v[matching]
    graph = coo_matrix((np.ones(len(u)),(u,v)),shape=(len(i),len(i)))
    size, group = connected_components(graph,directed=False)
    least = np.full(size,np.inf)
    np.minimum.at(least,group,difference)
    average = np.bincount(group,weights=difference)/np.bincount(group)
    together = (average[group]<4.12) | (least[group]<1.05)
    # 只有路肩相碰的点不需要额外高度约束，出口处也由同一个口门收边。
    ramp = net.upper_links[net.sid]
    bottom = np.array([r["name"] in ("朝天门大桥下层","红岩村大桥") for r in net.roads])[net.sid]
    together &= ~((ramp[i]&bottom[j]) | (ramp[j]&bottom[i]))
    layer = crossings.levels[net.sid]
    together &= layer[i]*layer[j] >= 0
    known = crossings.measured
    keys = crossings.first[known]*count+crossings.second[known]
    wanted = np.isin(i*count+j,keys,kind="sort")
    declared = np.bincount(group[wanted],minlength=size)>0
    together &= ~declared[group]
    # 一对上下交叉的匝道在桥头又可能并为一条路。此处只关联相交的局部面。
    touch = sh.area(overlap) > .000000001
    contact = together & touch
    a, b = i[contact], j[contact]
    changed = shaped.copy()
    trim = np.any(net.trim>.0001,axis=1)
    changed |= trim[net.start] | trim[net.start+1]
    changed[a] = changed[b] = True
    # 两个只相接、不交叠的斜接面也需共用桥头截面。
    for join in ends.joins:
        if abs(net.y[join.node]-net.projected_height(join.target, join.along)) < 4.1:
            if abs(join.rise) > .04 or join.gap > -.3:
                changed[join.segment] = changed[join.target] = True
    changed[omitted] = False
    # 不把接坡最后一个横断面钉在路口内部。两侧留出过渡段，避免支路的坡度竖在车道中间。
    steep = together & (difference > .24)
    widening = np.zeros(len(changed), bool)
    widening[i[steep]] = widening[j[steep]] = True
    for _ in range(3):
        marked = np.flatnonzero(widening)
        for side in (-1, 1):
            neighbor = np.clip(marked+side, 0, len(changed)-1)
            widening[neighbor[net.sid[neighbor] == net.sid[marked]]] = True
        changed |= widening
    bracket = changed[:-2] & changed[2:] & (net.sid[:-2] == net.sid[2:])
    changed[1:-1] |= bracket
    # OSM 在桥头可能换了 way 编号但两端横断面完全相同，只有共边没有相交面积。
    # 若改过其中一边，两侧都纳入同一个路口，不能让一侧作为自由边另求标高或竖起挡墙。
    connections = [join for join in ends.joins if join.gap+net.half[net.start[join.target]]<.045]
    enter = np.array([join.segment for join in connections],dtype=int)
    leave = np.array([join.target for join in connections],dtype=int)
    while True:
        transfer = changed[enter] != changed[leave]
        if not transfer.any():
            break
        changed[enter[transfer]] = changed[leave[transfer]] = True
    # 同一条折线连续的路段整体放样。外端保持原道路所有横断面上的控制点。
    use = np.flatnonzero(changed[:-1] & changed[1:] & (net.sid[:-1] == net.sid[1:]))
    same = together & changed[i] & changed[j]
    first = np.r_[i[same], use]
    second = np.r_[j[same], use+1]
    n = len(net.start)
    graph = coo_matrix((np.ones(len(first)), (first,second)), shape=(n,n))
    _, component = connected_components(graph, directed=False)
    conflict = ~together & (component[i] == component[j])
    if np.any(conflict):
        # 相邻连接若绕回上层，原接头是两片面之间的切线，保留这条共边即可分层。
        split = set(component[i[conflict]])
        link = ~np.isin(component[use], list(split))
        first = np.r_[a, use[link]]
        second = np.r_[b, use[link]+1]
        graph = coo_matrix((np.ones(len(first)), (first,second)), shape=(n,n))
        _, component = connected_components(graph, directed=False)
    ids = np.flatnonzero(changed)
    ids = ids[np.argsort(component[ids], kind="stable")]
    groups = np.split(ids, np.flatnonzero(np.diff(component[ids]))+1)
    bad = (~together & (component[i] == component[j])).sum()
    # 盘旋匝道有时需要沿切线再拆成两个多边形。把跨 way 的共边列入两边的开口，
    # 共用横断面高度，剖分后也不在这条边建挡墙或栏杆。
    doors = defaultdict(set)
    for join in connections:
        s,j = join.segment,join.target
        if component[s]==component[j]:
            continue
        a = join.node
        b = net.start[j]+int(join.along>.5)
        if np.linalg.norm(net.xy[a]-net.xy[b])>.045:
            continue
        doors[component[s]].add(a)
        doors[component[j]].add(b)
    return shapes, groups, changed, omitted, component, int(bad),doors


def triangulate(poly, samples):
    """各多边形单独做带边界的 Delaunay 剖分，保留安全岛和建筑庭院的内环。"""
    outlines = np.array([poly.exterior, *poly.interiors], dtype=object)
    boundary, ring = sh.get_coordinates(outlines, return_index=True)
    # 闭环的最后一点是重复顶点。各个环之间不连边。
    last = np.r_[np.diff(ring) != 0, True]
    boundary = boundary[~last]
    ring = ring[~last]
    idx = np.arange(len(boundary))
    ends = np.flatnonzero(np.r_[np.diff(ring) != 0, True])
    following = idx+1
    following[ends] = np.r_[0, ends[:-1]+1]
    segments = np.column_stack((idx,following))
    vertices = boundary
    if len(samples):
        # 内部点必须与约束边分开。过近的点会形成细长的三角形或对角线重复。
        inside = sh.contains_xy(poly, *samples.T)
        samples = samples[inside]
        if len(samples):
            gap = sh.distance(sh.boundary(poly), sh.points(samples))
            samples = samples[gap > .46]
            if len(samples):
                occupied = cKDTree(samples).query_pairs(.48, output_type="ndarray")
                samples = np.delete(samples, np.unique(occupied[:,1]), axis=0)
                vertices = np.vstack((boundary, samples))
    # 在极少数相切的内外环上合并重复点。避免非流形边重复送给剖分器。
    if len(set(map(tuple, boundary))) != len(boundary):
        vertices, remap = np.unique(vertices, axis=0, return_inverse=True)
        segments = remap[segments]
    info = {"vertices": vertices, "segments": segments}
    if len(outlines) > 1:
        holes = sh.point_on_surface(sh.polygons(outlines[1:]))
        info["holes"] = sh.get_coordinates(holes)
    # 斜交时两点可能不足一毫米。限制细化点数，避免把微小夹角反复二分。
    mesh = triangle.triangulate(info, "pq20QYS"+str(len(vertices)))
    if len(mesh["vertices"])>len(vertices):
        # 细化点若在打包时独立取整，极小锐角会退化甚至翻面。将内部细化点
        # 放回统一格网再剖分一次，边界和孔洞的约束在两次剖分中保持一致。
        extra = align(mesh["vertices"][len(vertices):])
        extra = extra[sh.contains_xy(poly,*extra.T)]
        if len(extra):
            extra = np.unique(extra,axis=0)
            extra = extra[cKDTree(vertices).query(extra)[0]>.003]
            extra = extra[sh.distance(sh.boundary(poly),sh.points(extra))>.004]
        info["vertices"] = np.vstack((vertices,extra))
        mesh = triangle.triangulate(info,"pQYS0")
    return mesh["vertices"], mesh["triangles"], mesh["segments"]


@dataclass
class Piece:
    members: np.ndarray
    xz: np.ndarray
    triangles: np.ndarray
    edges: np.ndarray
    locked: np.ndarray
    end_y: np.ndarray


def section(net, group, shapes, components, doors):
    footprint = sh.union_all(shapes[group], grid_size=1./GRID)
    if footprint.is_empty:
        return
    before = np.maximum(0,group-1)
    after = np.minimum(len(net.start)-1,group+1)
    open_a = (net.sid[before] == net.sid[group]) & (components[before] != components[group])
    open_b = (net.sid[after] == net.sid[group]) & (components[after] != components[group])
    additional = np.array(sorted(doors.get(components[group[0]],())),int)
    tips = np.unique(np.r_[net.start[group[open_a]], net.start[group[open_b]]+1,additional])
    arms = net.rim[tips]
    openings = sh.linestrings(arms)
    # 当两个路口之间只隔一段平路时，断面必须保留该段的原始方向和高度。
    inside = np.unique(np.r_[net.start[group], net.start[group]+1])
    inside = inside[~np.isin(inside, tips)]
    center = align(net.xy[inside])
    for poly in sh.get_parts(footprint):
        if poly.geom_type != "Polygon" or poly.area < .00001:
            continue
        if len(poly.interiors):
            # 两侧路肩共边取整后有时留下一条只有几厘米宽的细缝。
            # 这条缝放不下两块路缘石，不能沿它在车道里围出一条三角形凸台。
            rings = [ring for ring in poly.interiors if not sh.buffer(sh.Polygon(ring),-.175).is_empty]
            if len(rings)<len(poly.interiors):
                poly = sh.Polygon(poly.exterior,rings)
        xz, tri, sides = triangulate(poly, center)
        locked = np.full(len(xz), -1, dtype=int)
        covered = np.zeros(len(sides), bool)
        if len(arms):
            # 共边有时由第三条道路多切出一个点。分段标高用同一开口内插。
            corners = sh.points(xz)
            tolerance = np.sqrt(.5)/GRID+.00001
            m, n = sh.STRtree(corners).query(openings, predicate="dwithin", distance=tolerance)
            locked[n] = tips[m]
            edges = xz[sides]
            centerline = edges.mean(axis=1)
            match, k = sh.STRtree(sh.points(centerline)).query(openings, predicate="dwithin", distance=tolerance)
            if len(k):
                begin = sh.distance(openings[match], sh.points(edges[k,0]))
                end = sh.distance(openings[match], sh.points(edges[k,1]))
                covered[k[(begin <= tolerance) & (end <= tolerance)]] = True
        yield Piece(group, xz, tri, sides[~covered], locked, net.y[locked])


def assign(net, pieces, groups):
    """向量化定位面顶点的里程。每个楼层只能取本层的道路，禁止跨层平均。"""
    xz = np.vstack([p.xz for p in pieces])
    sizes = np.asarray([len(p.xz) for p in pieces])
    offsets = sizes.cumsum()-sizes
    flag = np.concatenate([p.locked for p in pieces])
    end_y = np.concatenate([p.end_y for p in pieces])
    active = flag >= 0
    tri = np.vstack([p.triangles+shift for p,shift in zip(pieces,offsets)])
    sides = np.vstack([p.edges+shift for p,shift in zip(pieces,offsets)])
    region = np.repeat([groups[p.members[0]] for p in pieces], sizes)
    # 只取本组附近的断面。小区回车弧在两端之外至多 3.8 米。
    i, s = net.index.query(sh.points(xz), predicate="dwithin", distance=16.)
    keep = groups[s] == region[i]
    i, s = i[keep], s[keep]
    a, q = net.along(s,xz[i])
    gap = norm(xz[i]-q)
    base = net.start[s]
    half = net.half[base]
    outside = np.maximum(0., gap-half)
    score = outside*4+gap*.45-net.rank[base]*.07
    best = np.full(len(xz),np.inf)
    np.minimum.at(best, i, score)
    selected = score == best[i]
    owners = np.full(len(xz),-1,dtype=int)
    owners[i[selected]] = s[selected]
    if (owners < 0).any():
        for k in np.flatnonzero(owners < 0):
            ids = np.flatnonzero(groups == region[k])
            owners[k] = ids[np.argmin(sh.distance(net.lines[ids], sh.Point(xz[k])))]
    weight = (.9+net.rank[base]*.28)/(1.+.21*gap**2+outside**2*5.)**2
    level = net.projected_height(s,a)
    totals = np.bincount(i, weights=weight, minlength=len(xz))
    y = np.bincount(i,weights=level*weight,minlength=len(xz))/np.maximum(totals, .00000001)
    missing = totals < .00000001
    if np.any(missing):
        own = owners[missing]
        y[missing] = net.projected_height(own,net.along(own,xz[missing])[0])
    y[active] = end_y[active]
    return xz,tri,sides,flag,y,owners


class JunctionMesh:
    def __init__(self, net: StreetMap, ends: Terminals, intersections: Intersections):
        shape_dividers(net,intersections)
        shapes, groups, changed, omitted, components, conflict, doors = sets(net, ends, intersections)
        self.changed = changed
        self.omitted = omitted
        self.component = components
        self.conflict = conflict
        self.groups = len(groups)
        pieces = [patch for group in groups if len(group) for patch in section(net,group,shapes,components,doors)]
        self.parts = len(pieces)
        self.size = max(len(p.members) for p in pieces)
        self.xz, self.tri, self.sides, self.ends, self.y, self.owner = assign(net,pieces,components)
        self.locked = self.ends >= 0
        self.ground = net.ground.heights(self.xz)
        self.ceiling = np.full(len(self.xz),np.inf)
        if len(net.avenue):
            self.ceiling = net.boulevard.ceilings(self.xz,self.y)
        else:
            # 路口中心是独立的控制点，也要受两股轨道的限高。只保护铁路下方的街道。
            distance,idx = net.rail_tree.query(self.xz)
            level = net.rails[idx,1]
            # 贴近线路、但与轨道平行的山路不在桥孔里。不能把七八米外的
            # 路肩也压到梁底以下，否则沿街缓坡会在每个支路口陷下去。
            below = (distance<5.35) & (level-self.y>3.9)
            self.ceiling[below] = np.maximum(level[below]-7.28,np.minimum(self.y[below],level[below]-6.85))
        # 停车带参与路口剖分后，整排泊位的顶点仍须服从路端纵坡。否则平顺宽路面
        # 时会把低处重新抬成高台，产生停车带与街道地基之间的长断崖。
        for node, area in ends.areas.items():
            if area["role"] != "parking":
                continue
            outer = net.sid[self.owner] == area["row"]
            along = (self.xz[outer]-net.xy[node]) @ net.dir[ends.edges[node]]
            target = net.upper[node]+np.maximum(0.,along)*.132
            self.ceiling[outer] = np.minimum(self.ceiling[outer],target)
        self.ceiling[self.locked] = self.y[self.locked]
        self.y = np.minimum(self.y,self.ceiling)
        self.fit(net)

    def fit(self,net):
        # 标高按同一组网格传播。车道外沿沿坡接地，不改变相邻未动路面的开口。
        a,b,c = self.tri.T
        p = np.r_[a,b,c]
        q = np.r_[b,c,a]
        length = norm(self.xz[p]-self.xz[q])
        node = net.start[self.owner]
        cut = (net.base-net.y) > net.slack-.09
        clearance = np.where(cut[node] | cut[node+1], -7.5, -.8)
        floor = np.minimum(self.y, np.maximum(self.y-5.3, self.ground+clearance))
        floor[~np.isfinite(floor)] = self.y[~np.isfinite(floor)]
        ceiling = np.minimum(self.y+5.3,self.ceiling)
        floor[self.locked] = self.y[self.locked]
        ceiling[self.locked] = self.y[self.locked]
        limits = Limits(floor,ceiling)
        for rate in [.225,.14,.088]:
            limits.add(p,q,-length*rate,"paving",True)
        y, _ = limits.evaluate(self.y)
        smooth_faces(self.xz, self.tri, y, floor, ceiling, .191)
        self.y = np.round(y,3)


@njit(cache=True)
def smooth_faces(xz, triangles, y, floor, ceiling, rate):
    """直接约束三角面最陡方向。仅看三边坡度会漏掉近共线的狭长三角形。"""
    for sweep in range(96):
        peak = 0.
        for row in range(len(triangles)):
            a, b, c = triangles[row]
            x1 = xz[b,0]-xz[a,0]
            z1 = xz[b,1]-xz[a,1]
            x2 = xz[c,0]-xz[a,0]
            z2 = xz[c,1]-xz[a,1]
            twice_area = x1*z2-z1*x2
            if abs(twice_area) < 1.e-9:
                continue
            dx = ((y[b]-y[a])*z2-(y[c]-y[a])*z1)/twice_area
            dz = ((y[c]-y[a])*x1-(y[b]-y[a])*x2)/twice_area
            value = (dx*dx+dz*dz)**.5
            if value <= rate:
                continue
            db = (dx*z2-dz*x2)/(twice_area*value)
            dc = (dz*x1-dx*z1)/(twice_area*value)
            da = -db-dc
            partials = (da,db,dc)
            scale = 0.
            for j in range(3):
                node = triangles[row,j]
                k = partials[j]
                if (k > 0 and y[node] > floor[node]+1.e-7) or (k < 0 and y[node] < ceiling[node]-1.e-7):
                    scale += k*k
            if scale < 1.e-11:
                continue
            for j in range(3):
                node = triangles[row,j]
                correction = min(.08, max(-.08, .68*(value-rate)*partials[j]/scale))
                new = min(ceiling[node], max(floor[node],y[node]-correction))
                peak = max(peak, abs(y[node]-new))
                y[node] = new
        if peak < .00004:
            break
