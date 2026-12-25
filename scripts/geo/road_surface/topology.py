"""将地图的共用路口、实际盲端和隧道同折线重采样产生的假断头区分开。"""
from collections import defaultdict
from dataclasses import dataclass

import numpy as np
import shapely as sh
from scipy.spatial import cKDTree
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from streets import StreetMap, norm, cross
from deck_levels import interchange_levels, source_arms
from osm_levels import bridges, shared_crossings
from yuao import YUAO


# 这些 OSM 通道标为地下层，穿过没有独立桥梁标记的上层街道。
# 同一洞门会出现在几个线路视图中，按 way 识别，避免依赖各自的本地道路序号。
TUNNEL_CROSSINGS = {
    176821537, 863183801,  # 袁家岗长江二路、新溉大道
    730121374, 783180499,  # 渝航大道及 18 号线附近的下穿道路
    736457841, 672172668, 1020836682, 458576581,  # 金州大道、龙港大道和渝鲁大道等匝道
}
BUS_TIPS = {(1116200899, 1), (1116200900, -1)}
XINGSHENG_TUNNEL = 1021402863


def tunnel_crossing(net, mouth):
    # 大连快速公交在疏港路下方穿过。只处理临疏港路的两端，西安路一侧沿原图分流。
    return mouth.way in TUNNEL_CROSSINGS or (
        net.line == "dl3" and (mouth.way, mouth.side) in BUS_TIPS
    )


@dataclass
class Join:
    node: int
    segment: int
    target: int
    along: float
    gap: float
    rise: float
    ways: list


@dataclass
class Mouth:
    node: int
    side: int
    segment: int
    way: int
    covered: bool
    coords: np.ndarray


def folded_junction(net, road, node, source):
    """往返折线在折返点会被圆滑算法向内拉。只恢复原图中两份重合道路指向的共点。"""
    if road not in net.truncated or node != net.tail[road] or len(source) < 3:
        return []
    name = net.roads[road]["name"]
    if not name or node <= net.head[road]:
        return []
    # 青岛水灵山路的折返点距离原节点 3.75 米，原图两条同名 way 在海王路的同一点结束。
    copies = [
        coords if index == len(coords) - 1 else coords[::-1]
        for _, tags, index, coords in source
        if index in (0, len(coords) - 1) and tags.get("name") == name
    ]
    if len(copies) != 2 or not np.array_equal(copies[0], copies[1]):
        return []
    target = np.asarray(copies[0][-1]) * 0.01 - net.offset
    tangent = net.xy[node] - net.xy[node - 1]
    run = np.linalg.norm(tangent)
    if run < 0.01:
        return []
    ahead = tangent / run
    delta = target - net.xy[node]
    if not 0.0 < delta @ ahead <= 6.0 or abs(cross(ahead, delta)) > 0.15:
        return []
    return source


