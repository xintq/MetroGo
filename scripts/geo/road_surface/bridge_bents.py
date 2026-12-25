"""桥下有隧道的受限断面。横梁可斜交、偏置或由并行两幅桥共用，按实际净空确定梁高。"""

import numpy as np
import shapely as sh

from portal_supports import transforms
from rendered import FaceIndex
from solids import vertical_range
from surfaces import heights_at


def candidates(space, row):
    """先沿桥取断面，再绕断面中心偏转。双柱优先选跨度短、接近法向的孔位。"""
    net = space.net
    shifts = np.array([0.0, -2.0, 2.0, -4.0, 4.0, -6.0, 6.0, -8.0, 8.0, -10.0, 10.0])
    road = net.owner[row]
    along = net.m[row] + shifts
    shifts = shifts[(along >= 0.25) & (along < net.m[net.tail[road]] - 0.25)]
    if not len(shifts):
        return
    tangent = net.normal[row, [1, 0]] * [1.0, -1.0]
    bases = net.xy[row] + tangent * shifts[:, None]
    _, caps = space.collision(bases, np.full(len(bases), net.y[row]), net.ground.heights(bases))
    angles = np.deg2rad([0, -6, 6, -12, 12, -21, 21, -30, 30, -40, 40])
    origin = np.repeat(bases, len(angles), axis=0)
    grade = np.repeat(caps, len(angles))
    yaw = np.tile(angles, len(bases))
    angle = np.arctan2(net.normal[row, 1], net.normal[row, 0]) + yaw
    axes = np.column_stack([np.cos(angle), np.sin(angle)])
    distance = np.arange(net.half[row] + 1.49, 21.6, 0.56)
    rays = distance[None, None, :, None] * np.array([-1.0, 1.0])[None, :, None, None]
    xy = (origin[:, None, None, :] + axes[:, None, None, :] * rays).reshape(-1, 2)
    ground = net.ground.heights(xy)
    ceiling = np.repeat(grade, 2 * len(distance))
    ok = space.clear_feet(xy, ceiling, ground).reshape(len(grade), 2, -1)
    sides = np.where(ok.any(axis=2), distance[np.argmax(ok, axis=2)], np.inf) * [-1.0, 1.0]
    penalty = np.abs(np.repeat(shifts, len(angles))) * 0.32 + np.abs(yaw) * 6.0
    choices = []
    for i in np.flatnonzero(np.isfinite(grade) & ok.any(axis=(1, 2))):
        left, right = sides[i]
        if right - left <= 35.0:
            choices.append((right - left + penalty[i], i, [left, right]))
        for offset in (left, right):
            if abs(offset) <= 10.5:
                choices.append((22.0 + abs(offset) * 1.45 + penalty[i], i, [offset]))
    for _, i, feet in sorted(choices):
        yield origin[i], axes[i], grade[i], feet


def beam_limits(space, span, ends, high, faces):
    """按盖梁与各幅路的真实投影交集取最高车道和最低桥面，浅埋双洞需单独留出拱顶。"""
    net = space.net
    outline = sh.buffer(span, 1.06, cap_style="flat")
    clipped = sh.intersection(outline, space.lanes.geometries[faces])
    points, ref = sh.get_coordinates(clipped, return_index=True)
    heights = heights_at(space.paving.faces[faces[ref]], points)
    deck = heights[abs(heights - high) < 2.33]
    if not len(deck) or min(deck) < high - 0.85:
        return
    top = min(high - 0.47, min(deck) - 0.22)
    low = top - 1.31
    lower = heights[heights < high - 2.33]
    if len(lower):
        low = max(low, max(lower) + 4.34)
    # 沿途桥柱按管片外缘避让。只在拱顶正上方允许薄梁贴近，但仍比实际拱顶高 42 厘米。
    nearby = space.tunnel.tree.query(span, predicate="dwithin", distance=5.1)
    below = nearby[space.tunnel.floor[nearby] < high + 0.15]
    if len(below):
        low = max(low, max(space.tunnel.roof[below]) - 0.12)
    distance, idx = net.rail_tree.query(np.linspace(*ends, 50))
    rail = net.rails[idx]
    near = (distance < rail[:, 3] + 1.62) & (rail[:, 1] - 2.98 < high)
    if np.any(near):
        low = max(low, max(rail[near, 1]) + 6.01)
    if low <= min(high - 0.945, top - 0.43):
        return low, top


