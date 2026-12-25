"""沿真实公路隧道的走向选取洞门位置。优先利用来路，遇到交叉口时向地图内的洞身退让。"""
import numpy as np
import shapely as sh

from streets import norm
from surfaces import heights_at
from branch_portal import one_lane_mouth


def recessed_cover(net, entry, occupied, centers, widths):
    """原洞口紧靠另一股道时，沿原端线向上收口。按两侧分别量空间，允许洞门偏心。"""
    node = entry.node
    road = net.owner[node]
    start,end = net.head[road],net.tail[road]
    axis = net.dir[entry.segment]*entry.side
    normal = np.array([axis[1],-axis[0]])
    tip = centers[node]
    level = net.y[node]
    half = widths[node]
    heavy = net.rank[node]>=2 and net.m[end]>=125.
    # 只有侧翼压在本幅路肩上时才可收窄。必须给最外侧车道的车身留足通道。
    unused = half/net.roads[road]["lanes"]-(1.38 if heavy else 1.09)
    span = min(12.4,net.m[end]*.47)
    neighbors = net.index.query(sh.Point(tip),predicate="dwithin",distance=half+38.)
    rows = net.start[neighbors]
    far = (net.sid[neighbors]!=road) | (abs(net.m[rows]-net.m[node])>span+8.)
    neighbors = neighbors[far]
    rows = net.start[neighbors]
    near = (np.maximum(net.y[rows],net.y[rows+1])>level-6.) & (np.minimum(net.y[rows],net.y[rows+1])<level+8.)
    neighbors = neighbors[near]
    rows = rows[near]
    # 路肩收窄后，本幅和相邻车流的中心都会移动。以实际车道侧缘计算可放墙的宽度。
    other_width = np.minimum(widths[rows], widths[rows+1])
    other_lanes = np.asarray([net.roads[i]["lanes"] for i in net.sid[neighbors]])
    margins = other_width - np.clip(other_width/other_lanes-1.34, .04, .64)
    lines = sh.linestrings(np.stack([centers[rows], centers[rows+1]], axis=1))
    lane_space = sh.buffer(lines, margins, cap_style="flat")
    rail = net.rails[net.rail_tree.query_ball_point(tip,span+half+15.)]
    for reach in (span,span*.62,span*.34,min(2.35,span),min(1.16,span)):
        if reach<1.:
            continue
        at = net.m[node]-entry.side*reach
        marks = net.m[start:end+1]
        high = np.interp(at,marks,net.y[start:end+1])
        first = tip-axis*reach
        if abs(level-high)>.175*reach:
            continue
        sample = np.linspace(net.m[node],at,7)
        route = np.column_stack([np.interp(sample,marks,v[start:end+1]) for v in centers.T])
        shoulder = (route-tip)@normal
        left = max(half-.9,half-unused-shoulder.min()+.105)
        right = max(half-.9,half-unused+shoulder.max()+.105)
        height = 4.93 if not entry.covered else 3.94
        # 在门洞轴线的垂直方向裁出可用区间。只对穿入车流的部分收紧，不把
        # 隔着一层桥板或仅在相邻平交面上共享材质的三角形误判成另一条横街。
        line = sh.LineString([first-axis*.23,tip+axis*.29])
        band = sh.buffer(line,half+.39,cap_style="flat")
        lane = sh.intersection(lane_space,band)
        xy,ids = sh.get_coordinates(lane,return_index=True)
        low_side,high_side = -half-.31,half+.31
        if len(xy):
            ratio,_ = net.along(neighbors[ids],xy)
            center = level+(high-level)*np.clip((tip-xy)@axis/reach,0.,1.)
            gap = net.projected_height(neighbors[ids],ratio)-center
            other = (gap>-1.8)&(gap<3.86)
            across = (xy-tip)@normal
            a,b = np.full(len(rows),np.inf),np.full(len(rows),-np.inf)
            np.minimum.at(a,ids[other],across[other])
            np.maximum.at(b,ids[other],across[other])
            if np.any((a<right+.25)&(b>-left-.25)):
                continue
            low_side = max(low_side,b[b<0.].max(initial=-np.inf))
            high_side = min(high_side,a[a>0.].min(initial=np.inf))
            height = min(height,float(np.min(gap[gap>=3.86],initial=100.))-1.43)
        if height<(3.83 if heavy or not entry.covered else 3.25):
            continue
        needed_left, needed_right = left, right
        left = min(half+.015,-low_side-.25)
        right = min(half+.015,high_side-.25)
        width = (left+right)*.5
        shift = normal*((right-left)*.5)
        footprint = sh.buffer(sh.LineString([first+shift,tip+shift]),width+.235,cap_style="flat")
        if any(footprint.intersects(other) for other in occupied):
            # 相邻两孔的标准翼墙重合时，按车宽及弯道偏移复核可收窄的范围。
            if needed_left > left or needed_right > right:
                continue
            width = (needed_left + needed_right) * .5
            shift = normal * ((needed_right - needed_left) * .5)
            footprint = sh.buffer(sh.LineString([first+shift,tip+shift]),width+.235,cap_style="flat")
            if any(footprint.intersects(other) for other in occupied):
                continue
        if len(rail):
            close = sh.distance(footprint,sh.points(rail[:,[0,2]]))<np.maximum(2.6,rail[:,3]*.73)
            if np.any(close & (rail[:,1]>min(level,high)-8.) & (rail[:,1]<max(level,high)+height+2.42)):
                continue
        if len(net.avenue):
            offset,road_y,_ = net.boulevard.borders(route)
            if np.any((offset<half+.67)&(road_y>min(level,high)-6.)&(road_y<max(level,high)+height+1.9)):
                continue
        occupied.append(footprint)
        origin = first+shift
        inside = tip+shift
        values = [origin[0],high,origin[1],inside[0],level,inside[1],width,height]
        return [int(road),int(entry.side),-1,0,*np.rint(np.asarray(values)*1000.).astype(int).tolist()]


