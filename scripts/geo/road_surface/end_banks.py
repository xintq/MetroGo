"""路堤末端放坡。由实绘的两侧路缘和圆弧向外试探，沿途保留其他道路和楼脚。"""

from dataclasses import dataclass

import numpy as np
from scipy.ndimage import gaussian_filter1d
import shapely as sh

from lane_contact import surface_levels
from obstacles import plants
from portal_mesh import strip
from rendered import ground_levels, intersect
from slope_banks import smooth
from streets import END_ARC_STEPS, Ground, across, align, cross, norm, unit


@dataclass
class Rim:
    road: int
    end: int
    way: int
    edge: np.ndarray
    outward: np.ndarray
    height: np.ndarray
    bridge: bool


def edge_rows(row, end, way, half, coords, height, bridge, steps=END_ARC_STEPS):
    """圆弧与 junction_mesh 共用分段数、半径和格网。再沿路缘退三段以接回纵坡。"""
    axis = unit(coords[:1] - coords[1:2])
    side = across(axis)
    theta = np.linspace(-np.pi * 0.5, np.pi * 0.5, steps + 1)[:, None]
    radius = min(3.8, half)
    outline = coords[0] + np.cos(theta) * radius * axis + np.sin(theta) * half * side
    direction = unit(np.cos(theta) * half * axis + np.sin(theta) * radius * side)
    along = np.cumsum(norm(np.diff(coords, axis=0)))
    corners = np.flatnonzero(along[:3] < (8.5 if bridge else 21.0)) + 1
    corners = corners[corners < len(coords) - 1]
    normal = across(unit(coords[corners - 1] - coords[corners + 1]))
    a, b = coords[corners] - normal * half, coords[corners] + normal * half
    edge = align(np.vstack((a[::-1], outline, b)))
    normals = np.vstack((-normal[::-1], direction, normal))
    y = np.r_[height[corners[::-1]], np.full(len(theta), height[0]), height[corners]]
    return Rim(row, end, way, edge, normals, y, bridge)


