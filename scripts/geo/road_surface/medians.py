"""沿两条接地公路间的窄沟放坡。两侧路缘和坡脚分别取自实际铺装和开挖后的地形。"""

import numpy as np
import shapely as sh

from lane_contact import surface_levels
from obstacles import plants
from portal_mesh import strip
from rendered import ground_levels, intersect
from slope_banks import smooth
from streets import RAISED_DECK, Ground, across, align, dot, norm, project, splice, unit


def street_rims(roads, plan):
    """恢复按毫米调坡、按 1/256 米共边的地面道路断面。桥跨、隧道和专用接线不回填。"""
    hidden = set(plan["omit"])
    structures = ("retired", "bridge", "through", "waterBridge", "underpass", "transitions")
    eligible = np.asarray(
        [
            i not in hidden and not any(road.get(key) for key in structures)
            for i, road in enumerate(roads)
        ]
    )
    clipped = dict(plan.get("truncated", []))
    parts = []
    for i, road in enumerate(roads):
        points = np.asarray(road["points"]).reshape(-1, 5)
        parts.append(points[: clipped[i] + 1] if i in clipped else points)
    head, tail, owner = splice(parts)
    data = np.vstack(parts)
    xy = data[:, [0, 2]] * 0.01
    y = data[:, 1] * 0.01 + np.asarray(plan["delta"]) * 0.001
    members = np.arange(len(y))
    first = np.maximum(members - 1, head[owner])
    last = np.minimum(members + 1, tail[owner])
    normal = across(unit(xy[last] - xy[first]))
    half = np.asarray([r["width"] * 0.5 for r in roads])[owner]
    flags = np.asarray(plan["flags"])
    plain = eligible[owner[:-1]] & (owner[1:] == owner[:-1])
    plain &= ((data[:-1, 4] | data[1:, 4]) & RAISED_DECK) == 0
    plain &= (flags[:-1] & 16) == 0  # ON_BRIDGE，包括靠近桥孔的过渡段
    for berth in plan.get("quays", []):
        i = berth["row"]
        plain[head[i] + berth["first"] : tail[i]] = False
    trim = np.zeros((len(data), 2))
    packed = np.asarray(plan.get("trim", []), int).reshape(-1, 4)
    if len(packed):
        trim[head[packed[:, 0]] + packed[:, 1]] = packed[:, 2:] * 0.001
    offset = (half[:, None] - trim) * [-1.0, 1.0]
    rim = align(xy[:, None, :] + normal[:, None, :] * offset[:, :, None])
    return head, owner, xy, y, normal, plain, rim


def paired_edges(roads, plan, land):
    """以一侧断面向另一侧路缘作垂线，筛选同高或能平缓接坡的两幅路。"""
    _, owner, xy, y, normal, plain, rim = street_rims(roads, plan)

    left = np.flatnonzero(plain)
    ids = np.unique(np.r_[left, left + 1])
    ground = np.full(len(y), np.nan)
    ground[ids] = land.heights(xy[ids])
    fill = y - ground
    use = left[(fill[left] > 0.86) & (fill[left + 1] > 0.86)]
    start = np.intersect1d(use, use + 1)
    start = start[fill[start] > 1.35]
    if not len(start):
        return
    tree = sh.STRtree(sh.linestrings(np.stack((xy[use], xy[use + 1]), axis=1)))
    i, j = tree.query(sh.points(xy[start]), predicate="dwithin", distance=27.0)
    a, b = start[i], use[j]
    match = (owner[a] < owner[b]) & (abs(dot(normal[a], normal[b])) > 0.957)
    a, b = a[match], b[match]
    _, near = project(xy[a], xy[b], xy[b + 1])
    side_a = (dot(near - xy[a], normal[a]) > 0).astype(int)
    side_b = (dot(xy[a] - near, normal[b]) > 0).astype(int)
    origin = rim[a, side_a]
    fraction, other = project(origin, rim[b, side_b], rim[b + 1, side_b])
    width = norm(other - origin)
    across_gap = dot(other - origin, normal[a]) * (side_a * 2 - 1)
    level = y[b] * (1 - fraction) + y[b + 1] * fraction
    inside = (width > 1.45) & (width < 9.0) & (across_gap > 0.965 * width)
    valid = np.flatnonzero(inside & (abs(level - y[a]) < 1.17 + 0.59 * width))
    if not len(valid):
        return

    # 同一侧出现多条并行街道时只朝最近的路缘放坡，避免跨过中间一幅公路。
    order = valid[np.lexsort((b[valid], width[valid], a[valid], side_a[valid]))]
    key = a[order] * 2 + side_a[order]
    chosen = order[np.r_[True, np.diff(key) != 0]]
    i, j = a[chosen], b[chosen]
    split = (np.diff(i) != 1) | (np.diff(owner[j]) != 0) | (np.diff(owner[i]) != 0)
    split |= np.diff(side_a[chosen]) != 0
    for run in np.split(chosen, np.flatnonzero(split) + 1):
        ids = a[run]
        if len(run) < 5 or np.max(fill[ids]) < 2.1:
            continue
        edges = np.stack((origin[run], other[run]), axis=1)
        lengths = norm(np.diff(edges, axis=0).reshape(-1, 2)).reshape(-1, 2)
        if lengths.min() < 0.27 or lengths.max() > 9.5 or lengths.mean(axis=1).sum() < 18.0:
            continue
        pair = [int(owner[ids[0]]), int(owner[b[run[0]]])]
        yield pair, edges, np.column_stack([y[ids], level[run]])


