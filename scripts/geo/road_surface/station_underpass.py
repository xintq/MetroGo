"""牛角沱南侧两处下穿单轨。分别求原地面和公路路床的变化量，不改变单轨标高。"""

import clarabel as cl
import numpy as np
from scipy import sparse
from scipy.spatial import cKDTree
import shapely as sh

from station_finish import get_mesh
from station_grid import Grid, motor_sections, symmetric, neighbors, protected, supports
from station_layers import separate, restore_rows, evaluate
from station_furniture import level_tiles
from streets import norm
from bake import pack, sew


def sample(span):
    p = np.asarray(span)
    f = np.linspace(0.0, 1.0, 19)[:-1]
    v = (p[:-1, None] * (1 - f[None, :, None]) + p[1:, None] * f[None, :, None]).reshape(-1, 4)
    v = v[((v[:, 2] > 306.0) & (v[:, 2] < 367.0)) | ((v[:, 2] > 156.0) & (v[:, 2] < 235.0))]
    axis = np.gradient(v[:, [0, 2]], axis=0)
    right = axis[:, [1, 0]] * [-1.0, 1.0] / norm(axis)[:, None]
    samples = v[:, None, [0, 2]] + right[:, None, :] * np.linspace(-1.36, 1.36, 5)[None, :, None]
    return samples.reshape(-1, 2), np.repeat(v[:, 1], 5)