def raised_ends(scene, plan, references):
    skip = {i for i, *_ in plan.get("courtTies", [])}
    skip.update(area["row"] for area in plan.get("endAreas", []))
    skip.update(entry["row"] for entry in plan.get("quays", []))
    skip.update(plan["omit"])
    cropped = dict(plan.get("truncated", []))
    roads = scene["roads"]
    offsets = np.cumsum(
        [0] + [cropped.get(i, len(r["points"]) // 5 - 1) + 1 for i, r in enumerate(roads)]
    )
    delta = np.asarray(plan["delta"]) * 0.001
    if len(delta) != offsets[-1]:
        raise ValueError("道路和断面数不符")
    candidates = []
    for row, end, way, _ in references:
        if row in skip:
            continue
        road = roads[row]
        if road.get("underpass") or road.get("transitions") or road.get("waterBridge"):
            continue
        start, stop = offsets[row : row + 2]
        data = np.asarray(road["points"]).reshape(-1, 5)[: stop - start]
        height = data[:, 1] * 0.01 + delta[start:stop]
        coords = data[:, [0, 2]] * 0.01
        if end:
            coords, height = coords[::-1], height[::-1]
        candidates.append(
            edge_rows(
                row,
                end,
                way,
                road["width"] * 0.5,
                coords[:5],
                height[:5],
                road["bridge"],
                plan.get("endArcSteps", 10),
            )
        )
    if not candidates:
        return []
    floor = Ground(scene["tiles"]).heights(
        np.vstack([r.edge[len(r.edge) // 2] for r in candidates])
    )
    return [
        r
        for r, level in zip(candidates, floor, strict=True)
        if r.height[len(r.height) // 2] - level > (1.01 if r.bridge else 0.44)
    ]


def neighboring_surfaces(sites):
    """避开已经生成的中央绿带、隧道明洞和翼墙。"""
    parts = []
    for site in sites.values():
        packed = site.get("portalGround")
        if not packed:
            continue
        xyz = np.asarray(packed["xyz"]).reshape(-1, 6)[:, [0, 2]] * 0.001
        for key in ("soil", "walls", "casing"):
            triangles = np.asarray(packed[key], int).reshape(-1, 3)
            if len(triangles):
                parts.append(sh.polygons(xyz[triangles]))
    return sh.STRtree(np.concatenate(parts)) if parts else None


def free_width(edge, normals, cells, target, pavement, clearances):
    """逐级加宽坡脚。整片坡面在上一个尺度安全，才尝试下一个尺度。"""
    width = np.zeros(len(cells))
    active = np.flatnonzero(target > 0.65)
    inner = edge - normals * 0.32
    shoulder = edge + normals * 0.23
    for limit in (0.74, 1.13, 1.72, 2.6, 3.8, 5.6, 8.2, 11.8, 16.9, 24.3, 34.6):
        if not len(active):
            break
        left, right = cells[active].T
        reach = np.minimum(target[active], limit)
        far_a = edge[left] + normals[left] * reach[:, None]
        far_b = edge[right] + normals[right] * reach[:, None]
        seal = sh.polygons(np.stack([inner[left], inner[right], far_b, far_a], axis=1))
        eligible = sh.is_valid(seal) & (sh.area(seal) > 0.15)
        # 急弯内侧的法线会向一点汇聚。四边形尚未自交时也可能已经凹入，
        # 提前限制宽度，防止其中一个反向三角形迫使整段坡面被舍弃。
        for chord in (inner[right] - inner[left], far_b - far_a):
            eligible &= (cross(normals[left], chord) > 0.035) & (
                cross(normals[right], chord) > 0.035
            )
        for index, gap in clearances:
            if index is None:
                continue
            trial = np.flatnonzero(eligible)
            if len(trial):
                hit = index.query(seal[trial], predicate="dwithin", distance=gap)[0]
                eligible[trial[hit]] = False
        # 只允许最内侧伸入所属路缘下。其他道路即使处于上方，也要给桥柱留下位置。
        outer = sh.polygons(np.stack([shoulder[left], shoulder[right], far_b, far_a], axis=1))
        eligible &= sh.is_valid(outer)
        trial = np.flatnonzero(eligible)
        if len(trial):
            i, j = pavement.tree.query(outer[trial])
            hit = sh.intersects(outer[trial[i]], sh.polygons(pavement.faces[j][:, :, [0, 2]]))
            eligible[trial[i[hit]]] = False
        active = active[eligible]
        width[active] = reach[eligible]
        active = active[target[active] > limit]
    return width


def taper(width, first, last):
    """相邻两片共享同一个坡脚距离。向净空不足的一侧收窄，避免宽度突然翻倍。"""
    distance = np.r_[
        width[first], np.minimum(width[first : last - 1], width[first + 1 : last]), width[last - 1]
    ]
    for _ in range(3):
        distance[1:] = np.minimum(distance[1:], distance[:-1] * 1.57)
        distance[:-1] = np.minimum(distance[:-1], distance[1:] * 1.57)
    return np.minimum(distance, gaussian_filter1d(distance, 0.86, mode="nearest"))


def subdivide(grid, levels):
    """急弯外侧的坡脚比路缘长。按较长的边加断面，沿原四边形细分，不越过净空。"""
    distances = np.linalg.norm(np.diff(grid, axis=0), axis=2).max(axis=1)
    count = np.clip(np.ceil(distances / 2.1).astype(int), 1, 10)
    left = np.repeat(np.arange(len(count)), count)
    along = np.arange(len(left)) - np.repeat(np.cumsum(count) - count, count)
    t = along / count[left]
    points = grid[left] + (grid[left + 1] - grid[left]) * t[:, None, None]
    heights = levels[left] + (levels[left + 1] - levels[left]) * t
    return np.concatenate([points, grid[-1:]]), np.r_[heights, levels[-1]]


def bank_sheet(xz, floor, road, width):
    """从挡墙内侧低于路面的肩部接入草坡。两端和底缘都沉入实测地面。"""
    run = np.r_[0.0, np.cumsum(norm(np.diff(xz[:, 1], axis=0)))]
    ends = np.minimum(run, run[-1] - run)
    mix = smooth(ends / np.clip(run[-1] * 0.26, 1.75, 9.5))
    below = floor - 0.28
    # 后方场地过窄时保留必要的挡墙高度，不把全部高差挤到半米宽的三角形上。
    reveal = np.clip((road - floor[:, 1]) * 0.21, 0.16, 0.36)
    shoulder = np.minimum(road - reveal, floor[:, 1] + 1.25 * width + 1.25)
    shoulder = np.minimum(shoulder, gaussian_filter1d(shoulder, 1.05, mode="nearest"))
    # 顺坡脚实测断面逐渐贴回原地形。末段在坡面自身的纹理内平滑变化，
    # 不把高差压在最后一排顶点上。缓坡脚按世界坐标做轻微起伏。
    x, z = xz[:, 3].T
    variation = 0.043 * np.sin(x * 0.71 + z * 0.37) + 0.038 * np.cos(x * 0.17 - z * 0.43)
    fraction = np.array([0.0, 0.0, 0.078, 0.345, 0.686, 0.902, 1.0])
    weight = smooth(fraction[None, :] + variation[:, None] * np.sin(np.pi * fraction))
    shoulder_line = shoulder[:, None]
    profile = shoulder_line + (np.minimum(shoulder_line - 0.16, below) - shoulder_line) * weight
    profile[:, 0] = below[:, 0]
    profile[:, -1] = below[:, -1]
    y = below + (profile - below) * mix[:, None]
    xyz = np.stack([xz[:, :, 0], y, xz[:, :, 1]], axis=2).reshape(-1, 3)
    xyz = (np.rint(xyz * 1000) * 0.001).astype(np.float32).astype(float)
    grid = np.arange(len(xyz)).reshape(-1, 7)
    triangles = strip(grid[:-1], grid[1:])
    a, b, c = xyz[triangles].transpose(1, 0, 2)
    normal = np.cross(b - a, c - a)[:, 1]
    if np.any(abs(normal) < 1.0e-6) or np.any(normal * normal[0] < 0):
        return
    if normal[0] < 0:
        triangles = triangles[:, ::-1]
    # 浅坡脚以原地表为主，路肩高度足够时才逐渐过渡到坡上草被。
    growth = np.array([0.0, 0.34, 0.83, 0.94, 0.98, 0.82, 0.22]) * mix[:, None]
    growth *= smooth((y - floor) / 1.15)
    features = np.column_stack([np.repeat(run, 7), growth.ravel(), np.zeros(len(xyz))])
    return xyz, triangles, features


def planting_sites(xyz, features, floor, pavement, clearances):
    """保留朝上的坡面顶点。给树冠、行车道、轨道及建筑留出完整平面净距。"""
    gap = xyz[:, 1] - floor.ravel()
    grid = xyz.reshape(-1, 7, 3)
    across = grid[:, 4:6] - grid[:, 2:4]
    steep = np.abs(across[:, :, 1]) > 1.17 * np.linalg.norm(across[:, :, [0, 2]], axis=2)
    inside = (gap > 0.16) & (features[:, 1] > 0.58)
    samples = np.arange(len(xyz)).reshape(-1, 7)[:, 3:5]
    ids = samples[~steep & inside[samples]]
    if not len(ids):
        return ids
    keep = np.ones(len(ids), bool)
    for index, radius in [(pavement.tree, 4.36), *clearances]:
        if index is None:
            continue
        active = np.flatnonzero(keep)
        if not len(active):
            return np.empty(0, int)
        points = sh.points(xyz[ids[active]][:, [0, 2]])
        i = index.query(points, predicate="dwithin", distance=radius)[0]
        keep[active[i]] = False
    selected = []
    for row in ids[keep]:
        point = xyz[row, [0, 2]]
        if any(np.linalg.norm(point - xyz[prior, [0, 2]]) < 5.7 for prior in selected):
            continue
        selected.append(row)
    return np.asarray(selected, dtype=int)


def end_banks(api, key, scene, plan, references, file, pavement, protected, trains, tube, patches):
    rims = raised_ends(scene, plan, references)
    if not rims:
        return []
    edge = np.vstack([item.edge for item in rims])
    outward = np.vstack([item.outward for item in rims])
    y = np.concatenate([item.height for item in rims])
    inner = edge - outward * 0.22
    sample = np.column_stack([inner[:, 0], y, inner[:, 1]])
    i, j = pavement.tree.query(sh.points(inner))
    actual = surface_levels(sample, pavement.faces, i, j)
    valid = np.isfinite(actual) & (abs(y - actual) < 0.95)
    limits = np.cumsum([0] + [len(item.edge) for item in rims])
    use = valid[:-1] & valid[1:]
    use[limits[1:-1] - 1] = False
    start = np.flatnonzero(use)
    cells = np.column_stack([start, start + 1])
    tiles = scene["tiles"]
    grade = Ground(tiles).heights(edge)
    rise = (actual - grade)[cells].mean(axis=1)
    target = np.where(rise > 0.36, np.clip(rise * 1.48 + 1.34, 1.2, 34.6), 0.0)
    vegetation = {
        label: {**tile, "streetSites": plan["sites"].get(label, {})}
        for label, tile in tiles.items()
    }
    trees = [data[:, [0, 2]] for _, _, _, data in plants(api, key, vegetation) if len(data)]
    roots = sh.STRtree(sh.points(np.vstack(trees))) if trees else None
    tunnels = sh.STRtree(sh.points(tube[:, [0, 2]])) if len(tube) else None
    existing = neighboring_surfaces(plan["sites"])
    obstacles = [
        (protected, 0.57),
        (trains, 1.44),
        (tunnels, 4.66),
        (existing, 0.04),
        (roots, 0.21),
    ]
    width = np.zeros(len(edge))
    width[start] = free_width(edge, outward, cells, target, pavement, obstacles)
    breaks = np.diff(np.r_[False, width > 0.65, False].astype(np.int8))
    groups = []
    for a, b in zip(np.flatnonzero(breaks > 0), np.flatnonzero(breaks < 0), strict=True):
        if b - a < 2:
            continue
        reach = taper(width, a, b)
        length = np.sum(norm(np.diff(edge[a : b + 1], axis=0)))
        if length < 1.6:
            continue
        across = np.column_stack(
            [
                np.full(len(reach), -0.32),
                np.full(len(reach), -0.12),
                0.12 + (reach - 0.12)[:, None] * np.array([0.02, 0.29, 0.63, 0.88, 1.0]),
            ]
        )
        xz = edge[a : b + 1, None] + outward[a : b + 1, None] * across[:, :, None]
        xz, levels = subdivide(xz, actual[a : b + 1])
        extent = norm(xz[:, -1] - xz[:, 1]) - 0.12
        groups.append((a, levels, extent, xz))
    if not groups:
        return []
    probes = np.concatenate([xz.reshape(-1, 2) for *_, xz in groups])
    floor = ground_levels(file, tiles, probes, margin=2.0).reshape(-1, 7)
    offset = 0
    results = []
    used = []
    for a, levels, reach, xz in groups:
        ground = floor[offset : offset + len(xz)]
        offset += len(xz)
        if not np.all(np.isfinite(ground)):
            continue
        result = bank_sheet(xz, ground, levels, reach)
        if not result:
            continue
        xyz, indices, features = result
        _, _, area, gap, _ = intersect(xyz[indices], pavement)
        if np.any((area > 0.000001) & (gap < 0.085)):
            continue
        outline = np.vstack([xz[:, 0], xz[::-1, -1]])
        footprint = sh.Polygon(outline)
        if not footprint.is_valid or any(footprint.intersects(other) for other in used):
            continue
        used.append(footprint)
        clearances = [
            (protected, 4.36),
            (trains, 4.4),
            (tunnels, 8.2),
            (roots, 3.8),
            (existing, 3.8),
        ]
        planting = planting_sites(xyz, features, ground, pavement, clearances)
        patches.append(xyz, [indices, [], []], features, planting, [], None, verge=True)
        tip = rims[int(np.searchsorted(limits, a, side="right")) - 1]
        results.append(
            dict(
                row=tip.road,
                end=tip.end,
                way=tip.way,
                bridge=tip.bridge,
                faces=len(indices),
                plants=len(planting),
                width=round(float(reach.max()), 2),
                area=round(footprint.area, 2),
                rise=round(float(np.max(levels - ground[:, 1])), 2),
            )
        )
    return results
