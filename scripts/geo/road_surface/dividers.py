"""匝道和主路并排时，在投影重叠的内侧缩减路肩，留出分隔带，不移动轨道和远侧路缘。"""
import numpy as np
from streets import align,dot,norm,StreetMap
from yuao import YUAO


def opposing_strips(net, crossings):
    """找出同一条分幅干道上因默认路宽而重叠的两幅路，排除匝道口、折返和层间投影。"""
    labels = np.asarray([r["name"] or r["ref"] or "" for r in net.roads])
    divided = np.asarray([
        bool(r["one"] and r["lanes"] >= 2 and r["rank"] >= 2 and not r["dirt"]
             and not any(r.get(k) for k in ("bridge", "waterBridge", "transitions", "underpass", "through")))
        for r in net.roads
    ])
    i, j = crossings.first, crossings.second
    a, b = net.sid[i], net.sid[j]
    same = divided[a] & divided[b] & (a != b) & (labels[a] != "") & (labels[a] == labels[b])
    # 只有对向且彼此位于左手侧的两幅地面道路才能收窄中央路肩。
    candidates = same & ~crossings.separated & ~crossings.intersection & ~crossings.source_join
    candidates &= ~net.high[i] & ~net.high[j] & (dot(net.dir[i], net.dir[j]) < -.986)
    candidates &= np.abs(crossings.gap()) < 1.15
    ids = np.flatnonzero(candidates)
    start = net.start[i[ids]]
    other = net.start[j[ids]]
    middle = (net.xy[start] + net.xy[start + 1]) * .5
    _, projected = net.along(j[ids], middle)
    offset = projected - middle
    left = -dot(offset, net.normal[start])
    right = dot(offset, net.normal[other])
    width = net.half[start] + net.half[other]
    inside = (np.minimum(left, right) > .52 * width) & (norm(offset) - left < .5)
    # 短暂相碰的喇叭口仍共用交叉口。连续平行的段落才恢复成各自独立的车道。
    group = crossings.group
    spans = np.zeros(group.max() + 1)
    sections = np.unique(np.column_stack((group[ids[inside]], i[ids[inside]])), axis=0)
    np.add.at(spans, sections[:, 0], net.len[sections[:, 1]])
    result = np.zeros(len(group), bool)
    result[ids[inside]] = True
    return result & (spans[group] >= 22.)