def free_cells(api, key, tiles, plan, points, keep, protected, trains, tube):
    """整幅四边形一起检查。楼脚、步道、站台和树根前都要保留原来的落地位置。"""
    selected = np.flatnonzero(keep)
    if not len(selected):
        return
    corners = np.stack(
        [
            points[selected, 0],
            points[selected, -1],
            points[selected + 1, -1],
            points[selected + 1, 0],
        ],
        axis=1,
    )
    quads = sh.polygons(corners)
    valid = sh.is_valid(quads)
    keep[selected[~valid]] = False
    quads, selected = quads[valid], selected[valid]
    for index, radius in [(protected, 0.76), (trains, 1.3)]:
        if index is not None:
            rows = index.query(quads, predicate="dwithin", distance=radius)[0]
            keep[selected[rows]] = False
    if len(tube):
        close = sh.STRtree(sh.points(tube[:, [0, 2]]))
        rows = close.query(quads, predicate="dwithin", distance=4.46)[0]
        keep[selected[rows]] = False
    index = sh.STRtree(quads)
    vegetation = {
        label: {**tile, "streetSites": plan.get("sites", {}).get(label, {})}
        for label, tile in tiles.items()
    }
    for _, _, _, data in plants(api, key, vegetation):
        roots = sh.points(data[:, [0, 2]])
        _, j = index.query(roots, predicate="dwithin", distance=0.14)
        keep[selected[j]] = False
    # 两个候选区若在弯道内部发生重叠，只保留一层，不能在同一片绿地重复铺面。
    a, b = index.query(quads)
    same = (selected[b] > selected[a] + 1) & keep[selected[a]] & keep[selected[b]]
    a, b = a[same], b[same]
    if len(a):
        shared = sh.area(sh.intersection(quads[a], quads[b])) > 0.005
        keep[selected[b[shared]]] = False


def median_mesh(points, surface, ground, rise, lengths):
    """两端渐变至原坡脚。外侧两排在路缘下收口，中央保留小幅排水坡度。"""
    span = np.minimum(lengths, lengths[-1] - lengths)
    soil = ground - 0.62
    a, b = surface.T
    crown = a[:, None] + (b - a)[:, None] * np.array([0.0, 0.0, 0.21, 0.5, 0.79, 1.0, 1.0])
    crown -= np.array([0.4, 0.29, 0.26, 0.23, 0.26, 0.29, 0.4])
    crown[:, [0, -1]] = soil[:, [0, -1]]
    reach = np.clip(np.max(rise) * 1.3, 8.0, 20.0)
    mix = smooth(span / reach)
    high = soil + (crown - soil) * mix[:, None]
    mesh = np.stack([points[:, :, 0], high, points[:, :, 1]], axis=2)
    xyz = (np.rint(mesh.reshape(-1, 3) * 1000) * 0.001).astype(np.float32).astype(float)
    grid = np.arange(len(xyz)).reshape(-1, 7)
    indices = strip(grid[:-1], grid[1:])
    first, second, third = xyz[indices].transpose(1, 0, 2)
    up = np.cross(second - first, third - first)[:, 1]
    if np.any(abs(up) < 1.0e-6) or np.any(up * up[0] < 0.0):
        return
    if up[0] < 0:
        indices = indices[:, ::-1]
    grow = np.array([0.05, 0.51, 0.86, 0.96, 0.86, 0.51, 0.05]) * mix[:, None]
    attributes = np.column_stack([np.repeat(lengths, 7), grow.ravel(), np.zeros(len(xyz))])
    return xyz, indices, attributes


