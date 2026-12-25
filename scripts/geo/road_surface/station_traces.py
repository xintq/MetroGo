"""分解车道沿地形三角网的投影。沿整段中心线及左右轮迹限制短坡，不用长段平均值掩盖凸起。"""

import numpy as np
from scipy import sparse
from survey import tile_uv
from streets import norm


def wheel_traces(grid, a, b, width):
    # 分别在两种正方格边和对角线上确定切点。每个经过的三角形内部都取一个点。
    lateral = (b - a)[:, [1, 0]] * [-1.0, 1.0] * (width / norm(b - a))[:, None]
    factors = np.array([0.0, -0.28, 0.28])
    starts = (a[:, None] + lateral[:, None] * factors[None, :, None]).reshape(-1, 2)
    ends = (b[:, None] + lateral[:, None] * factors[None, :, None]).reshape(-1, 2)
    lengths = norm(ends - starts)
    output = []
    for tile in grid.tiles.values():
        p = tile_uv(tile["c"], starts) * grid.n
        q = tile_uv(tile["c"], ends) * grid.n
        active = np.flatnonzero(
            ((np.minimum(p, q) < grid.n) & (np.maximum(p, q) > 0.0)).all(axis=1)
        )
        if not len(active):
            continue
        u, v = p[active], q[active]
        cuts = [np.zeros((len(u), 1)), np.ones((len(u), 1))]
        for x, z in [(u[:, 0], v[:, 0]), (u[:, 1], v[:, 1]), (u.sum(axis=1), v.sum(axis=1))]:
            size = 1 + int(np.ceil(abs(x - z).max()))
            div = z - x
            t = (
                np.floor(np.minimum(x, z))[:, None] + np.arange(1, size + 1)[None, :] - x[:, None]
            ) / np.where(abs(div) < 1.0e-10, 1.0e-10, div)[:, None]
            cuts.append(np.clip(t, 0.0, 1.0))
        cuts = np.sort(np.column_stack(cuts), axis=1)
        offsets = np.diff(cuts, axis=1)
        row, j = np.nonzero(offsets * lengths[active, None] > 0.009)
        walk = active[row]
        slope = ends[walk] - starts[walk]
        delta = offsets[row, j][:, None]
        t = cuts[row, j][:, None]
        pos = starts[walk] + slope * (t + 0.5 * delta)
        uv = tile_uv(tile["c"], pos)
        keep = ((uv > 0.0) & (uv < 1.0)).all(axis=1)
        output.append(np.column_stack([pos[keep], slope[keep] / lengths[walk[keep], None]]))
    return np.vstack(output) if output else np.empty((0, 4))


def derivatives(grid, basis, cuts):
    """每个面内的高度变化是一阶函数，两个方向导数可从该面三个顶点直接恢复。"""
    vertices, level = grid.coordinates()
    tri = basis
    keep = tri.getnnz(axis=1) == 3
    selected = tri[keep].indices.reshape(-1, 3)
    sx = vertices[selected]
    matrix = np.transpose(sx[:, 1:] - sx[:, 0:1], (0, 2, 1))
    factors = np.linalg.solve(matrix, cuts[keep, 2:, None])[:, :, 0]
    weights = np.column_stack([-np.sum(factors, axis=1), factors])
    # 同一网格内有多段同向道路时只保留一行。
    code = np.column_stack([selected, np.rint(weights * 1.0e6).astype(int)])
    _, which = np.unique(code, axis=0, return_index=True)
    coefficients = sparse.csr_matrix(
        (weights[which].ravel(), selected[which].ravel(), np.arange(len(which) + 1) * 3),
        shape=(len(which), len(level)),
    )
    rows = cuts[keep, :2][which]

    return coefficients, coefficients @ level, rows
