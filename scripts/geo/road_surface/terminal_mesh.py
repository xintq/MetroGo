"""在电车街终点接回普通道路。把原始三角网的重叠区顶点作为高度约束，避免两次叠铺和露土。"""

from terminal_profiles import FRONT, MOTOR, blend
import numpy as np
import shapely as sh
import triangle
from scipy import sparse
import clarabel as cl
from surfaces import heights_at


def round_divider(inner, center, start):
    """分幅处用半圆岛头代替两条几乎重合的边，避免草地尖刺伸到铺装中央。"""
    separation = inner[1] - inner[-1]
    widths = np.linalg.norm(separation, axis=1)
    index = np.flatnonzero((np.arange(len(widths)) > start) & (widths >= 2.45))[0]
    tip = (inner[1][index] + inner[-1][index]) * 0.5
    lateral = separation[index] * 0.5
    tangent = lateral[[1, 0]] * [1.0, -1.0]
    if tangent @ (center[index + 1] - center[index - 1]) < 0:
        tangent *= -1.0
    angle = np.linspace(0.0, np.pi * 0.5, 10)
    arc = tip - np.cos(angle)[:, None] * tangent
    radius = np.sin(angle)[:, None] * lateral
    for side in (-1, 1):
        inner[side] = np.vstack(
            (center[: index - 3], arc + side * radius, inner[side][index + 1 :])
        )


def outline(t):
    """站台侧沿用电车街全宽，远端分别接两条真实车道。小平岛路在转弯后才分幅。"""
    lanes = {s: t.vehicle(s) for s in (-1, 1)}
    length = t.length
    width = 1.57 if t.xinggong_201 else (2.70 if t.xiaoping else 2.87)
    shapes = []
    edges = []
    center = (lanes[1] + lanes[-1]) * 0.5
    use = np.arange(0, length * 2 + 1, 2)
    s = use * 0.5
    inner, outer = {}, {}
    begin = 91 if t.xiaoping else 7
    for side in (-1, 1):
        coords = lanes[side]
        points = coords[use].copy()
        tangent = np.gradient(coords, axis=0)[use]
        normal = tangent[:, [1, 0]] * [-1.0, 1.0]
        normal *= side / np.linalg.norm(normal, axis=1)[:, None]
        normal[0] = [0.0, side]
        shoulder = width + (FRONT - MOTOR - width) * (1.0 - blend(s / 15.0))
        outer[side] = points + normal * shoulder[:, None]
        inside = points - normal * width
        weight = blend((s - begin) / (length - begin - 5.0))
        inner[side] = center[use] + weight[:, None] * (inside - center[use])
    round_divider(inner, center[use], begin)
    for side in (-1, 1):
        exterior, middle = outer[side], inner[side]
        entrance = sh.LineString([exterior[-1], middle[-1]])
        exit_row = sh.get_coordinates(
            sh.line_interpolate_point(entrance, np.linspace(0.0, 1.0, 21), normalized=True)
        )
        loop = np.vstack((exterior, exit_row[1:-1], middle[::-1]))
        shape = sh.Polygon(loop)
        if not shape.is_valid:
            raise ValueError(f"{t.key} 车道 {side} 接口轮廓错误 {sh.is_valid_reason(shape)}")
        shapes.append(shape)
        edges.append(entrance)
    total = sh.union_all(shapes)
    if total.geom_type != "Polygon":
        raise ValueError((total.geom_type, t.key))
    return total, edges, lanes


def mesh(shape):
    ring = sh.get_coordinates(shape.exterior)[:-1]
    k = np.arange(len(ring))
    plan = triangle.triangulate(
        dict(vertices=ring, segments=np.column_stack((k, np.roll(k, -1)))), "pq24a2Q"
    )
    return plan["vertices"], plan["triangles"].astype(int)


def matrix(rows, cols, values, n):
    return sparse.coo_matrix(
        (values.ravel(), (rows.ravel(), cols.ravel())), shape=(rows.max() + 1, n)
    ).tocsr()


def projected_mesh(t, shape, p):
    xz, indices = mesh(shape)
    xyz = t.xy(xz)
    triangles = xyz[indices]
    polygons = sh.polygons(triangles)
    g = t.ground.level(xyz)
    h = p.level(xyz)
    return xz, indices, xyz, triangles, polygons, g, h


def barycentric(tris, points):
    a, b, c = tris.transpose(1, 0, 2)
    det = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1])
    v = points - a
    u = (v[:, 0] * (c[:, 1] - a[:, 1]) - v[:, 1] * (c[:, 0] - a[:, 0])) / det
    w = (v[:, 1] * (b[:, 0] - a[:, 0]) - v[:, 0] * (b[:, 1] - a[:, 1])) / det
    return np.column_stack((1.0 - u - w, u, w))


