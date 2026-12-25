"""核对浏览器实际使用的车道中心和左右轮迹。高架下方的另一幅道路不能充当轮下路面。"""

import numpy as np
from numba import njit
import shapely as sh

from continuity import continuous


@njit(cache=True)
def surface_levels(samples, faces, row, triangle):
    """与 WheelContact.height 用相同的单精度顶点、边界容差和同层距离。"""
    levels = np.full(len(samples), np.nan)
    for k in range(len(row)):
        i = row[k]
        if np.isfinite(levels[i]):
            continue
        x, y, z = samples[i]
        a, b, c = faces[triangle[k]]
        dx, dz = x - a[0], z - a[2]
        bx, bz = b[0] - a[0], b[2] - a[2]
        cx, cz = c[0] - a[0], c[2] - a[2]
        det = bx * cz - bz * cx
        if abs(det) < 1.0e-7:
            continue
        u = (dx * cz - dz * cx) / det
        v = (dz * bx - dx * bz) / det
        if u < -0.00001 or u > 1.00001 or v < -0.00001 or u + v > 1.00001:
            continue
        level = a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1])
        if abs(level - y) < 2.4:
            levels[i] = level
    return levels


def supported(samples, faces, row, triangle):
    return np.isfinite(surface_levels(samples, faces, row, triangle))


def wheel_traces(paving, lanes):
    """裁切相邻断面之间的轮迹，不跨越不同的道路或车道编号。"""
    starts = np.r_[True, (lanes[1:, 0] != lanes[:-1, 0]) | (lanes[1:, 1] != lanes[:-1, 1])]
    lane_id = starts.cumsum() - 1
    current = np.flatnonzero(~starts[1:])
    if not len(current):
        raise ValueError("没有可供连续核查的车道")
    totals = dict(segments=0, pieces=0, missing=0, steps=0, sharp=0)
    maximum = np.zeros(3)
    samples = []
    for offset in (0.0, -0.79, 0.79):
        xyz = lanes[:, 3:6].copy()
        xyz[:, [0, 2]] += offset * lanes[:, 6:8]
        pairs = np.stack((xyz[current], xyz[current + 1]), axis=1)
        checked = continuous(pairs, lane_id[current], current, paving, paving.tree)
        for key in totals:
            totals[key] += checked[key]
        maximum = np.maximum(maximum, checked["maximum"])
        for _, row, gap, step, slope in checked["samples"][: max(0, 12 - len(samples))]:
            road, lane, meter = lanes[row, :3]
            samples.append([int(road), int(lane), round(meter, 3), offset, gap, step, slope])
    return dict(**totals, maximum=maximum.tolist(), samples=samples)


def contact(paving, filename):
    lanes = np.fromfile(filename, "<f8").reshape(-1, 9)
    heights = np.empty((len(lanes), 3))
    failures = 0
    problems = []
    for column, offset in enumerate((0.0, -0.79, 0.79)):
        # 车辆轮距取该车道实际出现的最大车宽的 79%。输入的横向向量已经含半宽。
        for start in range(0, len(lanes), 130000):
            batch = lanes[start : start + 130000]
            xyz = batch[:, 3:6].copy()
            xyz[:, [0, 2]] += offset * batch[:, 6:8]
            i, j = paving.tree.query(sh.points(xyz[:, [0, 2]]))
            levels = surface_levels(xyz, paving.faces, i, j)
            heights[start : start + len(batch), column] = levels
            missed = np.flatnonzero(~np.isfinite(levels))
            failures += len(missed)
            for k in missed[: max(0, 8 - len(problems))]:
                problems.append([*batch[k, :3].tolist(), offset, *xyz[k].round(5).tolist()])
    result = dict(
        points=len(lanes) * 3,
        missing=failures,
        samples=problems,
        traces=wheel_traces(paving, lanes),
    )
    return result, heights