def clear_monorail(site):
    no = 493
    tiles = site["tiles"]
    plans = next(t["stationPaving"] for t in tiles.values() if "stationPaving" in t)
    arm = next(a for a in get_mesh(site)["tracks"] if a["line"] == "cq2")
    part = [sample(arm[name]) for name in ["rows", "other"]]
    # 同时保护去程和回程。扣除 1.51 米梁高、4.58 米净空和 12 厘米面层。
    tracks = np.vstack([q[0] for q in part])
    upper = np.concatenate([q[1] for q in part]) - 1.51 - 4.58 - 0.12
    group = separate(site, no)
    roads, _ = motor_sections(tiles, 580)
    _, tips = evaluate(site, group, 1)
    restore_rows(site, group)
    a = roads[:, [1, 3]]
    b = roads[:, [4, 6]]
    length = norm(b - a)
    axis = a[:, None, :] + (b - a)[:, None, :] * np.linspace(0, 1, 9)[None, :, None]
    right = (b - a)[:, [1, 0]] * [-1.0, 1.0] * (roads[:, 0] * 0.5 / length)[:, None]
    area = sh.STRtree(
        sh.buffer(
            sh.linestrings(np.stack((a, b), axis=1)), roads[:, 0] * 0.5 + 0.2, cap_style="flat"
        )
    )
    keep = np.unique(area.query(sh.points(tracks), predicate="intersects")[0])
    tracks = tracks[keep]
    upper = upper[keep]
    positions = np.stack([axis, axis - right[:, None, :], axis + right[:, None, :]], axis=1)
    grid = Grid(level_tiles(site, plans[0]))

    # 所有实际路缘参与约束，包括小区步道与路口交点。
    mesh = get_mesh(site, dense=True)["groups"][0]
    v = np.asarray(mesh["coords"]).reshape(-1, 3)
    xy = v[:, [0, 2]]
    local = cKDTree(tracks).query(xy)[0] < 300.0
    curbs = np.unique(xy[local], axis=0)
    pts = np.vstack([positions.reshape(-1, 2), tracks, curbs])
    _, matrix = grid.observe(pts)
    positions_xz, base = grid.coordinates()
    native = Grid(tiles)
    native.ids = grid.ids
    _, surface = native.coordinates()
    offset = base - surface
    ratio = cKDTree(tracks).query(positions_xz)[0]
    active = ratio < 290.0
    freeze = protected(site, native, positions_xz, surface, True)
    n = int(active.sum())
    limit = len(roads) * 27
    first = matrix[:limit]
    number = np.arange(limit).reshape(-1, 3, 9)
    a0 = np.column_stack((number[:, 0, :-1], number[:, 1, :]))
    b0 = np.column_stack((number[:, 0, 1:], number[:, 2, :]))
    span = np.where(np.arange(17) < 8, length[:, None] * 0.125, roads[:, 0, None]).ravel()
    start = first[b0.ravel()] - first[a0.ravel()]
    grade = start @ base
    hard, cap = symmetric(start[:, active], grade, np.maximum(span * 0.189, abs(grade)))
    bottom = limit + len(tracks)
    boundary = matrix[limit:bottom, active]
    prior = matrix[limit:bottom, :] @ base
    facing = matrix[bottom:, :]
    free = facing @ offset + 0.018
    edge_samples = facing[:, active]
    edge_samples.eliminate_zeros()
    selected = edge_samples.getnnz(axis=1) > 0
    edge_samples = edge_samples[selected]
    free = free[selected]

    # 前一半变量是路床，后一半是地面。限制坡度、路缘净空和房基变化，用相邻
    # 网格的高差与二阶差分平滑过渡。冻结站房、轨道和原桥墩的地面。
    adjacent, _ = neighbors(grid, positions_xz, active)
    I = sparse.eye(n, format="csr")
    B = sparse.vstack([hard, boundary], format="csr")
    L = sparse.hstack([B, sparse.csr_matrix((B.shape[0], n))], format="csr")
    R = np.r_[cap, upper - prior]
    land, lm = supports(native, active)
    H = sparse.hstack([sparse.csr_matrix((len(lm), n)), land], format="csr")
    bound = np.minimum(1.0, np.clip((290.0 - ratio[active]) / 48.0, 0, 1))
    margin = cKDTree(tips).query(positions_xz[active])[0]
    earth_limit = np.where(freeze[active], 0.0, bound * 5.8)
    road_limit = np.where(margin < 9.0, 0.0, bound * 9.0)
    full = sparse.vstack(
        [
            L,
            H,
            sparse.hstack((-I, I)),
            sparse.eye(2 * n),
            -sparse.eye(2 * n),
            sparse.hstack((-edge_samples, edge_samples)),
        ],
        format="csc",
    )
    rhs = np.r_[
        R, lm, np.maximum(0.0, offset[active]), np.zeros(2 * n), road_limit, earth_limit, free
    ]
    penalty = adjacent.T @ adjacent
    road_cost = I * 0.1 + penalty * 2.0 + penalty @ penalty * 1.52
    terrain_cost = I * 1.56 + penalty * 5.45 + penalty @ penalty * 3.0
    Q = sparse.triu(sparse.block_diag([road_cost, terrain_cost]), format="csc")
    settings = cl.DefaultSettings()
    settings.verbose = False
    settings.max_threads = 1
    result = cl.DefaultSolver(
        Q,
        np.r_[np.full(n, -0.075), np.full(n, -0.3)],
        full,
        rhs,
        [cl.NonnegativeConeT(len(rhs))],
        settings,
    ).solve()
    if (
        str(result.status) not in ("Solved", "AlmostSolved")
        or np.max(full @ result.x - rhs) > 0.0001
    ):
        raise ArithmeticError(f"牛角沱下穿接坡失败 {result.status}")
    road = np.zeros(len(active), int)
    earth = np.zeros(len(active), int)
    road[active] = np.rint(np.array(result.x[:n]) * 100).astype(int)
    earth[active] = np.rint(np.array(result.x[n:]) * 100).astype(int)
    for key, tile in tiles.items():
        if "slopes" in tile:
            tile["slopes"] = dict(tile["slopes"])

    # 共边使用同一厘米高度，只写回相对新地面的增量。
    native.write(earth)
    for key, idx, col, row in grid.local:
        grid.delta[key][row, col] += road[idx].astype(np.int16)
    sew(grid.delta)
    for key, layer in grid.tiles.items():
        patch = {"e": layer["e"]}
        pack(patch, grid.delta[key], grid.d)
        original = {int(i): v for i, v in tiles[key].get("slopes", {}).get("cells", {}).items()}
        cells = patch.get("slopes", {}).get("cells", {})
        diff = {i: v for i, v in cells.items() if v != original.get(i)}
        for i, arr in original.items():
            if i not in cells:
                diff[i] = [0] * len(arr)
        if diff:
            plans[0]["surfaces"][key] = dict(divisions=grid.d, cells=diff)
