"""沿重采样的中心线回查 OSM 原始桥层。区分同层合流、跨街桥、两层及以上的立交。"""
from functools import lru_cache

import numpy as np
import shapely as sh

from sources import read,WALK
from yuao import YUAO


@lru_cache(maxsize=1)
def source_index(folder, city):
    rows = []
    coords = []
    for way,tags,vertices in read(folder/(city+".gz")):
        if tags["highway"] in WALK or tags.get("tunnel") in ("yes","1","building_passage"):
            continue
        bridge = tags.get("bridge","no") not in ("no","0")
        try:
            order = int(tags.get("layer",1 if bridge else 0))
        except ValueError:
            order = int(bridge)
        if len(vertices)<2:
            continue
        rows.append((way,tags.get("name",""),order,bridge,"layer" in tags))
        coords.append(np.asarray(vertices)*.01)
    sizes = [len(c) for c in coords]
    points = np.vstack(coords)
    owner = np.repeat(np.arange(len(rows)),sizes)
    first = np.flatnonzero(owner[1:]==owner[:-1])
    index = sh.STRtree(sh.linestrings(np.stack((points[first],points[first+1]),axis=1)))
    return index,rows,owner[first],coords


def match(net,segments):
    """与原线段的起、中、终点分别求距。仅用中点会误选横交的另一条桥。"""
    tree,rows,owner,coords = source_index(net.survey,net.line[:2])
    points = np.stack((net.a[segments],net.b[segments]),axis=1)+net.offset
    center = sh.points(points.mean(axis=1))
    i,j = tree.query(center,predicate="dwithin",distance=7.5)
    ways = owner[j]
    target = tree.geometries[j]
    distance = sh.distance(center[i],target)
    ends = sh.distance(sh.points(points[i]),target[:,None])
    mismatch = np.array([net.roads[net.sid[segments[pos]]]["name"]!=rows[way][1] for pos,way in zip(i,ways)],float)
    viaduct = np.array([rows[w][3] for w in ways])
    vertical = net.bridge[net.start[segments[i]]]!=viaduct
    score = distance+ends.sum(axis=1)*.52+1.6*vertical+.65*mismatch
    best = np.full(len(segments),np.inf)
    np.minimum.at(best,i,score)
    ids = np.full(len(segments),-1,int)
    use = (score==best[i])&(score<7.9)&(distance<3.8)
    ids[i[use]] = ways[use]
    return ids,rows,coords


def bridges(net, cross):
    a,b = cross.first,cross.second
    bridge = net.bridge[net.start]
    ids = np.flatnonzero(cross.crossing & ~cross.joined & (bridge[a]|bridge[b]) & (net.sid[a]!=net.sid[b]))
    if not len(ids):
        return []
    indices,rows,coords = match(net,np.r_[a[ids],b[ids]])
    first,second = np.split(indices,2)
    records = []
    for k,i,j in zip(ids,first,second):
        if i<0 or j<0 or i==j:
            continue
        one,two = rows[i],rows[j]
        if not (one[3] or two[3]):
            continue
        # 原始中心线在附近确实相交，且没有共同的 OSM 节点，才按独立桥孔处理。
        point = sh.get_coordinates(sh.intersection(net.lines[a[k]],net.lines[b[k]]))[0]+net.offset
        joint = sh.intersection(sh.LineString(coords[i]),sh.LineString(coords[j]))
        if joint.is_empty:
            continue
        common = set(map(tuple,coords[i])) & set(map(tuple,coords[j]))
        separate = [p for p in sh.get_coordinates(joint) if tuple(p) not in common]
        if not any(np.linalg.norm(point-p)<6. for p in separate):
            continue
        direction = int(np.sign(one[2]-two[2]))
        records.append((int(k),int(cross.group[k]),direction,one[0],two[0],one[2],two[2]))
    return records


@lru_cache(maxsize=1)
def source_nodes(folder, city):
    """坐标只用来回查局部道路，最终以原图的节点编号确认连通性。"""
    return dict(read(folder / (city + ".nodes.gz")))


def shared_crossings(net, cross):
    """有些同层道路来自不同批次的高程采样。两侧各自匹配原线，复核真实的共用路口。"""
    a, b = cross.first, cross.second
    separate = cross.separated.copy()
    # 黄花园大桥南侧两条匝道的参考高程在放样前已与桥面接顺，仍要逐个验证合流。
    if net.line in ("cq2", "cq10"):
        main, ramps = (369, (846, 856)) if net.line == "cq2" else (4, (594, 605))
        separate |= (net.sid[b] == main) & np.isin(net.sid[a], ramps)
    # 四新路两幅路提前放样后也应以原图共点复验，不能因标高已经相近就跳过。
    merge = np.zeros(len(a),bool)
    if net.line in YUAO:
        junction = YUAO[net.line]
        merge = (net.sid[a] == junction.avenue) & (net.sid[b] == junction.ramp)
    test = ((separate & ~cross.joined) | merge) & ~cross.measured & (net.sid[a] != net.sid[b])
    ids = np.flatnonzero(test & (cross.crossing | cross.cores | cross.intersection))
    if not len(ids):
        return []

    nodes = source_nodes(net.survey, net.line[:2])
    unique, local = np.unique(np.r_[a[ids], b[ids]], return_inverse=True)
    records, labels, points = match(net, unique)
    left, right = np.split(records[local], 2)
    selected = {}
    for k, i, j in zip(ids, left, right):
        if i < 0 or j < 0 or i == j:
            continue
        one, two = labels[i], labels[j]
        # 盘旋引桥可能在真正的桥头旁又跨回地面道路。明确的上下桥层保留原分层。
        if (one[3] or two[3]) and (not (one[3] and two[3]) or one[2] != two[2]):
            continue
        roads = [int(net.sid[a[k]]), int(net.sid[b[k]])]
        if one[1] != net.roads[roads[0]]["name"] or two[1] != net.roads[roads[1]]["name"]:
            continue
        chain = nodes[one[0]]
        for node in sorted(set(chain).intersection(nodes[two[0]])):
            original = points[i][chain.index(node)] - net.offset
            segments = np.array([a[k], b[k]])
            _, projected = net.along(segments, original[None, :])
            error = np.linalg.norm(projected - original, axis=1).max()
            group = int(cross.group[k])
            if error > 2.0 or (group in selected and selected[group]["drift"] <= error):
                continue
            selected[group] = dict(
                group=group, node=node, ways=[one[0], two[0]], roads=roads,
                segments=segments.tolist(), xy=original.round(3).tolist(), drift=float(error),
            )
    return list(selected.values())
