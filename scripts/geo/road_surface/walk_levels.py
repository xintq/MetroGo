"""用整条开口两边的实际标高收顺步道。不改变道路、球场或停车区的高度。"""

import numpy as np
import shapely as sh
from scipy.optimize import linprog

from surfaces import heights_at


def contact_heights(xz, heights, surface):
    """投到邻近铺装的边界。多层道路按高度分开，不把地面步道接到桥上。"""
    points = sh.points(xz)
    i, j = surface.index.query(points, predicate="dwithin", distance=0.058)
    if not len(i):
        return []
    lines = sh.shortest_line(points[i], surface.index.geometries[j])
    where = sh.get_coordinates(sh.get_point(lines, 1))
    elevation = heights_at(surface.faces[j], where)
    gap = abs(heights[i] - elevation)
    order = np.lexsort((gap, sh.length(lines)))
    close = {}
    for k in order:
        if gap[k] < 0.32:
            close.setdefault(int(i[k]), float(elevation[k]))
    return list(close.items())


def center_targets(xz, faces, ends, first, last):
    """斜交时开口两角可能高度不同，通行中心也要独立约束。"""
    triangles = xz[faces]
    points = sh.polygons(triangles)
    centers = np.asarray(ends).reshape(-1, 2)
    targets = []
    for tip, neighbor, surface in (
        (centers[0], centers[1], first),
        (centers[-1], centers[-2], last),
    ):
        axis = neighbor - tip
        axis /= np.linalg.norm(axis)
        position = tip + axis * 0.06
        matches = np.flatnonzero(sh.intersects_xy(points, *position))
        level = surface.level(np.array([tip - axis * 0.06]))[0]
        if not len(matches) or not np.isfinite(level):
            continue
        i = matches[0]
        weights = np.linalg.solve(np.vstack((triangles[i].T, np.ones(3))), np.r_[position, 1.0])
        row = np.zeros(len(xz))
        row[faces[i]] = weights
        targets.append((row, level))
    return targets


def join_walk(patch, ground, street, field=None):
    """先把入口高差降到尽可能小，再限制步道自身的纵坡与横坡。"""
    vertices = np.asarray(patch["vertices"]).reshape(-1, 3)
    faces = np.asarray(patch["faces"]).reshape(-1, 3)
    xz = vertices[:, [0, 2]] / 256
    old = vertices[:, 1] * 0.001 + 0.032
    floor = ground.level(xz)
    fixed = contact_heights(xz, old, street)
    if field is not None:
        fixed.extend(contact_heights(xz, old, field))
    if len(fixed) < 2:
        return
    centers = center_targets(xz, faces, patch["ends"], street, field or street)
    if len(centers) != 2:
        return
    # 让每个三角形的坡度在 16 个方向上均受约束。比只约束中心线更能抑制斜接时的尖角。
    plane = xz[faces[:, 1:]] - xz[faces[:, :1]]
    grad = np.linalg.solve(
        plane, np.broadcast_to([[-1.0, 1.0, 0.0], [-1.0, 0.0, 1.0]], (len(faces), 2, 3))
    )
    angle = np.arange(16) * np.pi / 8
    limits = np.array([np.cos(angle), np.sin(angle)]).T @ grad
    n = len(old)
    m = 16 * len(faces)
    # 变量为各点相对原步道的改高量、最大入口高差和相邻点的最大附加坡差。
    A = np.zeros((m, n + 2))
    A[np.arange(m)[:, None], np.repeat(faces, 16, axis=0)] = limits.reshape(-1, 3)
    b = 0.147 - A[:, :n] @ old
    curb = np.zeros((2 * (len(fixed) + len(centers)), n + 2))
    bound = np.empty(len(curb))
    for k, (i, y) in enumerate(fixed):
        curb[2 * k : 2 * k + 2, i] = [1.0, -1.0]
        bound[2 * k : 2 * k + 2] = [y - old[i], old[i] - y]
    curb[:, n] = -1.0
    # 让中心和两侧共同约束坡口。中心高差不得大于原先的值。
    for k, (row, y) in enumerate(centers, len(fixed)):
        target = y - row @ old
        curb[2 * k : 2 * k + 2, :n] = np.stack((row, -row))
        curb[2 * k : 2 * k + 2, n] = -0.18
        bound[2 * k : 2 * k + 2] = [target, -target]
    edges = np.unique(np.sort(faces[:, [0, 1, 1, 2, 2, 0]].reshape(-1, 2), axis=1), axis=0)
    length = np.linalg.norm(xz[edges[:, 0]] - xz[edges[:, 1]], axis=1)
    smooth = np.zeros((2 * len(edges), n + 2))
    j = np.arange(len(edges))
    smooth[j, edges[:, 0]] = 1.0
    smooth[j, edges[:, 1]] = -1.0
    smooth[len(edges) :] = -smooth[: len(edges)]
    smooth[:, -1] = -np.tile(length, 2)
    bounds = [(y + 0.032 - h, y + 1.15 - h) for y, h in zip(floor, old, strict=True)]
    bounds.extend([(0.0, 0.152), (0.0, None)])
    result = linprog(
        np.r_[np.zeros(n), 1.0, 0.07],
        np.vstack([A, curb, smooth]),
        np.r_[b, bound, np.zeros(len(smooth))],
        bounds=bounds,
        method="highs",
    )
    if not result.success:
        return
    level = np.rint((old + result.x[:n] - 0.032) * 1000).astype(int)
    dy = abs(level[edges[:, 0]] - level[edges[:, 1]]) * 0.001
    valid = length > 0.11
    grade = np.max(dy[valid] / length[valid])
    before = max(abs(old[i] - h) for i, h in fixed)
    after = max(abs(level[i] * 0.001 + 0.032 - h) for i, h in fixed)
    center_before = max(abs(row @ old - y) for row, y in centers)
    center_after = max(abs(row @ (level * 0.001 + 0.032) - y) for row, y in centers)
    if grade > 0.157 or after >= before or center_after > center_before:
        return
    vertices[:, 1] = level
    patch["vertices"] = vertices.ravel().tolist()
    patch["grade"] = round(float(grade), 5)
    patch["fill"] = int(np.max(level - np.rint(floor * 1000)))
    patch.pop("plane", None)
