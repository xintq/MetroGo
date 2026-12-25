"""以道路拓扑为准校平各入口。保留真实断头路，给可见末端添加尽头标志。"""
import gzip
import sys
import numpy as np
import orjson
from shapely import linestrings, STRtree, points, distance
from relief import DEST
from tilelist import outdoor


def road_table(roads):
    samples = [np.array(way['points']).reshape(-1,5) for way in roads]
    strips = []
    for i, p in enumerate(samples):
        strips.append(np.column_stack([p[:-1,0], p[:-1,2], p[1:,0], p[1:,2],
                                       p[:-1,1],p[1:,1], np.full(len(p)-1, i),
                                       np.arange(len(p)-1)]))
    rows = np.vstack(strips)
    geom = linestrings(rows[:,:4].reshape(-1,2,2))
    return samples, rows, geom, STRtree(geom)


def endpoint(index, p, source, table, geo, tree):
    x,y,z = p[:3]
    point = points(x,z)
    near = tree.query(point, predicate='dwithin',distance=770)
    near = near[table[near,6]!=index]
    if not len(near):
        return None
    d = distance(geo[near], point)
    a = table[near,:2]
    stride = table[near,2:4]-a
    t = np.clip(np.sum(([x,z]-a)*stride,axis=1)/np.maximum(1,np.sum(stride**2,axis=1)),0,1)
    levels = table[near,4]+t*(table[near,5]-table[near,4])
    dz = np.abs(levels-y)
    best = np.argmin(d+np.minimum(dz,180)*.81)
    edge = table[near[best]]
    neighbor = source[edge[6]]
    connected = d[best] < neighbor['width']*50 + 25
    # 不将上下层交叉的高架和地面道路强行拉到一起。
    if not connected or (dz[best]>316 and d[best]>20):
        return None
    return (int(edge[6]), int(edge[7]), float(t[best]), float(levels[best]))


def solve(roads):
    samples, table, geo, tree = road_table(roads)
    linked = 0
    ends = 0
    join = []
    for idx, p in enumerate(samples):
        for j in [0,-1]:
            if np.linalg.norm(p[0,:3]-p[-1,:3])<10:
                continue
            target = endpoint(idx,p[j],roads,table,geo,tree)
            if target is None:
                # 4 为沿线末端，用于路肩收口、尽头反光桩或转弯区。
                p[j,4] |= 4
                ends+=1
                continue
            other, a, t, _ = target
            join.append((idx,j,other,a,t))
            if roads[other]['name'] != roads[idx]['name'] or roads[other]['one'] != roads[idx]['one']:
                length = samples[other][:,3]
                center = length[a]*(1-t)+length[a+1]*t
                samples[other][np.abs(length-center)<690,4] |= 1
            linked+=1
    # 当多条路在同一节点相交，先将支路接到主路，再以共同高程消除两端的台阶。
    for _ in range(7):
        for idx,j,other,k,t in join:
            own = samples[idx]
            neighbor = samples[other]
            target = neighbor[k,1]*(1.-t)+neighbor[k+1,1]*t
            diff = target-own[j,1]
            if abs(diff)<1.9:
                continue
            if roads[idx]['rank'] > roads[other]['rank'] and k>0 and k+1<len(neighbor)-1:
                continue
            rate = .73 if roads[idx]['rank']<roads[other]['rank'] else .55
            distance_to_node = np.abs(own[:,3]-own[j,3])
            influence = 1.-np.minimum(1.,distance_to_node/max(1400.,abs(diff)*22))
            own[:,1]+=np.rint(diff*rate*influence*influence*(3-2*influence)).astype(int)
    for way,p in zip(roads,samples):
        way['points']=p.ravel().tolist()
    return linked,ends


def run(name):
    file_name=DEST/'scenes'/(name+'.gz')
    data=orjson.loads(gzip.decompress(file_name.read_bytes()))
    linked,ends=solve(data['roads'])
    temp=file_name.with_suffix('.next')
    temp.write_bytes(gzip.compress(orjson.dumps(data),compresslevel=5,mtime=0))
    temp.replace(file_name)
    print(name,'衔接点',linked,'独立路端与数据边界',ends,flush=True)


if __name__=='__main__':
    for line in sys.argv[1:] or outdoor:
        run(line)