def median_ribbons(api, key, scene, plan, file, paving, protected, trains, tube, patches):
    tiles = scene["tiles"]
    runs = list(paired_edges(scene["roads"], plan, Ground(tiles)))
    if not runs:
        return []
    xz = np.concatenate([item[1] for item in runs])
    heights = np.concatenate([item[2] for item in runs])
    delta = xz[:, 1] - xz[:, 0]
    axis = unit(delta)
    left, right = xz[:, 0], xz[:, 1]
    points = np.stack(
        [
            left - axis * 0.39,
            left - axis * 0.19,
            left + 0.21 * delta,
            left + 0.5 * delta,
            left + 0.79 * delta,
            right + axis * 0.19,
            right + axis * 0.39,
        ],
        axis=1,
    )
    # 从两边进入铺装 19 厘米取样。必须实际命中同一层，且中间没有另一条道路。
    probe = points[:, [1, -2]]
    sample = np.stack([probe[:, :, 0], heights, probe[:, :, 1]], axis=-1).reshape(-1, 3)
    i, j = paving.tree.query(sh.points(sample[:, [0, 2]]))
    surface = surface_levels(sample, paving.faces, i, j).reshape(-1, 2)
    ground = ground_levels(file, tiles, points.reshape(-1, 2), margin=2.0).reshape(len(xz), -1)
    ok = np.isfinite(surface).all(axis=1) & np.isfinite(ground).all(axis=1)
    rise = surface.mean(axis=1) - ground[:, 3]
    ok &= (rise > 1.1) & (rise < 15.0) & (abs(surface - heights) < 1.07).all(axis=1)
    inner = sh.linestrings(np.stack([left + 0.11 * delta, right - 0.11 * delta], axis=1))
    i, j = paving.tree.query(inner)
    hit = sh.intersects(inner[i], sh.polygons(paving.faces[j][:, :, [0, 2]]))
    ok[i[hit]] = False
    ok &= abs(surface[:, 0] - surface[:, 1]) < 1.6 + norm(delta) * 0.5
    cuts = np.cumsum([len(x) for _, x, _ in runs])
    keep = ok[1:] & ok[:-1]
    keep[cuts[:-1] - 1] = False
    free_cells(api, key, tiles, plan, points, keep, protected, trains, tube)

    routes = []
    edge = np.diff(np.r_[False, keep, False].astype(np.int8))
    for start, stop in zip(np.flatnonzero(edge > 0), np.flatnonzero(edge < 0), strict=True):
        if stop - start < 4:
            continue
        ids = slice(start, stop + 1)
        center = xz[ids].mean(axis=1)
        lengths = np.r_[0.0, np.cumsum(norm(np.diff(center, axis=0)))]
        if lengths[-1] < 18.0 or max(rise[ids]) < 2.1:
            continue
        result = median_mesh(points[ids], surface[ids], ground[ids], rise[ids], lengths)
        if not result:
            continue
        xyz, indices, attributes = result
        _, _, area, gap, _ = intersect(xyz[indices], paving)
        if np.any((area > 0.000001) & (gap < 0.08)):
            continue
        pair = runs[int(np.searchsorted(cuts, start, side="right"))][0]
        patches.append(xyz, [indices, [], []], attributes, np.empty(0, int), [], None)
        routes.append(
            dict(
                roads=pair,
                length=round(float(lengths[-1]), 2),
                faces=len(indices),
                depth=round(float(max(rise[ids])), 2),
                start=center[0].round(2).tolist(),
                end=center[-1].round(2).tolist(),
            )
        )
    return routes