def support_constraints(t, obstacle, polys, indices, n, shape, soil=False):
    i, j = obstacle.index.query(polys, predicate="intersects")
    cover = sh.intersection(polys[i], obstacle.index.geometries[j])
    p, owner = sh.get_coordinates(cover, return_index=True)
    k = i[owner]
    z = heights_at(obstacle.faces[j[owner]], p)
    q = sh.get_coordinates(polys).reshape(-1, 4, 2)[:, :3]
    coords = barycentric(q[k], p)
    rows = np.repeat(np.arange(len(p)), 3)
    mapping = matrix(rows, indices[k], coords, n)
    local = t.uv(p)
    dist = sh.distance(sh.points(local), shape.boundary)
    extra = np.full_like(z, 0.058) if soil else 0.010 + 0.052 * blend(dist / 2.5)
    return mapping, z + extra, local, dist


def gradient(indices, uvw):
    vec = uvw[indices]
    a, b, c = vec.transpose(1, 0, 2)
    det = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1])
    grad = (np.roll(vec, -1, axis=1) - np.roll(vec, -2, axis=1))[:, :, [1, 0]] * [1.0, -1.0]
    grad /= det[:, None, None]
    rows = np.repeat(np.arange(len(indices)), 3)
    return [matrix(rows, indices, grad[:, :, i], len(uvw)) for i in [0, 1]]


def fit(t, p, shape, gates):
    """保持实际出入口高度，约束十二个方向的最大坡度，惩罚相邻三角形的折角。"""
    xz, idx, xy, tri, polys, g, h = projected_mesh(t, shape, p)
    n = len(xz)
    exitline = sh.union_all(gates)
    origin = abs(xz[:, 0] - t.start) < 0.0001
    end = sh.distance(sh.points(xz), exitline) < 0.0001
    if not np.all(np.isfinite(h[end])):
        raise ValueError(f"{t.key} 车道没有接回实际铺装")
    if np.max(g[origin]) > t.y - 0.058 or np.max(np.nan_to_num(h[origin], nan=-1e6)) > t.y - 0.088:
        raise ValueError(f"{t.key} 站前路缘、地形或原路面高度有误")
    start = t.y
    target = np.full(n, start)
    if t.xiaoping:
        target = np.interp(
            xz[:, 0],
            [t.start, 45, 65, 84, 100, 122, 140],
            [t.y, 10.94, 11.85, 13.07, 13.36, 13.28, 12.77],
        )
    else:
        target = t.y + (np.nanmean(h[end]) - t.y) * blend((xz[:, 0] - t.start) / (t.exit - t.start))
    dx, dz = gradient(idx, xz)
    edges = np.sort(np.vstack((idx[:, [0, 1]], idx[:, [0, 2]], idx[:, [1, 2]])), axis=1)
    perm = np.lexsort((edges[:, 0], edges[:, 1]))
    yes = np.flatnonzero((np.diff(edges[perm], axis=0) == 0).all(axis=1))
    first = perm[yes] % len(idx)
    second = perm[yes + 1] % len(idx)
    # 惩罚相邻三角面坡向差，同时贴合实测的两端路面。
    mx = dx[first] - dx[second]
    mz = dz[first] - dz[second]
    cost = sparse.eye(n) + (dx.T @ dx + dz.T @ dz) * 2.5 + (mx.T @ mx + mz.T @ mz) * 67
    lock = np.flatnonzero(origin | end)
    keep = sparse.eye(n, format="csr")[lock]
    levels = np.where(origin[lock], t.y, h[lock] + 0.012)
    # 两个出口接入实绘车道。其余车道有约一厘到六厘米的铺装厚度，地表另留沉降余量。
    blocks = [keep]
    bounds = [levels - start]
    gradient_target = start - target
    for layer in [p, t.ground]:
        m, z, position, dist = support_constraints(
            t, layer, polys, idx, n, shape, soil=layer is t.ground
        )
        blocks.append(-m)
        bounds.append(start - z)
        if layer is p:
            border = (dist < 0.000005) & (position[:, 0] > t.start + 6)
            controls = m[border]
            cost += 250.0 * (controls.T @ controls)
            gradient_target += 250.0 * (controls.T @ (start - z[border] - 0.002))
    for a in np.linspace(0, 2 * np.pi, 12, endpoint=False):
        blocks.append(dx * np.sin(a) + dz * np.cos(a))
        bounds.append(np.full(dx.shape[0], 0.145))
    A = sparse.vstack(blocks, format="csc")
    y = np.concatenate(bounds)
    options = cl.DefaultSettings()
    options.verbose = False
    options.max_threads = 1
    result = cl.DefaultSolver(
        sparse.triu(cost, format="csc"),
        gradient_target,
        A,
        y,
        [cl.ZeroConeT(len(lock)), cl.NonnegativeConeT(len(y) - len(lock))],
        options,
    ).solve()
    if not str(result.status).endswith("Solved"):
        raise ArithmeticError(f"{t.key} 接坡约束不满足 {result.status}")
    values = np.asarray(result.x) + start
    verts = np.column_stack((xy[:, 0], values, xy[:, 1]))
    return verts, idx