def paired_cover(net, first, second, occupied):
    """两条洞口过近时，按两幅道路的共同外缘架一跨洞门，分隔带内不放柱。"""
    pair = [first,second]
    nodes = np.array([s.node for s in pair])
    roads = net.owner[nodes]
    tips = net.xy[nodes]
    if np.ptp(net.y[nodes])>.82 or np.linalg.norm(tips[0]-tips[1])>net.half[nodes].sum()+1.:
        return
    direction = np.stack([s.side*net.dir[s.segment] for s in pair])
    if direction[0]@direction[1]<.988:
        return
    axis = direction.mean(axis=0)
    axis /= np.linalg.norm(axis)
    center = tips.mean(axis=0)
    offset = (tips-center)@axis
    if np.ptp(offset)>2.1:
        return
    end_point = center+axis*(offset.max()+.13)
    floor = net.y[nodes].min()-.07
    for reach in (12.6,8.4,4.2):
        if np.any(net.m[net.tail[roads]]<reach+1.55):
            continue
        approaches = []
        for item,road in zip(pair,roads):
            idx = slice(net.head[road],net.tail[road]+1)
            distance = net.m[item.node]-item.side*np.linspace(0.,reach,9)
            approaches.append(np.column_stack([np.interp(distance,net.m[idx],value[idx])
                                               for value in (net.xy[:,0],net.xy[:,1],net.y)]))
        samples = np.stack(approaches)
        near = samples[:,-1,:2].mean(axis=0)
        open_y = samples[:,-1,2].min()-.07
        inside = end_point.copy()
        span = np.linalg.norm(inside-near)
        if span<3. or abs(open_y-floor)>.18*span:
            continue
        along = (inside-near)/span
        normal = np.array([along[1],-along[0]])
        # 同茂隧道等两幅路宽度不同。沿路缘外包线定中心，避免从较窄幅多伸出半幅门楣。
        across = (samples[:,:,:2]-near) @ normal
        low = (across-net.half[nodes,None]).min()
        high = (across+net.half[nodes,None]).max()
        shift = normal*((low+high)*.5)
        width = (high-low)*.5+.16
        near += shift
        inside += shift
        t = np.clip((samples[:,:,:2]-near)@along/span,0.,1.)
        rise = samples[:,:,2]-(open_y+(floor-open_y)*t)
        height = 4.71+rise.max()
        if height>6.04 or np.min(rise)<-.53:
            continue
        envelope = sh.buffer(sh.LineString([near,inside]),width+.52,cap_style="flat")
        if any(envelope.intersects(o) for o in occupied):
            continue
        # 只允许这两幅来路进入洞内。对同一条折线绕回来的第三段照常核查。
        neighbors = net.index.query(envelope,predicate="dwithin",distance=16.)
        segment = net.start[neighbors]
        own = np.zeros(len(segment),bool)
        for n in nodes:
            own |= (net.owner[segment]==net.owner[n]) & (abs(net.m[segment]-net.m[n])<reach+10.)
        active = (~own) & (sh.distance(net.lines[neighbors],envelope)<net.half[segment]+.25)
        active &= np.maximum(net.y[segment],net.y[segment+1])>min(floor,open_y)-5.9
        active &= np.minimum(net.y[segment],net.y[segment+1])<max(floor,open_y)+height+1.69
        if np.any(active):
            continue
        close = net.rail_tree.query_ball_point((near+inside)*.5,span+width+13.)
        if close:
            track = net.rails[close]
            contact = sh.distance(envelope,sh.points(track[:,[0,2]]))<track[:,3]+1.2
            if np.any(contact&(track[:,1]>min(floor,open_y)-7.5)&(track[:,1]<max(floor,open_y)+height+2.6)):
                continue
        if len(net.avenue):
            gap,level,_ = net.boulevard.borders(np.linspace(near,inside,12))
            if np.any((gap<width+1.)&(level>min(floor,open_y)-6.)&(level<max(floor,open_y)+height+2.)):
                continue
        occupied.append(envelope)
        row = np.rint(np.array([near[0],open_y,near[1],inside[0],floor,inside[1],width,height])*1000.)
        return [int(roads[0]),int(first.side),int(roads[1]),int(second.side),*row.astype(int).tolist()]


