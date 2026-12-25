"""将路堤边线逐段裁切到实际地形。端点贴地时，两点之间仍可能越过凹槽。"""

from collections import Counter
from dataclasses import replace
import hashlib

import numpy as np
import shapely as sh

from bank_profiles import RoadBank, mesh
from continuity import clips, sweep
from streets import norm


def border(row_count, first=True, last=True):
    """坡脚纵边和首尾两条横边。街区共边处不加横向坡脚。"""
    grid = np.arange(row_count * 5).reshape(-1, 5)
    parts = [np.column_stack((grid[:-1, -1], grid[1:, -1]))]
    if first:
        parts.append(np.column_stack((grid[0, :-1], grid[0, 1:])))
    if last:
        parts.append(np.column_stack((grid[-1, :-1], grid[-1, 1:])))
    return np.concatenate(parts)


def clearance(segments, fragments):
    """同层上各段高差是线性的，在裁切区间两端取最小值足以覆盖整条边。"""
    if not fragments:
        raise ValueError("路堤边线未落入任何地形面")
    data = np.concatenate(fragments)
    order = np.lexsort((data[:, 1], data[:, 0]))
    rows = data[order, 0].astype(int)
    intervals = data[order, 1:]
    length = norm(segments[:, 1, [0, 2]] - segments[:, 0, [0, 2]])
    gaps = sweep(intervals, rows, length)[:, 2]
    dz = segments[rows, 1, 1] - segments[rows, 0, 1]
    level = segments[rows, 0, 1, None] + intervals[:, :2] * dz[:, None]
    depth = np.full(len(segments), np.inf)
    np.minimum.at(depth, rows, np.min(intervals[:, 2:] - level, axis=1))
    return depth, gaps, len(rows)


def ground_trace(filename, segments):
    """按地块流式读取单精度地表。裁切线以外的地形不参与查验。"""
    xz = segments[:, :, [0, 2]]
    index = sh.STRtree(sh.box(*xz.min(axis=1).T, *xz.max(axis=1).T))
    fragments = []
    with filename.open("rb") as stream:
        while True:
            sizes = np.fromfile(stream, "<u4", 2)
            if not len(sizes):
                break
            n, m = map(int, sizes)
            xyz = np.fromfile(stream, "<f4", n * 3).reshape(-1, 3)
            tri = np.fromfile(stream, "<u4", m * 3).reshape(-1, 3)
            corners = xyz[:, [0, 2]]
            if not len(corners) or not len(
                index.query(sh.box(*corners.min(axis=0), *corners.max(axis=0)))
            ):
                continue
            region = corners[tri]
            boxes = sh.box(*region.min(axis=1).T, *region.max(axis=1).T)
            j, i = index.query(boxes)
            if not len(i):
                continue
            # 这里只查基础地面，不按公路的上下层净距筛选。
            parts = clips(segments, xyz[tri].astype(float), i, j, 10000.0)
            take = parts[:, 0] <= 1.0
            if take.any():
                fragments.append(np.column_stack((i[take], parts[take])))
    return clearance(segments, fragments)


def seat_banks(candidates: list[RoadBank], filename, stats):
    """只下调接地边的标高，坡顶、道路和预留净空不动。"""
    if not candidates:
        return []
    groups = [bank.vertices[border(len(bank.profiles))] for bank in candidates]
    depth, gap, _ = ground_trace(filename, np.concatenate(groups))
    offset = 0
    kept = []
    for candidate, group in zip(candidates, groups, strict=True):
        selection = slice(offset, offset + len(group))
        offset += len(group)
        if np.max(gap[selection]) > 0.006 or not np.isfinite(depth[selection]).all():
            stats["missingTerrain"] += 1
            continue
        rows = candidate.profiles
        lower = np.ceil((0.115 - depth[selection]) * 1000).astype(int)
        if np.any(lower > 0):
            edges = border(len(rows))
            movement = np.zeros(len(rows) * 5, dtype=int)
            for column in (0, 1):
                np.maximum.at(movement, edges[:, column], lower)
            rows[:, 4:9] -= movement.reshape(-1, 5)
            candidate.vertices[:] = mesh(rows)[0]
            stats["settledEdges"] += int(np.sum(lower > 0))
            stats["settledVertices"] += int(np.count_nonzero(movement))
        kept.append(candidate)
    return kept


def shoulder_trace(traffic, segments):
    """贴路的内边须埋到对应铺装下面，包含过弯和跨地块的部分。"""
    xz = segments[:, :, [0, 2]]
    i, j = traffic.tree.query(sh.box(*xz.min(axis=1).T, *xz.max(axis=1).T))
    parts = clips(segments, traffic.faces, i, j, 10000.0)
    take = parts[:, 0] <= 1.0
    return clearance(segments, [np.column_stack([i[take], parts[take]])])


