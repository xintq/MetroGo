"""道路编号切换处的直行接缝。坡度带方向，折线的录入方向与实际行驶方向可能相反。"""

import numpy as np


def paired_ends(xy, y, start, owner, oneway):
    """配对同层且没有第三支路的直行接缝。保留各侧的路段号和端点号。"""
    if not len(start):
        return tuple(np.empty(0, int) for _ in range(5))
    limits = np.r_[True, np.diff(owner[start]) != 0, True]
    first = np.flatnonzero(limits[:-1])
    last = np.flatnonzero(limits[1:])
    segments = np.r_[first, last]
    direction = np.repeat([1, -1], len(first))
    ends = start[segments] + (direction == -1)
    # 原图 X/Z 单位为厘米。面积相交、中心位置不同的两幅路仍由路口三角网处理。
    key = np.rint(xy[ends] * 100).astype(np.int64)
    _, group, count = np.unique(key, axis=0, return_inverse=True, return_counts=True)
    order = np.argsort(group, kind="stable")
    a, b = order[count[group[order]] == 2].reshape(-1, 2).T
    vectors = xy[ends + direction] - xy[ends]
    length = np.linalg.norm(vectors, axis=1)
    sign = direction[a] * direction[b]
    keep = (length[a] >= 1.0) & (length[b] >= 1.0) & (abs(y[ends[a]] - y[ends[b]]) < 0.05)
    roads = owner[ends]
    keep &= roads[a] != roads[b]
    keep &= (sign < 0) | ~(oneway[roads[a]] & oneway[roads[b]])
    # 转角小于约 20 度才视为同向直行。两侧都是起点或终点时，纵坡应先反向再比较。
    keep &= (vectors[a] * vectors[b]).sum(axis=1) <= -0.94 * length[a] * length[b]
    return segments[a[keep]], segments[b[keep]], sign[keep], ends[a[keep]], ends[b[keep]]


def continuations(xy, y, start, owner, oneway):
    return paired_ends(xy, y, start, owner, oneway)[:3]


def approaches(net, mesh):
    one_way = np.asarray([bool(road.get("one")) for road in net.roads])
    first, second, sign = continuations(net.xy, net.y, net.start, net.owner, one_way)
    active = ~mesh.omitted[first] & ~mesh.omitted[second]
    return first[active], second[active], sign[active]