class Terminals:
    def __init__(self, street: StreetMap):
        self.map = street
        self.joins = []
        self.portal = []
        self.turn = []
        self.outer = []
        self.unresolved = []
        self.loop = []
        self.edges = {}
        self.source = {}
        self.hidden = set()
        self.connected = set()
        self.resolve()

    def candidates(self):
        net = self.map
        ends = net.ends
        ids, segs = net.index.query(sh.points(net.xy[ends]), predicate="dwithin", distance=16.)
        nodes = ends[ids]
        # 闭环会在末点接回自身。不可将附近的同一路段当作横街。
        valid = (net.owner[nodes] != net.sid[segs]) | (np.abs(net.edges[ids]-segs) > 3)
        ids, segs, nodes = ids[valid], segs[valid], nodes[valid]
        t, local = net.along(segs, net.xy[nodes])
        distances = norm(local-net.xy[nodes])
        radius = net.half[net.start[segs]]
        heights = net.projected_height(segs, t)-net.y[nodes]
        # 位置一致的源节点优先于偶然经过其下方、恰好高度相近的匝道。
        score = distances+np.minimum(np.abs(heights), 6)*.095
        score[distances < .045] *= .09
        order = np.argsort(score, kind="stable")
        choices = defaultdict(list)
        for k in order:
            choices[nodes[k]].append((int(segs[k]), t[k], distances[k], heights[k], radius[k]))
        return choices

    def resolve(self):
        net = self.map
        drift, idx = net.osm.query(net.xy[net.ends]+net.offset)
        choices = self.candidates()
        # 以地图原始节点判断连通性，不把相邻车道和一高一低的两条街硬接在一起。
        for j, node in enumerate(net.ends):
            road = net.owner[node]
            edge = net.edges[j]
            side = net.outward[j]
            self.edges[node] = edge
            first, final = net.head[road], net.tail[road]
            is_loop = np.linalg.norm(net.xy[first]-net.xy[final]) < .075
            if is_loop:
                self.loop.append(node)
                self.connected.add(node)
                continue
            arms = net.arms[idx[j]] if drift[j] < .15 else []
            if not arms and road in net.truncated:
                arms = folded_junction(net, road, node, net.arms[idx[j]])
            self.source[node] = [way for way, *_ in arms]
            portals = [(way, tags, i, xy) for way, tags, i, xy in arms
                       if tags.get("tunnel") in ("yes", "1", "building_passage") or
                       tags.get("location") == "underground"]
            shared = len(arms) > 1 or any(0 < i < len(xy)-1 for _, _, i, xy in arms)
            exact = next((v for v in choices[node] if v[2] < .045), None)
            if portals and not exact:
                way, tags, index, xy = portals[0]
                coords = np.array(xy, dtype=float)*.01-net.offset
                if index == len(coords)-1:
                    coords = coords[::-1]
                elif index != 0:
                    coords = coords[index:]
                self.portal.append(Mouth(node, side, edge, way, tags.get("tunnel") == "building_passage", coords))
                continue

            if not arms and not exact:
                # 不得把采样损失、漏导的路口或未知的近景端点当作小区回车场。
                if net.exposed[node] > 730:
                    self.outer.append(node)
                else:
                    self.unresolved.append(node)
                continue
            if not shared and not exact:
                self.turn.append(node)
                continue
            options = choices[node]
            best = exact or next((v for v in options if v[2] <= max(4.85, v[4]+1.7)), None)
            # 采样后的弯道可能削去两三米。原节点的几条地面支路应接地面弯道，
            # 即使另一条跨线桥的投影离节点更近（如腾黄路北侧的 YA12）。
            if best and not exact and net.high[best[0]] and abs(best[3]) > 5.3:
                plain = arms and all("bridge" not in tags for _, tags, *_ in arms)
                if plain:
                    same = next((v for v in options if not net.high[v[0]]
                                 and v[2] < v[4]+.6 and abs(v[3]) < 1.4), None)
                    best = same or best
            # 李家沱老桥的反向旧线已经退役。花溪河大桥引道改接现有加宽桥头的外沿，
            # 不在江面上重新绘制一条与老桥重合的旧车道。
            if best is None and net.line=="cq18" and 1524519888 in self.source[node]:
                best = next((v for v in options if net.roads[net.sid[v[0]]]["name"]=="李家沱长江大桥"
                             and v[2] < v[4]+net.half[node] and abs(v[3]) < 1.5), None)
            if best is None:
                if net.exposed[node] > 730:
                    self.outer.append(node)
                else:
                    self.unresolved.append(node)
                continue
            target, t, distance, rise, radius = best
            self.joins.append(Join(node, edge, target, t, distance-radius, rise, self.source[node]))
            self.connected.add(node)
        # 完全独立、两头均无出口的极短切片在远景会表现成路中方块；不碰出入口、车道和匝道。
        ends = set(self.turn+self.outer)
        incoming = {net.sid[join.target] for join in self.joins}
        for i, r in enumerate(net.roads):
            if net.head[i] not in ends or net.tail[i] not in ends:
                continue
            # 支路可以接在回车场的中段，不能仅按回车场两端都是盲端来移除。
            if i in incoming:
                continue
            if r.get("through") or r.get("underpass") or r.get("waterBridge") or i in net.spans:
                continue
            if any(r.get("departures", ())):
                continue
            if r["points"][-2] < 100*max(15., 2.0*r["width"]):
                axis = sh.LineString(net.xy[net.head[i]:net.tail[i]+1])
                crossing = net.index.query(axis,predicate="intersects")
                if np.any(net.sid[crossing]!=i):
                    continue
                self.hidden.add(i)
        self.outer = [i for i in self.outer if net.owner[i] not in self.hidden]
        self.turn = [i for i in self.turn if net.owner[i] not in self.hidden]


