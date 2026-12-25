"""只在洞口外墙确实跨过下层道路时布置支座。优先中墩，必要时改为跨街门架。"""

import numpy as np
import shapely as sh

from portal_terrain import AXIS, OFFSETS, Portal, Site
from solids import vertical_range


def transforms(boxes):
    """还原 Three.js Batch.at(x,y,z,yaw) 创建的实例，包含单精度上传时的舍入。"""
    packed = np.asarray(boxes).reshape(-1, 8)
    width, height, depth = packed[:, 4:7].T * 0.001
    angle = packed[:, 3] * 1.0e-6
    dx, dz = np.cos(angle), -np.sin(angle)
    matrix = np.zeros((len(packed), 4, 4), np.float32)
    matrix[:, 0, 0] = dx * width
    matrix[:, 0, 2] = dz * width
    matrix[:, 1, 1] = height
    matrix[:, 2, 0] = -dz * depth
    matrix[:, 2, 2] = dx * depth
    matrix[:, 3, :3] = packed[:, :3] * 0.001
    matrix[:, 3, 3] = 1.0
    return matrix.astype(float)


def excluded(boxes, site):
    frames = transforms(boxes)
    if any(True for _ in vertical_range(frames, 2, site.paving, 4.27)):
        return True
    if site.buildings is None:
        return False
    # 护坡上的建筑侧墙不能与横梁或墩身重合。按旋转后的真实外轮廓比较。
    rect = np.array([[-0.5, -0.5], [-0.5, 0.5], [0.5, 0.5], [0.5, -0.5]])
    corners = rect @ frames[:, [0, 2]][:, :, [0, 2]] + frames[:, 3:4, [0, 2]]
    return bool(site.buildings.query(sh.polygons(corners), predicate="intersects").size)


def column_positions(offsets, width):
    inside = offsets[np.abs(offsets) < width - 1.05]
    for x in inside[np.argsort(np.abs(inside))][:3]:
        yield [x]
    left = offsets[offsets < -width - 0.52]
    right = offsets[offsets > width + 0.52]
    if len(left) and len(right):
        yield [left[-1], right[0]]
    if len(offsets):
        x = offsets[np.argmin(np.abs(offsets))]
        if width + 0.52 < abs(x) < 11.5:
            yield [x]


def frame(portal, site, profile, i, columns):
    center = portal.center[i, [0, 2]]
    across = portal.normal[i]
    normal = across[[1, 0]] * [-1.0, 1.0]
    yaw = round(float(np.arctan2(-across[1], across[0])) * 1.0e6)
    width = portal.half[i] + 3.04
    underside = profile.bottom[i]
    start = min(-width, min(columns) - 1.12)
    end = max(width, max(columns) + 1.12)
    covered = (OFFSETS >= start - 1.0) & (OFFSETS <= end + 1.0)
    room = underside - np.max(site.clearance[i, covered], initial=-np.inf)
    depth = min(1.34, room + 0.08)
    if depth < 0.38 and max(map(abs, columns)) > width - 1.05:
        return
    parts = []

    def add(offset, low, high, wide, length, finish):
        pos = center + across * offset
        parts.append(
            [
                round(float(pos[0]) * 1000),
                round(float((low + high) * 500)),
                round(float(pos[1]) * 1000),
                yaw,
                round(float(wide) * 1000),
                round(float(high - low) * 1000),
                round(float(length) * 1000),
                finish,
            ]
        )

    top = underside + 0.075
    if depth >= 0.38:
        midpoint = (start + end) * 0.5
        add(midpoint, top - depth, top, end - start, 1.96, 1)
        add(midpoint, top - depth - 0.065, top - depth + 0.073, end - start + 0.04, 2.01, 2)
        top = top - depth + 0.045
    for x in columns:
        foot = center + x * across
        corners = (
            foot
            + np.array([-1.0, 1.0, -1.0, 1.0])[:, None] * across
            + np.array([-1.0, -1.0, 1.0, 1.0])[:, None] * normal
        )
        bed = np.min(site.land.level(corners))
        if not np.isfinite(bed) or top < bed + 0.28:
            return
        add(x, bed - 1.05, top, 1.54, 1.72, 0)
        if top > bed + 1.7:
            add(x, top - 0.43, top + 0.033, 1.98, 1.85, 1)
            add(x, bed - 0.74, bed + 0.17, 1.79, 1.89, 2)
    if not excluded(parts, site):
        return parts


def supports(portal: Portal, site: Site, profile):
    if not profile.bridge.any():
        return []
    free = (~site.obstacle) & (np.abs(OFFSETS) < 23)
    occupied = profile.bridge & (profile.bottom > site.surface[:, AXIS] + 0.9)
    available = np.flatnonzero(occupied)
    placed = []
    next_row = 2
    for i in available:
        if i < next_row:
            continue
        choices = column_positions(OFFSETS[free[i]], portal.half[i] + 3.4)
        for columns in choices:
            parts = frame(portal, site, profile, i, columns)
            if parts:
                placed.append((i, parts))
                # 一般间距 22 米。桥下若有横街，延后落墩，不以固定间距强插支柱。
                next_row = i + 11
                break
    return placed
