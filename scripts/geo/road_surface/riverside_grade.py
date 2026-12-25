"""重庆牛角沱短明洞的纵横坡。三套地图各有自己的道路索引和高程基准。"""

import numpy as np
import shapely as sh

from streets import norm


def passages(net):
    """以已接通的两条 OSM 道路定位洞身和上下游的引道。"""
    ways = {176512371, 176512373}
    if net.line not in ("cq2", "cq3", "cq10"):
        return np.empty(0, dtype=int)
    roads = []
    for number, record in enumerate(net.roads):
        if not record.get("through"):
            continue
        chain = [number, *record["through"]]
        for j, index in enumerate(chain):
            way = net.roads[index].get("underpass")
            if way not in ways:
                continue
            if j == 0 or j + 1 == len(chain):
                raise ValueError(f"{net.line} 明洞 {way} 缺少连续引道")
            approaches = chain[j - 1 : j + 2]
            if any(net.roads[k]["name"] != "嘉陵江滨江路" for k in approaches):
                raise ValueError(f"{net.line} 明洞 {way} 接线已改变")
            ways.remove(way)
            roads.extend(approaches)
    if ways:
        raise ValueError(f"{net.line} 缺少滨江路明洞 {sorted(ways)}")
    return np.flatnonzero(np.isin(net.sid, roads))


def controls(net, mesh, paving):
    """用车行道中心与铺装三角形的实际投影距离选面，剔除另一层的桥面。"""
    selected = passages(net)
    if not len(selected):
        return selected, selected, selected
    rows = net.start[selected]
    i, j = paving.extent().query(net.lines[selected], predicate="dwithin", distance=6.0)
    section = selected[i]
    active = mesh.component[section] == mesh.component[paving.owner[j]]
    i, j = section[active], j[active]
    triangles = sh.polygons(paving.faces[j][:, :, [0, 2]])
    distance = sh.distance(net.lines[i], triangles)
    keep = (distance < net.half[net.start[i]] * 0.76) & (paving.area[j] > 1.0e-5)
    i, j = i[keep], j[keep]
    a, b = net.start[i], net.start[i] + 1
    gap = paving.faces[j, :, 1].mean(axis=1) - 0.5 * (net.y[a] + net.y[b])
    use = abs(gap) < 3.15
    if not np.array_equal(np.unique(i[use]), selected):
        raise ValueError(f"{net.line} 明洞接坡有未命中铺装的路段")
    return rows, i[use], j[use]


def constrain(net, faces, limit, dx, dz, refs):
    """中心与表面均预留取整余量，兼顾 7% 目标纵坡和斜交时车辆的横坡。"""
    row, i, j = refs
    if not len(row):
        return
    lengths = norm(net.xy[row + 1] - net.xy[row])
    limit(np.column_stack([row, row + 1]), [1.0, -1.0], lengths * 0.0686, 10000.0, True)
    along = net.dir[i, :1] * dx[j] + net.dir[i, 1:] * dz[j]
    across = net.dir[i, 1:] * dx[j] - net.dir[i, :1] * dz[j]
    limit(faces[j], along, 0.0675, 45000.0, True)
    limit(faces[j], across, 0.04, 1300.0, True)
    limit(faces[j], across, 0.081, 11300.0, True)