def shape_dividers(net: StreetMap,crossings):
    i,j = crossings.first,crossings.second
    group = crossings.group
    level = np.abs(crossings.gap())
    maximum = np.zeros(group.max()+1)
    minimum = np.full(len(maximum),np.inf)
    np.maximum.at(maximum,group,level)
    np.minimum.at(minimum,group,level)
    # 同一分岔两臂共用开口。桥侧平行车道在分层前已有足够宽度时，优先保留各自的横坡。
    diverging = crossings.joined & (np.abs(crossings.original)>1.4) & (crossings.angle<.24)
    eligible = ((maximum[group]>1.35) & (minimum[group]<5.18) & (level>.38)) | diverging
    # 洞口匝道与地面主路紧邻时二者仍是独立的车行方向。按各自车道数分配
    # 重合的路肩，不让主路从洞门翼墙中穿过去。
    entry = np.zeros(len(net.xy),bool)
    for portal in crossings.ends.portal:
        road = net.owner[portal.node]
        # 同层并排的两孔在原路缘上可以共用外侧翼墙，不压缩其中一股的宽度。
        shared = any(
            other.node!=portal.node and abs(net.y[other.node]-net.y[portal.node])<.82 and
            np.linalg.norm(net.xy[other.node]-net.xy[portal.node])<net.half[other.node]+net.half[portal.node]+1. and
            (net.dir[portal.segment]@net.dir[other.segment])*portal.side*other.side>.988
            for other in crossings.ends.portal
        )
        if shared:
            continue
        rows = slice(net.head[road],net.tail[road]+1)
        entry[rows] |= abs(net.m[rows]-net.m[portal.node])<21.
    near = entry[net.start] | entry[net.start+1]
    paired = (near[i] | near[j]) & (crossings.angle<.19) & ~crossings.intersection
    paired &= ~crossings.separated & (level<3.6)
    paired |= crossings.approach_divider
    eligible |= paired
    opposite = opposing_strips(net, crossings)
    eligible |= opposite
    eligible &= (net.sid[i]!=net.sid[j]) & (crossings.angle<.42)
    drop = np.zeros((len(net.xy),2))
    lanes = np.asarray([r["lanes"] for r in net.roads])
    width = np.asarray([r["width"] for r in net.roads])
    allowance = np.maximum(0.,width-2.67*lanes)
    allowance = np.minimum(width*.275,allowance)
    neighbors = np.unique(net.sid[np.r_[i[paired],j[paired]]])
    door_limit = np.maximum(0.,width-2.97*lanes)
    allowance[neighbors] = np.minimum(allowance[neighbors],door_limit[neighbors])
    for k,r in enumerate(net.roads):
        if r.get("waterBridge") or k in net.spans or r.get("through") or r.get("underpass") or r.get("transitions"):
            allowance[k] = 0.
    # 两个方向分别处理。弯道按道路切线投影，不能拿中心间的直线距离当作侧向间距。
    for a,b in [(i[eligible],j[eligible]),(j[eligible],i[eligible])]:
        for node in (net.start[a],net.start[a]+1):
            t, q = net.along(b,net.xy[node])
            vec = q-net.xy[node]
            horizontal = dot(vec, net.normal[node])
            separation = np.abs(horizontal)
            own = net.half[node]
            other = net.half[net.start[b]]
            required = own+other+.36-separation
            space = allowance[net.sid[a]]
            nearby = allowance[net.sid[b]]
            margin = np.maximum(0.,required)*space/np.maximum(space+nearby,.001)
            take = (separation > .445*(own+other)) & (required < space+nearby+.06)
            take &= (norm(vec)-separation < 1.2) & (space>.01)
            side = (horizontal>0).astype(int)
            np.maximum.at(drop, (node[take],side[take]), np.minimum(margin,space)[take])
    # 两处并行路段的内侧路缘靠近铁路挡墙压顶或洞门翼墙。只收内侧路肩，
    # 车道中心和轮迹一并按剩余宽度重排，外侧路缘和相交支路保留原位。
    if net.line == "cq9":
        assert net.roads[2257]["name"] == "江溉大道"
        near = net.head[2257] + np.arange(46, 65)
        edge = net.rail_tree.query(net.rim[near, 0])[0]
        keep = np.clip(4.90 - edge, 0.0, 1.12)
        drop[near, 0] = np.maximum(drop[near, 0], keep)
    if net.line == "cq3":
        assert net.roads[3164]["name"] == "新溉大道"
        near = net.head[3164] + np.arange(10, 17)
        drop[near, 0] = np.maximum(drop[near, 0], 1.12)
    # 在相邻断面逐渐过渡。减宽只发生在分隔带这一侧，不把同一栋沿街住宅前的外缘一起挤进去。
    for iteration in range(3):
        for i in np.unique(net.owner[drop.max(axis=1)>.001]):
            rows = slice(net.head[i],net.tail[i]+1)
            cost = net.m[rows,None]*.118
            here = drop[rows]
            here[:] = np.maximum.accumulate(here+cost,axis=0)-cost
            here[:] = np.maximum.accumulate((here-cost)[::-1],axis=0)[::-1]+cost
            ratio = np.minimum(1.,allowance[i]/np.maximum(.001,here.sum(axis=1)))
            here *= ratio[:,None]
        # 匝道切到桥面通常另起一条 OSM way。接续位置两条几乎平行的断面必须同宽。
        changed = False
        for join in crossings.ends.joins:
            a = join.node
            b = net.start[join.target]+int(join.along>.5)
            if not (np.any(drop[a]>.001) or np.any(drop[b]>.001)):
                continue
            if np.linalg.norm(net.xy[a]-net.xy[b])>.045 or abs(net.half[a]-net.half[b])>.08:
                continue
            direction = net.normal[a]@net.normal[b]
            if abs(direction)<.975 or min(allowance[net.owner[a]],allowance[net.owner[b]])<.01:
                continue
            view = drop[b] if direction>0 else drop[b,::-1]
            if np.max(abs(drop[a]-view))>.001:
                drop[a] = view[:] = np.maximum(drop[a],view)
                changed = True
        if not changed:
            break
    if net.line in YUAO:
        YUAO[net.line].divider(net,drop)
    drop = np.round(drop,3)
    net.trim = drop
    if not drop.any():
        return
    # 必须从原始中线计算两侧路缘，只在落到铺装网格时舍入一次。
    # 如果从已舍入的旧路缘开始再收窄，斜交洞口会产生两个格点的累计偏移。
    width = (net.half[:, None] - drop) * [-1.0, 1.0]
    net.rim = align(net.xy[:, None] + net.normal[:, None] * width[:, :, None])
    net.set_faces()
