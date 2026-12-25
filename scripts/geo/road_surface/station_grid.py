"""对站外俯视的机动车道做局部纵横坡优化。拟合地形面自身，路缘始终与车道路床共面。"""

import math

import numpy as np
import shapely as sh
from scipy.optimize import linprog
from scipy.sparse import coo_matrix, csr_matrix, eye, hstack, vstack
from scipy.spatial import cKDTree

from survey import grid_delta, tile_uv, tile_points, interpolate
from bake import pack, sew
from streets import norm


def motor_sections(tiles, radius=553.0):
    routes = []
    for tile in tiles.values():
        raised = set(tile.get("stationDeckLinks", ()))
        for bridge in tile.get("stationDecks", ()):
            raised.update(bridge["rows"])
        for i, row in enumerate(tile["r"]):
            if i in raised or row[0] < 3.6 or not row[7]:
                continue
            routes.append(row[:8])
    data = np.asarray(routes).reshape(-1, 8)
    centers = (data[:, [1, 3]] + data[:, [4, 6]]) * 0.5
    use = (norm(data[:, [1, 3]] - data[:, [4, 6]]) >= 0.70) & (norm(centers) <= radius)
    return data[use], norm(centers[use]) <= 520.0


class Grid:
    """按瓦片的绝对行列位置合并共边。单元沿右上到左下分成两片，和浏览器相同。"""

    def __init__(self, tiles):
        self.tiles = tiles
        bases = np.array([list(map(int, k.split("-")[-2:])) for k in tiles])
        self.tiles_xy = bases - bases.min(axis=0)
        ds = {tile["slopes"]["divisions"] for tile in tiles.values() if tile.get("slopes")}
        assert len(ds) <= 1 and all(len(t["e"]) == 4225 for t in tiles.values())
        self.d = next(iter(ds), 8)
        self.n = self.d * 64
        self.stride = (int(self.tiles_xy[:, 0].max()) + 1) * self.n + 1
        self.delta = {
            k: grid_delta(tile)
            if "slopes" in tile
            else np.zeros((self.n + 1, self.n + 1), np.int16)
            for k, tile in tiles.items()
        }
        self.raw = {k: np.asarray(t["e"]).reshape(65, 65) * 0.2 for k, t in tiles.items()}
        self.origins = self.tiles_xy * self.n
        self.bases = self.origins[:, 1] * self.stride + self.origins[:, 0]

    def observe(self, xy):
        """返回原地面和重心系数，行是道路位置，列是能影响这些位置的独立顶点。"""
        flat = xy.reshape(-1, 2)
        data = np.full((len(flat), 4), -1, dtype=np.int64)
        weight = np.zeros((len(flat), 4))
        level = np.zeros(len(flat))
        for (key, tile), base in zip(self.tiles.items(), self.bases):
            uv = tile_uv(tile["c"], flat)
            rows = np.flatnonzero(((uv >= -1.0e-7) & (uv <= 1.0 + 1.0e-7)).all(axis=1))
            if not len(rows):
                continue
            local = np.clip(uv[rows], 0.0, 1.0)
            level[rows] = (
                interpolate(self.raw[key], local) + interpolate(self.delta[key], local) * 0.01
            )
            cell = np.minimum((local * self.n).astype(int), self.n - 1)
            u, v = (local * self.n - cell).T
            weight[rows] = np.column_stack(
                (
                    np.maximum(0.0, 1.0 - u - v),
                    np.minimum(u, 1.0 - v),
                    np.minimum(v, 1.0 - u),
                    np.maximum(0.0, u + v - 1.0),
                )
            )
            low = base + cell[:, 1] * self.stride + cell[:, 0]
            data[rows] = low[:, None] + np.array([0, 1, self.stride, self.stride + 1])
        if np.any(data < 0):
            raise ValueError(f"{(data[:, 0] < 0).sum()} 个站区测点在地图外")
        self.ids, columns = np.unique(data.ravel(), return_inverse=True)
        row = np.repeat(np.arange(len(flat)), 4)
        matrix = coo_matrix(
            (weight.ravel(), (row, columns)), shape=(len(flat), len(self.ids))
        ).tocsr()
        matrix.eliminate_zeros()
        return level.reshape(xy.shape[:-1]), matrix

    def coordinates(self):
        y, x = np.divmod(self.ids, self.stride)
        self.local = []
        points = np.zeros((len(x), 2))
        levels = np.zeros(len(x))
        self.freeze = np.zeros(len(x), bool)
        groups = set(map(tuple, self.tiles_xy))
        for (key, tile), (u, v), (a, b) in zip(self.tiles.items(), self.origins, self.tiles_xy):
            mask = (x >= u) & (x <= u + self.n) & (y >= v) & (y <= v + self.n)
            idx = np.flatnonzero(mask)
            col, row = x[idx] - u, y[idx] - v
            self.local.append((key, idx, col, row))
            uv = np.column_stack((col, row)) / self.n
            points[idx] = tile_points(tile["c"], *uv.T)
            levels[idx] = interpolate(self.raw[key], uv) + self.delta[key][row, col] * 0.01
            for neighbor, border in [
                ((a - 1, b), col == 0),
                ((a + 1, b), col == self.n),
                ((a, b - 1), row == 0),
                ((a, b + 1), row == self.n),
            ]:
                if neighbor not in groups:
                    self.freeze[idx[border]] = True
        return points, levels

    def overlay(self, offset):
        """独立路床仅存有抬升量的单元。跨块边缘沿用同一厘米值。"""
        surfaces = {}
        for key, idx, col, row in self.local:
            if not offset[idx].any():
                continue
            base = self.tiles[key]
            grid = self.delta[key].astype(np.int32)
            grid[row, col] += offset[idx]
            patch = {"e": base["e"]}
            pack(patch, grid, self.d)
            before = base.get("slopes", {}).get("cells", {})
            after = patch.get("slopes", {}).get("cells", {})
            cells = {k: v for k, v in after.items() if v != before.get(str(k), before.get(k))}
            for k in before:
                if int(k) not in after:
                    cells[int(k)] = [0] * (self.d + 1) ** 2
            surfaces[key] = dict(divisions=self.d, cells=cells)
        return surfaces

    def write(self, offset):
        for key, idx, col, row in self.local:
            self.delta[key][row, col] += offset[idx]
        sew(self.delta)
        for key, tile in self.tiles.items():
            if self.delta[key].any():
                pack(tile, self.delta[key], self.d)
            else:
                tile.pop("slopes", None)