def build_bent(space, row, base, axis, high, feet, occupied):
    start, end = min(min(feet) - 1.12, -1.47), max(max(feet) + 1.12, 1.47)
    if len(feet) == 1 and abs(feet[0]) > 7.0:
        # 宽桥偏心墩只托住同侧腹板。不能让薄盖梁从路外一直悬挑到另一幅公路。
        bearing = np.sign(feet[0]) * (space.net.half[row] - 3.2)
        if abs(bearing - feet[0]) > 6.0:
            return
        if feet[0] > 0:
            start = bearing
        else:
            end = bearing
    ends = base + np.array([start, end])[:, None] * axis
    span = sh.LineString(ends)
    if len(space.plots.query(span, predicate="dwithin", distance=1.19)):
        return
    if len(space.structures.query(span, predicate="dwithin", distance=1.15)):
        return
    if any(other.distance(span) < 2.1 for other in occupied):
        return
    faces = space.lanes.query(span, predicate="dwithin", distance=1.33)
    limits = beam_limits(space, span, ends, high, faces)
    if not limits:
        return
    low, top = limits
    yaw = round(float(np.arctan2(-axis[1], axis[0])) * 1e6)
    parts = []

    def add(offset, bottom, ceiling, width, length, style):
        x, z = base + axis * offset
        parts.append(
            [
                round(x * 1000),
                round((bottom + ceiling) * 500),
                round(z * 1000),
                yaw,
                round(width * 1000),
                round((ceiling - bottom) * 1000),
                round(length * 1000),
                style,
            ]
        )

    middle = (start + end) * 0.5
    add(middle, low, top, end - start, 1.86, 1)
    add(middle, top - 0.27, top - 0.09, end - start + 0.04, 2.0, 2)
    normal = np.array([-axis[1], axis[0]])
    for offset in feet:
        foot = base + axis * offset
        corners = foot + axis * np.array([[-0.9], [-0.9], [0.9], [0.9]])
        corners += normal * np.array([[-0.93], [0.93], [-0.93], [0.93]])
        bottom = np.min(space.net.ground.heights(corners)) - 0.51
        if not np.isfinite(bottom) or bottom > low - 0.58:
            return
        add(offset, bottom, low + 0.09, 1.55, 1.62, 0)
        add(offset, low - 0.39, low + 0.04, 1.81, 1.73, 2)
    local = FaceIndex(space.paving.faces[faces])
    if any(True for _ in vertical_range(transforms(parts), 2, local, 4.24)):
        return
    return span, parts


def tunnel_bents(space, rows):
    """普通落墩和正交双柱都无法承托时才使用。返回实际支承的原桥位，避免两幅桥重复布置。"""
    net = space.net
    if space.tunnel is None or not len(rows):
        return [], []
    indices = space.tunnel.tree.query(sh.points(net.xy[rows]), predicate="dwithin", distance=13.0)[
        0
    ]
    chosen = []
    covered = []
    spans = []
    placed = []
    for row in rows[np.unique(indices)]:
        road, edge = int(net.owner[row]), int(net.local[row])
        location = sh.Point(net.xy[row])
        name = net.roads[road]["name"]
        if name and any(
            old != road
            and net.roads[old]["name"] == name
            and abs(height - net.y[row]) < 0.43
            and span.distance(location) < 7.1
            for span, height, old in placed
        ):
            covered.append([road, edge])
            continue
        for base, axis, high, feet in candidates(space, row):
            frame = build_bent(space, row, base, axis, high, feet, spans)
            if frame:
                span, parts = frame
                spans.append(span)
                placed.append((span, high, road))
                chosen.append([road, edge, parts])
                covered.append([road, edge])
                break
    return chosen, covered
