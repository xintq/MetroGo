"""同向匝道口的主路虚线。共用路面只绘制一次，不在坡上另贴有深度的标线。"""

import numpy as np
import shapely as sh

from streets import dot, norm

# 逐处核对过的同向双车道支线及三车道主路。沈阳第二处在喇叭口内还跨了一个
# OSM 编号。重庆两处在不同线路图里的编号、地形原点和相邻匝道并不相同。
# 字段依次为道路名、主路连续编号、支路编号、支路接点是否为末尾。
MERGES = {
    "sy3": (
        ("大堤路快速路", (218,), 306, True),
        ("大堤路快速路", (222, 223), 307, False),
    ),
    "cq3": (("红锦大道", (2896,), 715, False),),
    "cqloop": (("红锦大道", (2605,), 1991, False),),
    "cq6": (("通江大道", (2090,), 3308, False),),
    "cq6b": (("通江大道", (8,), 440, False),),
}


def continuous_phase(station, seam, first, last):
    """两端各自对齐原车道线，在合流区平摊不足一个周期的虚线相位差。"""
    period = 11.8
    change = round(seam / period) * period - seam
    fraction = np.clip((station - first) / (last - first), 0.0, 1.0)
    return station + change * fraction


def guide(net, mesh, marks, runs, name, main, branch, joining):
    for row in (*main, branch):
        road = net.roads[row]
        if (
            not road["one"]
            or road["name"] != name
            or road["bridge"]
            or road["rank"] < 3
            or road["lanes"] != (2 if row == branch else 3)
        ):
            raise ValueError(f"{net.line} {name} 的车道布局已变更")
    nodes = np.arange(net.head[main[0]], net.tail[main[0]] + 1)
    seam = None
    if len(main) == 2:
        following = net.head[main[1]]
        if not np.array_equal(net.xy[nodes[-1]], net.xy[following]):
            raise ValueError("合流口主路的两个编号不相接")
        seam = net.m[nodes[-1]]
        nodes = np.r_[nodes, np.arange(following + 1, net.tail[main[1]] + 1)]
    end = net.tail[branch] if joining else net.head[branch]
    joint = nodes[np.argmin(norm(net.xy[nodes] - net.xy[end]))]
    if (
        np.linalg.norm(net.xy[joint] - net.xy[end]) > 0.05
        or net.normal[joint] @ net.normal[end] < 0.97
    ):
        raise ValueError(f"{net.line} {name} 的同向匝道接点已变更")
    owners = net.sid[mesh.owner]
    trunk = np.isin(owners, main)
    ramp = owners == branch
    # 只有这两路共用的部分才沿主路放样。横街、折返回来的另一股车道、其他层
    # 的落点没有相应标签，着色器要求三角形的三个顶点均落在放样区。
    joined = np.any(trunk[mesh.tri], axis=1) & np.any(ramp[mesh.tri], axis=1)
    common = np.unique(mesh.tri[joined])
    common = common[trunk[common] | ramp[common]]
    curve = sh.LineString(net.xy[nodes])
    chainage = np.r_[0.0, np.cumsum(norm(np.diff(net.xy[nodes], axis=0)))]
    shared = sh.line_locate_point(curve, sh.points(mesh.xz[common]))
    if len(shared) == 0 or np.ptp(shared) < 30:
        raise ValueError(f"{net.line} {name} 没有连续的同向合流路面")
    first = max(0.0, shared.min() - 9.0)
    last = min(curve.length, shared.max() + 9.0)
    selected = np.flatnonzero(trunk | ramp)
    distance = sh.line_locate_point(curve, sh.points(mesh.xz[selected]))
    keep = (distance >= first) & (distance <= last)
    selected, distance = selected[keep], distance[keep]
    center = sh.get_coordinates(sh.line_interpolate_point(curve, distance))
    normal = np.column_stack([np.interp(distance, chainage, a) for a in net.normal[nodes].T])
    trim = np.column_stack([np.interp(distance, chainage, a) for a in net.trim[nodes].T])
    across = dot(mesh.xz[selected] - center, normal) - (trim[:, 0] - trim[:, 1]) * 0.5
    width = (np.interp(distance, chainage, net.half[nodes]) * 2 - trim.sum(axis=1)) / 3
    station = net.m[nodes].copy()
    if seam is not None:
        station[net.owner[nodes] == main[1]] += seam
    meter = np.interp(distance, chainage, station) + runs.shift[main[0]]
    if seam is not None:
        meter = continuous_phase(meter, seam, first, last)
    height = np.interp(distance, chainage, net.y[nodes])
    valid = (np.abs(mesh.y[selected] - height) < 1.05) & (np.abs(across) < 12.6)
    used = selected[valid]
    if np.any(marks[used, 3]) or width.min() < 2.67:
        raise ValueError(f"{name} 合流标线越过回车场或车道过窄")
    marks[used, :3] = np.rint(np.column_stack((across, meter, width))[valid] * 100)
    marks[used, 3] = 4


def merge_stripes(net, mesh, marks, runs):
    for entry in MERGES.get(net.line, ()):
        if marks is None:
            marks = np.zeros((len(mesh.xz), 4), dtype=np.int32)
        guide(net, mesh, marks, runs, *entry)
    return marks