def supports(grid, active):
    # 只有与实际楼基相交的三角形才受约束。对角线、外墙和地面交点共同决定楼基高低点。
    houses = []
    bands = []
    for tile in grid.tiles.values():
        for j, row in enumerate(tile["b"]):
            pieces = tile.get("terraces", {}).get(str(j))
            if not pieces:
                pieces = [[v for v in tile["footings"][2 * j : 2 * j + 2]] + row[2:]]
            for lower, upper, *ring in pieces:
                polygon = sh.Polygon(np.asarray(ring).reshape(-1, 2))
                houses.append(polygon if polygon.is_valid else sh.make_valid(polygon))
                bands.append([lower * 0.01, upper * 0.01])
    total = int(active.sum())
    if not houses:
        return csr_matrix((0, total)), np.empty(0)
    tree = sh.STRtree(houses)
    n = grid.n
    cols = np.full(len(active), -1)
    cols[active] = np.arange(total)
    blocks = []
    floors = []
    ceilings = []
    for (name, idx, x, z), base in zip(grid.local, grid.bases):
        chosen = active[idx]
        if not chosen.any():
            continue
        tile = grid.tiles[name]
        u = x[chosen, None] + [0, -1, 0, -1]
        v = z[chosen, None] + [0, 0, -1, -1]
        keep = (u >= 0) & (u < n) & (v >= 0) & (v < n)
        j, i = np.divmod(np.unique(v[keep] * n + u[keep]), n)
        # 依次生成两片细三角形，提取与每段楼基的实际交集。
        a = (i[:, None] + [0, 1, 0, 1])[:, [0, 1, 2, 1, 3, 2]].reshape(-1, 3)
        b = (j[:, None] + [0, 0, 1, 1])[:, [0, 1, 2, 1, 3, 2]].reshape(-1, 3)
        d = base + b * grid.stride + a
        look = np.searchsorted(grid.ids, d)
        look = np.minimum(look, len(grid.ids) - 1)
        local = np.where(grid.ids[look] == d, cols[look], -1)
        use = np.any(local >= 0, axis=1)
        a, b, local = a[use], b[use], local[use]
        xyz = tile_points(tile["c"], a.ravel() / n, b.ravel() / n).reshape(-1, 3, 2)
        triangles = sh.polygons(xyz)
        i, j = tree.query(triangles, predicate="intersects")
        if not len(i):
            continue
        xy, part = sh.get_coordinates(
            sh.intersection(triangles[i], tree.geometries[j]), return_index=True
        )
        tri = i[part]
        basis = xyz[tri]
        lhs = basis[:, 1:, :] - basis[:, 0:1, :]
        w = np.linalg.solve(lhs.transpose(0, 2, 1), (xy - basis[:, 0])[:, :, None])[:, :, 0]
        weights = np.column_stack((1.0 - w.sum(axis=1), w))
        source = (
            interpolate(grid.raw[name], np.column_stack((a.ravel(), b.ravel())) / n).reshape(-1, 3)
            + grid.delta[name][b, a] * 0.01
        )
        level = (weights * source[tri]).sum(axis=1)
        low, high = np.asarray(bands)[j[part]].T
        row, col = np.nonzero((local[tri] >= 0) & (weights > 1.0e-9))
        matrix = coo_matrix(
            (weights[row, col], (row, local[tri[row], col])), shape=(len(tri), total)
        ).tocsr()
        remain = matrix.getnnz(axis=1) > 0
        blocks.append(matrix[remain])
        floors.append(np.maximum(0, (level - low)[remain]))
        ceilings.append(np.maximum(0, (high - level)[remain]))
    if not blocks:
        return csr_matrix((0, total)), np.empty(0)
    matrix = vstack(blocks, format="csr")
    return vstack((matrix, -matrix), format="csr"), np.r_[
        np.concatenate(ceilings), np.concatenate(floors)
    ]


