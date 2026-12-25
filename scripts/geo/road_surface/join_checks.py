"""独立对照地图节点与铺装三角形，沿每个入口跨过路缘取样，防止有端点但没有路面。"""
import numpy as np
import shapely as sh

from limits import Limits
from streets import GRID,norm
from profile_fit import ties
from surfaces import heights_at
from continuity import continuous

# 在网格化之前，原中心点可落在端线外最多半个网格的对角线（约 2.76 毫米）。
EDGE_ROUNDING = .5*np.sqrt(2.)/GRID+1.e-7


def align_lanes(net, ends, mesh, paving):
    """原折线中位于合并路口内部的点已不参与放样，但仍影响行车。将它们对齐到所属层的路面。"""
    tree = sh.STRtree(sh.polygons(paving.faces[:,:,[0,2]]))
    control = np.zeros(len(net.xy)+len(mesh.y),bool)
    control[paving.nodes.ravel()] = True
    available = ~control[:len(net.xy)] & net.enabled[net.owner]
    nodes = np.flatnonzero(available)
    segment = net.seg[np.minimum(nodes,net.tail[net.owner[nodes]]-1)]
    target = net.y.copy()
    i, f = tree.query(sh.points(net.xy[nodes]),predicate="dwithin",distance=EDGE_ROUNDING)
    match = mesh.component[paving.owner[f]] == mesh.component[segment[i]]
    i,f = i[match],f[match]
    surface = heights_at(paving.faces[f],net.xy[nodes[i]])
    ordered = np.argsort(abs(net.y[nodes[i]]-surface),kind="stable")[::-1]
    target[nodes[i[ordered]]] = surface[ordered]
    # 只有不再参与铺装的旧中线可以跟随实体表面，路面自身的铁路和桥梁限高保持不变。
    limit = Limits(net.y-available*12.,net.y+available*12.)
    first = net.start
    allowance = np.maximum(.182*net.len, abs(net.y[first+1]-net.y[first]))
    limit.add(first,first+1,-allowance,"center",True)
    a,b,d = ties(net,ends)
    meet = d < .04
    limit.add(a[meet],b[meet],-d[meet]*.12,"links",True)
    # 只有路口内部的参考点可调。实铺路面的边界留在平顺后的原位置。
    flexible = available[first] | available[first+1]
    limit.add(first[flexible], first[flexible]+1, -net.len[flexible]*.172, "paved", True)
    level,_ = limit.evaluate(target)
    assert np.max(abs(level[~available]-net.y[~available]),initial=0.)<.00001
    net.y[available] = np.round(level[available],3)
    return tree


def joins(net, ends, paving, tree):
    starts = np.asarray([link.node for link in ends.joins],int)
    targets = np.asarray([link.target for link in ends.joins],int)
    weights = np.asarray([link.along for link in ends.joins])
    tip = net.xy[starts]
    other = net.a[targets]+weights[:,None]*(net.b[targets]-net.a[targets])
    distance = norm(other-tip)
    steps = np.ceil(distance/.32).astype(int)+1
    first = np.cumsum(steps)-steps
    idx = np.repeat(np.arange(len(steps)),steps)
    t = (np.arange(len(idx))-first[idx])/np.maximum(1,steps[idx]-1)
    xy = tip[idx]+(other-tip)[idx]*t[:,None]
    target_y = net.projected_height(targets,weights)
    level = net.y[starts[idx]] + (target_y[idx]-net.y[starts[idx]])*t
    # 中心线在共边上允许毫米取整误差，不以护栏或三维建筑的接触替代铺装。
    site,face = tree.query(sh.points(xy), predicate="dwithin", distance=EDGE_ROUNDING)
    height = heights_at(paving.faces[face],xy[site])
    order = np.argsort(np.abs(level[site]-height),kind="stable")[::-1]
    result = np.full(len(idx),np.nan)
    result[site[order]] = height[order]
    valid = np.isfinite(result)
    gaps = np.unique(idx[~valid])
    missing = [{"road":int(net.owner[starts[j]]),"other":int(net.sid[targets[j]]),
                "node":int(net.local[starts[j]]),"way":ends.joins[j].ways} for j in gaps]
    steps_y = np.diff(result)
    along = np.diff(idx)==0
    large = along & (abs(steps_y)>.17)
    errors = []
    for k in np.unique(idx[:-1][large]):
        section = slice(first[k],first[k]+steps[k])
        difference = abs(np.diff(result[section]))
        if not len(difference):
            continue
        errors.append(dict(road=int(net.owner[starts[k]]),node=int(net.local[starts[k]]),
                           other=int(net.sid[targets[k]]),gap=round(float(difference.max()),3)))
    cells = np.flatnonzero(~net.enabled[net.owner[starts]])
    assert not len(cells)
    # 地图交点经过折线简化后，支路口与主路中线可相隔数米。再按每个相交
    # 三角形的实际覆盖区间核查这段短接线，避免只查相邻采样点漏掉中间的窄缝。
    spans = np.flatnonzero(distance>EDGE_ROUNDING)
    if len(spans):
        begin = np.column_stack((tip[:,0],net.y[starts],tip[:,1]))
        end = np.column_stack((other[:,0],target_y,other[:,1]))
        short = np.stack((begin[spans],end[spans]),axis=1)
        coverage = continuous(short,spans,np.zeros(len(spans),int),paving,tree)
        for sample in coverage["samples"]:
            key = sample[0]
            sample[:2] = [int(net.owner[starts[key]]),int(net.sid[targets[key]])]
    else:
        coverage = dict(segments=0,pieces=0,missing=0,steps=0,sharp=0,maximum=[0.,0.,0.],samples=[])
    return dict(connections=len(starts),points=len(result),missing=missing,steps=errors,continuous=coverage,
                maxStep=round(float(np.max(abs(steps_y[along & np.isfinite(steps_y)]),initial=0.)),4))


def route_cover(net, mesh, paving, tree):
    """每段中线的两端和中点必须有实体路面，驶入另一地块时仍取同一高度。"""
    selected = np.flatnonzero(~mesh.omitted)
    nodes = np.unique(np.r_[net.start[selected],net.start[selected]+1])
    xyz = np.vstack((net.xy[nodes],(net.a[selected]+net.b[selected])*.5))
    nominal = np.r_[net.y[nodes],net.projected_height(selected,.5)]
    owners = np.r_[nodes,net.start[selected]]
    unresolved = []
    off = 0
    maximum = 0.
    for begin in range(0,len(xyz),36000):
        xy = xyz[begin:begin+36000]
        hint = nominal[begin:begin+36000]
        i,face = tree.query(sh.points(xy),predicate="dwithin",distance=EDGE_ROUNDING)
        y = heights_at(paving.faces[face],xy[i])
        difference = np.full(len(xy),np.inf)
        np.minimum.at(difference,i,abs(y-hint[i]))
        for local in np.flatnonzero(~np.isfinite(difference)):
            node = owners[begin+local]
            unresolved.append([int(net.owner[node]),int(net.local[node]),int(begin+local>=len(nodes))])
        finite = difference[np.isfinite(difference)]
        off += int((finite>1.5).sum())
        maximum = max(maximum,float(np.max(finite,initial=0.)))
    return dict(points=len(xyz),missing=unresolved,profileOffset=off,maxOffset=round(maximum,4))