class Intersections:
    def __init__(self, net: StreetMap, ends: Terminals):
        self.net = net
        self.ends = ends
        i, j = net.overlap()
        xy = sh.get_coordinates(sh.centroid(sh.intersection(net.poly[i], net.poly[j])))
        a, pa = net.along(i, xy)
        b, pb = net.along(j, xy)
        height = net.projected_height(i, a)-net.projected_height(j, b)
        self.xz = xy
        self.first = i
        self.second = j
        self.t = a
        self.u = b
        self.original = height
        self.crossing = sh.crosses(net.lines[i], net.lines[j])
        width = net.half[net.start[i]] + net.half[net.start[j]]
        # 同两条路相交时会有很多三角形。按相邻段号分组，整个交叉区只做一次分层决定。
        neighbor = cKDTree(np.column_stack((i, j))).query_pairs(1.43, output_type="ndarray")
        u, v = neighbor.T
        same_pair = (net.sid[i[u]] == net.sid[i[v]]) & (net.sid[j[u]] == net.sid[j[v]])
        u, v = u[same_pair], v[same_pair]
        graph = coo_matrix((np.ones(len(u)), (u,v)), shape=(len(i), len(i)))
        count, groups = connected_components(graph, directed=False)
        self.group = groups

        def any_member(mask):
            return np.bincount(groups[mask], minlength=count)[groups] > 0

        def average(value):
            sums = np.bincount(groups, weights=value, minlength=count)
            return (sums/np.maximum(np.bincount(groups, minlength=count), 1))[groups]

        # 匝道合流、丁字形路口和同一条路的掉头弯优先取地图的共用节点。
        origins = defaultdict(list)
        def remember(first,second,position,one,two):
            if first<second:
                origins[(first,second)].append((position,one,two))
            elif second<first:
                origins[(second,first)].append((position,two,one))
        for join in ends.joins:
            row = net.start[join.target]
            where = net.m[row]+(net.m[row+1]-net.m[row])*join.along
            remember(net.owner[join.node],net.sid[join.target],net.xy[join.node],net.m[join.node],where)
        # 两条平行来路可能都只记录了同一条去路。入口若在同一实测节点，仍属合流。
        shared_ends = defaultdict(list)
        for node in net.ends:
            shared_ends[tuple(net.xy[node])].append(node)
        for point, participants in shared_ends.items():
            if len(participants)<3:
                continue
            for idx,a in enumerate(participants):
                for b in participants[idx+1:]:
                    remember(net.owner[a],net.owner[b],np.asarray(point),net.m[a],net.m[b])
        matched = np.zeros(len(i), bool)
        for k in range(len(i)):
            key = (net.sid[j[k]], net.sid[i[k]])
            if key not in origins:
                continue
            for site,first_m,second_m in origins[key]:
                radius = .8*width[k]+3.5
                # 盘旋匝道一百多米后可能又从入口下方穿过。平面位置和两臂
                # 各自的里程必须同时靠近入口，才能把该处识别为同一个共点。
                if abs(net.m[net.start[j[k]]]-first_m)>radius+net.len[j[k]]+2.:
                    continue
                if abs(net.m[net.start[i[k]]]-second_m)>radius+net.len[i[k]]+2.:
                    continue
                if abs(site[0]-xy[k, 0]) < radius and np.linalg.norm(site-xy[k]) < radius:
                    matched[k] = True
                    break
        # 合并成一条长折线的两条街仍可在内部共点。必须同时靠近两条中心线。
        close, index = net.shared.query(xy+net.offset)
        shared = net.shared.data[index]-net.offset
        flags = net.flags[net.start] | net.flags[net.start+1]
        both = ((flags[i] & 1) > 0) & ((flags[j] & 1) > 0)
        first_gap = norm(net.along(i, shared)[1]-shared)
        second_gap = norm(net.along(j, shared)[1]-shared)
        common = (first_gap < 1.15) & (second_gap < 1.15) & both & (close < 4.5)
        other = (net.sid[i] == net.sid[j]) & (np.abs(i-j) < 14)
        self.intersection = any_member(matched | common | other)
        self.joined = any_member(matched)
        self.cores = norm(pa-pb) < .7
        self.width = width
        self.angle = np.abs(cross(net.dir[i], net.dir[j]))
        road_over = net.high[i].astype(int)-net.high[j].astype(int)
        # 以地图桥标和原有桥高识别分层；邻线一个路口不能被旁边道路的共点拉成平交。
        signed = average(height)
        bridge = average(road_over)
        high = np.abs(signed) >= 4.8
        different = np.abs(bridge) >= .5
        crossing = any_member(self.crossing)
        # 河口湾大桥与黄浦路的重合投影长约两百米，线路几乎平行，没有中心线交点。
        minimum = np.full(count, np.inf)
        np.minimum.at(minimum,groups,np.abs(height))
        stacked = (np.abs(signed) > 2.45) & (np.bincount(groups)[groups] >= 5) & (minimum[groups]>1.44)
        self.genuine = different & (crossing | stacked) & ~self.intersection
        self.separated = (self.genuine | high) & ~self.joined & ~any_member(other)
        self.direction = np.where(different & (np.abs(signed) < 3.5), np.sign(bridge), np.where(signed >= 0, 1, -1))
        self.priority = np.where(high, 0, np.where(self.genuine, 1, 2))
        # 这组上下层桥在桥台处分别接入五红路高架和隧道，不能用两层标高的平均值判断。
        lower = np.asarray([r["name"]=="朝天门大桥下层" for r in net.roads])[net.sid]
        upper = np.asarray([r["name"]=="朝天门大桥" for r in net.roads])[net.sid]
        double = (upper[i] & lower[j]) | (upper[j] & lower[i])
        self.direction[double] = np.where(upper[i[double]],1,-1)
        self.separated[double] = True
        self.priority[double] = 0
        self.continue_decks()
        # 贴近桥梁的高层匝道一直到侧边脱离为止，不能在桥头反向掉到下层。
        low_name = np.array([r["name"] in ("朝天门大桥下层","红岩村大桥") and r["lanes"]==1
                             for r in net.roads])[net.sid]
        ramp = net.upper_links[net.sid]
        on_top = (ramp[i] & low_name[j]) | (ramp[j] & low_name[i])
        self.separated[on_top] = True
        self.direction[on_top] = np.where(ramp[i[on_top]],1,-1)
        self.priority[on_top] = 0
        # 盘旋立交按放样的两条纵断面分层，同一匝道也可能在另一圈上方。
        names = np.asarray([r["name"] for r in net.roads])
        spiral = (names[net.sid[i]]=="融侨路") & (names[net.sid[j]]=="融侨路")
        self.separated[spiral] = np.abs(height[spiral])>5.4
        self.direction[spiral] = np.sign(height[spiral])
        # 朝东路在此处有两个实测共点，旧地形落在不同山坡上，不能按高程差跨过去。
        if net.line=="cq6":
            access = (names[net.sid[i]]=="朝东路") & (names[net.sid[j]]=="朝东路")
            at_node = (close<2.) & (first_gap<1.3) & (second_gap<1.3)
            flush = access & any_member(at_node)
            self.separated[flush] = False
            self.intersection[flush] = True
        self.levels = interchange_levels(net)
        decks = self.levels[net.sid]
        split = decks[i]*decks[j] < 0
        self.separated[split] = True
        self.direction[split] = decks[i[split]]
        self.priority[split] = 0
        # 停车楼环形引道的两次交叉分属不同匝道，上层直桥跨过两处，
        # 不能按相邻的地表高程把其中一次误判成十字路口。
        if net.line == "cq5":
            assert 1076162142 in source_arms(net,2937)
            assert 1076162203 in source_arms(net,2938)
            ramp = (net.sid[i]==2938) & (net.sid[j]==2937)
            self.separated[ramp] = True
            self.direction[ramp] = -1
            self.priority[ramp] = 0
        # 两条路均为桥时，单凭桥标分不出上下层。按原始投影和层号决定同一桥孔，
        # 与实际公铁桥标高矛盾的远景高差另行核对，不能牵动已校准的公铁共用梁。
        self.source_crossings = bridges(net,self)
        order = np.zeros(count,np.int8)
        for k,g,direction,*_ in self.source_crossings:
            if direction:
                order[g] = direction
        explicit = order[self.group]
        self.measured = explicit!=0
        self.direction[self.measured] = explicit[self.measured]
        self.separated[self.measured] = True
        self.priority[self.measured] = 0

        self.approach_divider = np.zeros(len(i), bool)
        for mouth in ends.portal:
            if not tunnel_crossing(net, mouth) and mouth.way != XINGSHENG_TUNNEL:
                continue
            node = mouth.node
            road = net.owner[node]
            for segments, sign in ((i, -1), (j, 1)):
                points = net.start[segments]
                distance = abs(net.m[points] - net.m[node])
                near = (net.sid[segments] == road) & (distance < 65.)
                if mouth.way == XINGSHENG_TUNNEL:
                    # 两幅路在远处分流，靠近洞口的平行部分需分开算路肩和纵坡。
                    self.approach_divider |= near & (self.angle < .14)
                    continue
                # 洞口上方有横街通过，原图没有共点。不可把下坡末端重新拉到街面上。
                cut = near & ~self.intersection & (distance < 12.)
                if (mouth.way, mouth.side) in BUS_TIPS:
                    # 平行的华北路仍在本层，只有横跨的路面需要完整桥下净空。
                    cut &= self.angle > .64
                self.measured[cut] = True
                self.direction[cut] = sign
                self.separated[cut] = True
                self.priority[cut] = 0

        # 真正的路口可能正好压在原图高程分区边缘。必须按同一组道路的节点号恢复，
        # 不能把附近另一条匝道或下穿通道和它一起抬高。
        self.street_nodes = shared_crossings(net,self)
        self.source_join = np.isin(self.group,[entry["group"] for entry in self.street_nodes])
        if np.any(self.measured & self.source_join):
            raise ValueError(f"{net.line} 明确分层的跨线桥与平面路口冲突")
        self.separated[self.source_join] = False
        self.intersection[self.source_join] = True
        if net.line in YUAO:
            YUAO[net.line].separate(net,self)

    def continue_decks(self):
        """桥牌通常仅覆盖主跨。如果桥头压在另一条街上，净空必须沿整片路缘延伸。"""
        net = self.net
        adjacency = defaultdict(set)
        for item in self.ends.joins:
            if item.gap > 0. or abs(item.rise) > 1.4:
                continue
            a, b = item.segment, item.target
            adjacency[a].add(b)
            adjacency[b].add(a)
        # 一幅路在 OSM 分段点前后分别与同一条街相交。保持上、下层角色不变。
        ids = defaultdict(list)
        for k, (i,j) in enumerate(zip(self.first,self.second)):
            ids[self.group[k]].append(k)
        lookup = {}
        for k,(i,j) in enumerate(zip(self.first,self.second)):
            lookup[(i,j)] = (k,1)
            lookup[(j,i)] = (k,-1)
        to_visit = list(np.flatnonzero(self.separated))
        for k in to_visit:
            upper, lower = self.first[k], self.second[k]
            if self.direction[k] < 0:
                upper,lower = lower,upper
            for arm, other, sign in ((upper, lower, 1),(lower, upper, -1)):
                for neighbor in adjacency.get(arm, ()):
                    for target in (other,other-1,other+1):
                        if target<0 or target>=len(net.start) or net.sid[target] != net.sid[other]:
                            continue
                        entry = lookup.get((neighbor,target))
                        if entry is None:
                            continue
                        pos, direction = entry
                        if self.separated[pos] or self.joined[pos]:
                            continue
                        if self.original[pos]*direction*sign < -1.65:
                            continue
                        positions = ids[self.group[pos]]
                        self.separated[positions] = True
                        self.direction[positions] = direction*sign
                        self.priority[positions] = 2
                        to_visit.extend(positions)

    def gap(self):
        a = self.net.projected_height(self.first, self.t)
        b = self.net.projected_height(self.second, self.u)
        return a-b

    def stats(self, near=1.e6):
        d = self.net.rail_tree.query(self.xz)[0]
        region = d < near
        y = self.gap()
        clearance = self.direction*y
        return dict(total=int(region.sum()), atGrade=int((region & ~self.separated).sum()),
                    bridge=int((region & self.separated).sum()),
                    low=int((region & self.separated & (clearance < 5.3)).sum()),
                    crossLow=int((region & self.separated & self.crossing & (clearance < 5.3)).sum()),
                    abrupt=int((region & ~self.separated & (np.abs(y) > .3)).sum()),
                    high=int((region & ~self.separated & (np.abs(y) > 1.)).sum()))