def protect_water(grid):
    for name, idx, x, z in grid.local:
        tile = grid.tiles[name]
        clipped = tile.get("shore", {}).get("skip", [])
        if not clipped:
            continue
        avoid = np.zeros_like(grid.delta[name], bool)
        for half in clipped:
            row, col = divmod(half // 2, 64)
            a = np.arange(grid.d + 1)
            mask = a[None, :] + a[:, None]
            area = np.s_[
                row * grid.d : (row + 1) * grid.d + 1, col * grid.d : (col + 1) * grid.d + 1
            ]
            avoid[area] |= (mask >= grid.d) if half % 2 else (mask <= grid.d)
        grid.freeze[idx[avoid[z, x]]] = True


def protected(area, grid, points, level, integrated):
    # 保留建筑占地与台地外廓，以及固定支座与桥头的原地面标高。
    polygons = []
    spans = []
    fixed = []
    for tile in grid.tiles.values():
        for row in tile["b"]:
            if len(row) > 7 and not tile.get("footings"):
                polygons.append(sh.Polygon(np.asarray(row[2:]).reshape(-1, 2)))
        for court in tile.get("courts", []):
            polygons.append(sh.Polygon(np.asarray(court["outline"]).reshape(-1, 2)))
        for _, x, z, turn, half, reach, *_ in tile.get("aprons", []):
            c, s = math.cos(turn * 0.0001), math.sin(turn * 0.0001)
            corners = np.array([[-half, -15], [half, -15], [half, reach], [-half, reach]])
            coords = (corners @ np.array([[c, -s], [s, c]]) + [x, z]) * 0.01
            polygons.append(sh.Polygon(coords))
        for road in tile.get("stationDecks", []):
            src = np.asarray(road["points"]).reshape(-1, 5)[:, [0, 2]] * 0.01
            fixed.extend(src[[0, -1]])
            spans.append(sh.buffer(sh.LineString(src), road["width"] * 0.5 + 1.6))
    fixed.append([0.0, 0.0])
    fixed.extend([[x, z] for _, x, _, z in area.get("exits", [])])
    protect_water(grid)
    locks = grid.freeze.copy()
    # 最远角沿地形三角形的对角线计算。每块地基下的插值节点保持原值。
    distance = math.sqrt(2.0) * 2240 / grid.n + 0.12
    for collection in [polygons, [] if integrated else spans]:
        if not collection:
            continue
        i, _ = sh.STRtree(collection).query(
            sh.points(points), predicate="dwithin", distance=distance
        )
        locks[i] = True
    locks |= cKDTree(np.array(fixed)).query(points)[0] < distance
    if integrated:
        for tile in grid.tiles.values():
            for road in tile.get("stationDecks", ()):
                p = np.asarray(road["points"]).reshape(-1, 5) * 0.01
                # 保护离地较近的板底、桥头和已放置的桥墩。
                tree = sh.LineString(p[:, [0, 2]])
                s = sh.line_locate_point(tree, sh.points(points))
                h = np.interp(s, p[:, 3], p[:, 1])
                gap = sh.distance(tree, sh.points(points)) - road["width"] * 0.5
                locks |= (gap < distance + 0.36) & (
                    (h - level < 4.0) | (s < 5.6) | (s > p[-1, 3] - 5.6)
                )
                for meter, off, foot in road["overpass"]["piers"]:
                    pos = sh.line_interpolate_point(tree, meter)
                    locks |= norm(points - np.array([pos.x, pos.y])) < distance + abs(off) + 1.2
    for rail in [area.get("rail"), *area.get("connections", [])]:
        if not rail:
            continue
        pos = np.asarray(rail["rows"])[:, :3]
        gap, idx = cKDTree(pos[:, [0, 2]]).query(points)
        locks |= (gap < 14.0) & (pos[idx, 1] - level < 9.5)
    return locks


def survey(grid, roads):
    a = roads[:, [1, 3]]
    b = roads[:, [4, 6]]
    length = norm(b - a)
    axis = a[:, None, :] + (b - a)[:, None, :] * np.linspace(0, 1, 9)[None, :, None]
    right = (b - a)[:, [1, 0]] * [-1.0, 1.0] * (roads[:, 0] * 0.5 / length)[:, None]
    xy = np.stack((axis, axis - right[:, None, :], axis + right[:, None, :]), axis=1)
    heights, matrix = grid.observe(xy)
    ids = np.arange(heights.size).reshape(heights.shape)
    # 中线每段九个位置检查纵向坡度，同时对左右路缘检查横向高差。
    first = np.column_stack((ids[:, 0, :-1], ids[:, 1, :]))
    second = np.column_stack((ids[:, 0, 1:], ids[:, 2, :]))
    baseline = heights.ravel()[second] - heights.ravel()[first]
    span = np.where(np.arange(17) < 8, length[:, None] * 0.125, roads[:, 0, None])
    delta = matrix[second.ravel()] - matrix[first.ravel()]
    delta.eliminate_zeros()
    return baseline, span, delta


def symmetric(block, delta, limit):
    return vstack((block, -block), format="csr"), np.r_[limit - delta, limit + delta]


def neighbors(grid, xy, active):
    ids = grid.ids
    before = []
    after = []
    for k in [1, grid.stride, grid.stride - 1]:
        nxt = np.searchsorted(ids, ids + k)
        valid = ids[np.minimum(nxt, len(ids) - 1)] == ids + k
        i = np.flatnonzero(valid)
        link = active[i] | active[nxt[i]]
        before.append(i[link])
        after.append(nxt[i[link]])
    first = np.concatenate(before)
    last = np.concatenate(after)
    edge_length = norm(xy[first] - xy[last])
    identity = eye(len(ids), format="csr")
    edge = (identity[first] - identity[last])[:, active]
    return edge, edge_length


def fit(area, *, refine=False, integrated=False):
    """第一次平顺路缘和车道，第二次向陡坡相连街道借用更长的接坡距离。"""
    radius = 61.0 if refine else (56.0 if integrated else 38.0)
    grid = Grid(area["tiles"])
    roads, near = motor_sections(grid.tiles)
    if not near.any():
        return
    base, length, matrix = survey(grid, roads)
    peak = np.max(abs(base) / length, axis=1)
    if np.max(peak[near], initial=0.0) <= (0.2 if refine else 0.19):
        return
    bad = (peak > (0.192 if refine else 0.181)) & near
    xy, level = grid.coordinates()
    locks = protected(area, grid, xy, level, integrated)
    centers = (roads[bad][:, [1, 3]] + roads[bad][:, [4, 6]]) * 0.5
    dist = cKDTree(centers).query(xy)[0]
    active = (dist < radius) & ~locks
    size = int(active.sum())
    if not size:
        return
    matrix = matrix[:, active]
    matrix.eliminate_zeros()
    selected = matrix.getnnz(axis=1) > 0
    values = base.ravel()[selected]
    run = length.ravel()[selected]
    terms = matrix[selected]
    # 分档增加陡坡的代价。硬约束限制每个测点，避免用相邻路口的新陡坎抵消旧陡坎。
    target = (np.arange(base.size) % 17 < 8)[selected]
    aim = run * (np.where(target, 0.155, 0.091) if refine else np.where(target, 0.136, 0.075))
    hard = np.maximum(abs(values), run * (0.191 if refine else 0.185))
    tough = run * 0.189 if refine else np.maximum(np.minimum(abs(values), run * 0.19), run * 0.184)
    M, b = symmetric(terms, values, aim)
    N, c = symmetric(terms, values, tough)
    severe, big = symmetric(terms, values, run * (0.215 if refine else 0.249))
    steep, guard = symmetric(terms, values, run * (0.262 if refine else 0.316))
    # 平顺项防止单个测点生成孤立的坑。只连接真正相邻的网格节点。
    edge, edge_length = neighbors(grid, xy, active)
    P, d = symmetric(edge, np.zeros(len(edge_length)), 0.08 * edge_length)
    I = eye(size, format="csr")
    J, e = symmetric(I, np.zeros(size), 0.0)
    constraint = vstack([M, N, severe, steep, P, J], format="csr")
    goals = np.r_[b, c, big, guard, d, e]
    cost = np.r_[
        np.tile(0.73 / np.maximum(run, 0.5), 2),
        np.tile(90.0 / np.maximum(run, 0.4), 2),
        np.tile(200.0 / np.maximum(run, 0.4), 2),
        np.tile(1000.0 / np.maximum(run, 0.4), 2),
        np.full(len(d), 0.32),
        np.full(len(e), 1.0),
    ]
    budget = 9.8 if refine else 8.5
    feather = 26.0 if refine else (22.0 if integrated else 18.0)
    bound = budget * np.clip((radius - dist[active]) / feather, 0.035, 1.0)
    full = hstack((constraint, -eye(len(goals), format="csr")), format="csr")
    limits = np.vstack((np.stack((-bound, bound), axis=1), np.tile([0.0, np.inf], (len(goals), 1))))
    H, h = symmetric(terms, values, hard)
    A, bands = supports(grid, active)
    H = vstack((H, A), format="csr")
    h = np.r_[h, bands]
    full = vstack([full, hstack((H, csr_matrix((len(h), len(goals)))))], format="csr")
    goals = np.r_[goals, h]
    answer = linprog(
        np.r_[np.zeros(size), cost], A_ub=full, b_ub=goals, bounds=limits, method="highs"
    )
    if not answer.success:
        raise ArithmeticError(answer.message)
    offset = np.zeros(len(active), np.int16)
    offset[active] = np.rint(answer.x[:size] * 100).astype(np.int16)
    adjusted = np.ascontiguousarray(base).copy()
    adjusted.ravel()[selected] += matrix[selected] @ (offset[active] * 0.01)
    final = np.max(abs(adjusted) / length, axis=1)
    grid.write(offset)
    return dict(
        moved=int(np.count_nonzero(offset)),
        shift=round(float(abs(offset).max()) * 0.01, 2),
        before=round(float(peak[near].max()), 6),
        after=round(float(final[near].max()), 6),
        over=int(np.count_nonzero(final[near] > 0.20)),
    )