def tunnel_entrances(net, ends, mask, paving, obstacles, skip):
    models = []
    sheltered = []
    waiting = []
    occupied = []
    shared = []
    lanes = obstacles.lanes
    # 与浏览器 roadPose 使用同一条收窄后的车道轴线。
    centers = net.xy+net.normal*((net.trim[:,0]-net.trim[:,1])*.5)[:,None]
    widths = net.half-net.trim.sum(axis=1)*.5

    def paired_entrances(entries):
        used = set()
        for i, first in enumerate(entries):
            if first.node in used:
                continue
            for second in entries[i+1:]:
                if second.node in used:
                    continue
                row = paired_cover(net, first, second, occupied)
                if row is None:
                    continue
                shared.append(row)
                used.update((first.node, second.node))
                for entry in (first, second):
                    road = net.owner[entry.node]
                    group = slice(net.head[road], net.tail[road]+1)
                    mask[group][abs(net.m[group]-net.m[entry.node]) < 19.] |= skip
                break
        return used

    # 分幅主路收窄中央路肩后，单幅洞门有可能刚好放得下，另一幅却会被它的柱脚挡住。
    # 先按两幅路原有外缘核对共用门楣，净空不足时再分别寻找可用洞口。
    divided = [p for p in ends.portal if net.trim[p.node, 0] > .01 and net.roads[net.owner[p.node]]["one"]]
    reserved = paired_entrances(divided)
    for portal in ends.portal:
        node = portal.node
        if node in reserved:
            continue
        road = int(net.owner[node])
        first,last = net.head[road],net.tail[road]
        at = centers[node]
        level = net.y[node]
        half = widths[node]
        sill = 3.94 if portal.covered else 4.93
        length = min(13.5,net.m[last]*.58)
        axis = portal.coords
        route = np.r_[0.,np.cumsum(norm(np.diff(axis,axis=0)))]
        limit = min(10.,route[-1]*.45)
        approach = portal.side*net.dir[portal.segment]
        # 接近路口时看实际的车道占用，不只看合并后某个路面三角形的归属。
        neighbors = net.index.query(sh.Point(at),predicate="dwithin",distance=half+36.)
        # 同一条折线也可能绕街区一周返回洞口的另一幅道路（例如汇贤路）。
        own = net.sid[neighbors]==road
        distant = abs(net.m[net.start[neighbors]]-net.m[node])>24.
        neighbors = neighbors[~own | distant]
        p = net.start[neighbors]
        close = (np.maximum(net.y[p],net.y[p+1])>level-3.85) & (np.minimum(net.y[p],net.y[p+1])<level+3.45)
        neighbors = neighbors[close]
        p = net.start[neighbors]
        others = sh.linestrings(np.stack((centers[p],centers[p+1]),axis=1))
        edge = np.maximum(widths[p],widths[p+1])-.24
        lanes_per_road = net.roads[road]["lanes"]
        vehicle = 1.41 if net.rank[node]>=2 and net.m[last]>=125. else 1.13
        shoulder = max(0.,half/lanes_per_road-vehicle)
        found = None
        obstruction = "短接线"

        def candidate(length,forward):
            if forward:
                # 洞内原始折线不一定笔直。只在第一跨之内插值，绝不穿到另一侧洞外。
                other = np.array([np.interp(length,route,axis[:,k]) for k in (0,1)])
                decline = np.clip(portal.side*np.diff(net.y[net.start[portal.segment]:net.start[portal.segment]+2])[0]
                                  /max(.01,net.len[portal.segment]),-.095,.035)
                return at,other,level,level+decline*length
            meter = net.m[node]-portal.side*length
            end = min(last,max(first+1,first+np.searchsorted(net.m[first:last+1],meter)))
            t = (meter-net.m[end-1])/max(.001,net.m[end]-net.m[end-1])
            other = centers[end-1]*(1.-t)+centers[end]*t
            altitude = net.y[end-1]*(1.-t)+net.y[end]*t
            return other,at,altitude,level

        options = [(length,False),(length*.63,False),(limit,True),
                   (length*.31,False),(limit*.44,True),(min(length,1.64),False),
                   (min(1.46,limit),True)]
        for reach,forward,compact in [(a,b,c) for c in (False,True) for a,b in options]:
            if reach<.76:
                continue
            open_end,inside,high,low = candidate(reach,forward)
            delta = inside-open_end
            run = np.linalg.norm(delta)
            if run<.7 or delta@approach<run*.93 or abs(high-low)>.193*run:
                continue
            street = sh.LineString([open_end,inside])
            # 按车辆实际通过的弯道矢高收紧可用路肩。直翼墙不可以切进内弯的车道。
            lateral = np.array([delta[1],-delta[0]])/run
            bend = 0.
            if not forward:
                meters = net.m[first:last+1]
                use = np.abs(meters-net.m[node])<reach
                bend = np.max(np.abs((centers[first:last+1][use]-open_end)@lateral),initial=0.)
                if bend>shoulder-.071:
                    obstruction = "弯道"
                    continue
            # 并排隧道只共用一条中间分隔带。在双洞一侧先尽量用窄翼墙，
            # 不会因为第一幅提前占掉整条隔离带就把另一幅画成裸断面。
            wide = sh.buffer(street,half+.56,cap_style="flat")
            paired = any(wide.distance(o)<1.02 for o in occupied)
            tight = compact or paired or half<net.half[node] or any(m.node!=node and
                                  np.linalg.norm(net.xy[m.node]-at)<net.half[m.node]+half+1.48
                                  for m in ends.portal)
            inset = min(.51,max(0.,shoulder-bend-.157)) if tight else 0.
            if tight:
                envelope = sh.buffer(street,half+.274-inset,cap_style="flat")
                if any(envelope.intersects(o) for o in occupied):
                    obstruction = "相邻洞门"
                    continue
            else:
                envelope = wide
            # 考虑门额和反光条沿坡向的外伸。分属另一条街的车道即使在同一片
            # 路口三角网下，也不能被这座洞门的侧墙或末端截断。
            if len(others):
                overlap = sh.distance(others,envelope)
                if np.any(overlap<edge):
                    obstruction = "街道交汇"
                    continue
            choices = lanes.query(envelope,predicate="intersects")
            other = choices[net.sid[paving.owner[choices]]!=road]
            head = sill
            if len(other):
                contact = sh.intersection(lanes.geometries[other],envelope)
                # 共边接触、路口边缘擦过与真正的上跨分别判定。按三角面的交点量净空。
                keep = sh.area(contact)>.018
                points,owner = sh.get_coordinates(contact[keep],return_index=True)
                if len(points):
                    height = heights_at(paving.faces[other[keep][owner]],points)
                    t = np.clip((points-open_end)@delta/(run*run),0.,1.)
                    gap = height-(high+(low-high)*t)
                    if np.any((gap>-1.2)&(gap<3.36)):
                        obstruction = "路口"
                        continue
                    head = min(head,float(np.min(gap[gap>=3.36],initial=100.))-1.55)
            if forward and len(choices):
                own = choices[net.sid[paving.owner[choices]]==road]
                if len(own) and sh.area(sh.intersection(lanes.geometries[own],envelope)).sum()>1.5:
                    obstruction = "弯道"
                    continue
            close = net.rail_tree.query_ball_point((open_end+inside)*.5,run+half+13.)
            if close:
                tracks = net.rails[close]
                horizontal = sh.distance(street,sh.points(tracks[:,[0,2]]))
                crossing = horizontal < half+np.minimum(tracks[:,3],5.2)+.79
                gaps = tracks[:,1]-max(high,low)
                if np.any(crossing&(gaps>=-7.5)&(gaps<4.)):
                    obstruction = "轨道"
                    continue
                head = min(head,float(gaps[crossing&(gaps>0.)].min(initial=100.))-2.49)
            if len(net.avenue):
                offsets,levels,_ = net.boulevard.borders(np.linspace(open_end,inside,9))
                relative = levels-np.linspace(high,low,9)
                if np.any((offsets<half+.54)&(relative>-5.7)&(relative<sill+1.54)):
                    obstruction = "电车大道"
                    continue
            minimum = 3.83 if vehicle>1.3 or not portal.covered else 3.08
            if head < minimum:
                obstruction = "已有上盖"
                continue
            inset += net.half[node]-half
            tag = int(portal.covered) | (2+4*int(np.floor(inset*1000.)) if tight else 0)
            found = [road,int(portal.side),round(reach*100),int(np.floor(head*100)),tag]
            if forward:
                found.extend([round(inside[0]*1000),round(low*1000),round(inside[1]*1000)])
            occupied.append(envelope)
            break
        if found is None:
            sheltered.append([road,int(portal.side),int(portal.way),obstruction])
            waiting.append(portal)
            continue
        models.append(found)
        meters = net.m[first:last+1]
        extent = 0. if len(found)>5 else found[2]*.01
        mask[first:last+1][abs(meters-net.m[node])<extent+6.] |= skip
    paired = paired_entrances(waiting)
    joined = {i for i, entry in enumerate(waiting) if entry.node in paired}
    for k,item in enumerate(waiting):
        if k in joined:
            continue
        row = one_lane_mouth(net, item, paving, lanes, occupied)
        if row is None:
            row = recessed_cover(net,item,occupied,centers,widths)
        if row is None:
            continue
        shared.append(row)
        joined.add(k)
        road = net.owner[item.node]
        group = slice(net.head[road],net.tail[road]+1)
        mask[group][abs(net.m[group]-net.m[item.node])<19.] |= skip
    return models,shared,[item for k,item in enumerate(sheltered) if k not in joined]
