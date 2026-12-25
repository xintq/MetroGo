"""同一 OSM 节点的两条来路，必须能在同一片实际铺装上相遇。"""

import numpy as np
import shapely as sh

from lane_contact import surface_levels
from streets import project


def pack_nodes(net, crossings):
    """保留来源、两条来路的本地段号和共用点厘米坐标。核查过程无需访问原始地图包。"""
    records = []
    for item in crossings.street_nodes:
        rows = net.start[item["segments"]]
        a, b = item["roads"]
        first, second = net.local[rows]
        x, z = np.rint(np.asarray(item["xy"]) * 100).astype(int)
        records.append([item["node"], *item["ways"], a, first, b, second, x, z])
    return records


def check_nodes(records, starts, xyz, paving):
    if not records:
        return dict(count=0, failed=0, peak=0.0, samples=[])
    data = np.asarray(records, dtype=np.int64)
    if data.shape != (len(records), 9) or np.any(data[:, 1] == data[:, 2]):
        raise ValueError("道路共点缺少两个独立的地图来源")
    roads, segments = data[:, [3, 5]], data[:, [4, 6]]
    if np.any((roads < 0) | (roads >= len(starts) - 1)) or np.any(roads[:, 0] == roads[:, 1]):
        raise ValueError("道路共点必须来自两条有效的道路")
    offset = starts[roads] + segments
    if np.any(segments < 0) or np.any(offset + 1 >= starts[roads + 1]):
        raise ValueError("道路共点断面不属于对应的来路")
    target = data[:, -2:] * 0.01
    first = xyz[offset.ravel()]
    last = xyz[offset.ravel() + 1]
    fraction, feet = project(np.repeat(target, 2, axis=0), first[:, [0, 2]], last[:, [0, 2]])
    drift = np.linalg.norm(feet.reshape(-1, 2, 2) - target[:, None], axis=2)
    if drift.max() > 2.01:
        raise ValueError("道路共点与地图偏移超过匹配范围")
    # 对两条中心线分别求所在层的标高，再在同一水平落点检查实际提交给显卡的三角形。
    # 上下两层道路即使各自连续，在这里也会命中不同的层，不能算接通。
    junction = feet.reshape(-1, 2, 2).mean(axis=1)
    samples = first + fraction[:, None] * (last - first)
    samples[:, [0, 2]] = np.repeat(junction, 2, axis=0)
    i, j = paving.tree.query(sh.points(samples[:, [0, 2]]))
    levels = surface_levels(samples, paving.faces, i, j).reshape(-1, 2)
    difference = abs(levels[:, 0] - levels[:, 1])
    bad = np.flatnonzero(~np.isfinite(difference) | (difference > 0.002))
    finite = difference[np.isfinite(difference)]
    return dict(
        count=len(records),
        failed=len(bad),
        peak=round(float(finite.max(initial=0.0)), 6),
        samples=[records[k] for k in bad[:16]],
    )