def inset_ends(rows, first, last):
    """斜交路缘的内侧端点偶尔伸过收口线。只沿边收回超出的长度，保留坡脚和道路坐标。"""
    result = rows.copy()
    for tip, neighbor, gap in ((0, 1, first), (-1, -2, last)):
        if gap <= 0.006:
            continue
        axis = rows[neighbor, :2] - rows[tip, :2]
        length = np.linalg.norm(axis)
        if length > gap * 1000 + 60:
            result[tip, :2] += np.rint(axis * ((gap * 1000 + 10) / length)).astype(int)
    return result


def seat_shoulders(candidates: list[RoadBank], traffic, stats):
    if not candidates:
        return []

    def inner(xyz):
        return np.stack((xyz[:-5:5], xyz[5::5]), axis=1)

    segments = [inner(bank.vertices) for bank in candidates]
    cover, gaps, _ = shoulder_trace(traffic, np.concatenate(segments))
    result = []
    offset = 0
    for candidate, group in zip(candidates, segments, strict=True):
        selection = slice(offset, offset + len(group))
        offset += len(group)
        gap = gaps[selection]
        if gap.max() <= 0.006 and cover[selection].min() >= 0.12:
            result.append(candidate)
            continue
        profiles = inset_ends(candidate.profiles, gap[0], gap[-1])
        points, faces, _ = mesh(profiles)
        a, b, c = points[faces].transpose(1, 0, 2)
        overlap, miss, _ = shoulder_trace(traffic, inner(points))
        if (
            np.max(miss) > 0.006
            or not np.isfinite(overlap).all()
            or np.min(overlap) < 0.12
            or np.any(np.cross(b - a, c - a)[:, 1] < 0.00001)
        ):
            stats["limitedShoulder"] += 1
            continue
        stats["adjustedShoulders"] += 1
        footprint = sh.Polygon(np.vstack((points[::5, [0, 2]], points[::-5, [0, 2]])))
        length = norm(np.diff(points[::5, [0, 2]], axis=0)).sum()
        result.append(
            replace(
                candidate,
                footprint=footprint,
                vertices=points,
                faces=faces,
                profiles=profiles,
                length=length,
            )
        )
    return result


def check_feet(plan, filename, traffic):
    """从实际下发的横断面重建外边。重复一遍的断面只允许出现在地块衔接处。"""
    strips = [
        np.asarray(packed, dtype=int).reshape(-1, 10)
        for _, site in sorted(plan.get("sites", {}).items())
        for packed in site.get("portalGround", {}).get("verges", [])
    ]
    if not strips:
        return dict(
            strips=0,
            edges=0,
            intervals=0,
            seams=0,
            uncovered=0,
            exposed=0,
            shoulders=0,
            shoulderIntervals=0,
            loose=0,
        )
    # 一棵植物仅归属一侧地块，分块时保留坡度和草被权重。
    ends = Counter()
    for rows in strips:
        for tip in (rows[0], rows[-1]):
            ends[(*tip[:9], tip[9] & 127)] += 1
    if max(ends.values()) > 2:
        raise ValueError("高路堤存在重复地块")
    parts = []
    shoulders = []
    digest = hashlib.sha256()
    for rows in strips:
        first, last = (ends[(*tip[:9], tip[9] & 127)] == 1 for tip in (rows[0], rows[-1]))
        vertices, faces, plants = mesh(rows)
        digest.update(vertices.astype("<f4").tobytes())
        digest.update(faces.astype("<u4").tobytes())
        digest.update(plants.astype("<u4").tobytes())
        parts.append(vertices[border(len(rows), first, last)])
        shoulders.append(np.stack((vertices[:-5:5], vertices[5::5]), axis=1))
    depth, gaps, intervals = ground_trace(filename, np.concatenate(parts))
    cover, under, checks = shoulder_trace(traffic, np.concatenate(shoulders))
    return dict(
        strips=len(parts),
        meshSHA256=digest.hexdigest(),
        seams=sum(count == 2 for count in ends.values()),
        edges=len(depth),
        intervals=intervals,
        exposed=int(np.count_nonzero(depth < 0.10)),
        uncovered=int(np.count_nonzero((gaps > 0.006) | ~np.isfinite(depth))),
        minimumEmbed=round(float(depth.min()), 6),
        maximumGap=round(float(gaps.max()), 6),
        shoulders=len(cover),
        shoulderIntervals=checks,
        loose=int(np.count_nonzero((under > 0.006) | (cover < 0.12) | ~np.isfinite(cover))),
        minimumCover=round(float(cover.min()), 6),
        maximumShoulderGap=round(float(under.max()), 6),
    )
