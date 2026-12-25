"""桥头接平、同层路缘和多车道路口的共边拆分。"""

import numpy as np
from scipy.spatial import cKDTree
from bake import pack
import shapely as sh
from surfaces import heights_at
from station_finish import get_mesh
from station_furniture import level_tiles, Surface
from station_grid import Grid, motor_sections, symmetric
from station_layers import separate, restore_rows, evaluate
from streets import norm, dot
from scipy.sparse import hstack, vstack, eye, csr_matrix, block_diag
from scipy.optimize import linprog


def join(site, no, plans, xy, k):
    # 接缝两侧各取 70 米范围的中心和路缘，同时锁定实际接触三角形的高程。
    groups = separate(site, no)
    data, _ = motor_sections(site["tiles"], 1050.0)
    upper, _ = evaluate(site, groups, k)
    restore_rows(site, groups)
    pair = []
    samples = [xy]
    for roads in (data, upper):
        a, b = roads[:, [1, 3]], roads[:, [4, 6]]
        close = cKDTree(xy).query((a + b) * 0.5)[0] < 70.0
        a, b = a[close], b[close]
        length = norm(b - a)
        width = roads[close, 0]
        axis = a[:, None, :] + (b - a)[:, None, :] * np.linspace(0, 1, 9)[None, :, None]
        side = (b - a)[:, [1, 0]] * [-1.0, 1.0] * (width * 0.5 / length)[:, None]
        probe = np.stack((axis, axis - side[:, None, :], axis + side[:, None, :]), axis=1)
        samples.append(probe.reshape(-1, 2))
        pair.append((probe.size // 2, length, width))
    grid = Grid(site["tiles"])
    _, probe = grid.observe(np.vstack(samples))
    keep = probe[: len(xy)]
    boundary = np.unique(keep.indices[keep.data > 1.0e-7])
    coords, base = grid.coordinates()
    originals = []
    for j in [0, k]:
        reference = Grid(level_tiles(site, plans[j]))
        reference.ids = grid.ids
        _, level = reference.coordinates()
        originals.append((reference, level))
    n = len(coords)
    neighbor = cKDTree(xy).query(coords)[0]
    active = neighbor < 31.0
    ranks = np.r_[np.flatnonzero(active), np.flatnonzero(active) + n]
    needed = np.arange(len(boundary))
    # 相同位置只用一个最终标高。等式约束在两层上同时解算，禁止解完再平均。
    hard_eq = csr_matrix(
        (
            np.r_[np.ones(len(boundary)), -np.ones(len(boundary))],
            (np.r_[needed, needed], np.r_[boundary, n + boundary]),
        ),
        shape=(len(boundary), n * 2),
    )[:, ranks]
    target = originals[1][1][boundary] - originals[0][1][boundary]
    if np.max(abs(target), initial=0.0) < 0.003:
        return
    assert np.all(active[boundary])
    I = eye(n, format="csr")
    adjacency = []
    for step in (1, grid.stride, grid.stride - 1):
        nextIndex = np.searchsorted(grid.ids, grid.ids + step)
        rows = np.flatnonzero(grid.ids[np.minimum(nextIndex, n - 1)] == grid.ids + step)
        pos = nextIndex[rows]
        adjacency.append(I[rows] - I[pos])
    edge = vstack(adjacency, format="csr")
    run = norm(edge @ coords)
    rows = []
    limits = []
    cap = []
    cursor = len(xy)
    for (count, length, width), (_, level) in zip(pair, originals):
        matrix = probe[cursor : cursor + count]
        cursor += count
        idx = np.arange(count).reshape(-1, 3, 9)
        first = np.column_stack((idx[:, 0, :-1], idx[:, 1, :]))
        last = np.column_stack((idx[:, 0, 1:], idx[:, 2, :]))
        grade = matrix[last.ravel()] - matrix[first.ravel()]
        span = np.where(np.arange(17) < 8, length[:, None] * 0.125, width[:, None]).ravel()
        prior = grade @ level
        a1, b1 = symmetric(grade, prior, np.maximum(abs(prior), span * 0.19))
        rows.append(a1)
        limits.append(b1)
        bound = 4.0 * np.clip((31.0 - neighbor) / 11.0, 0.1, 1.0)
        cap.append(np.column_stack((np.maximum(-bound, np.minimum(0.0, base - level)), bound)))
    hard = block_diag(rows, format="csr")[:, ranks]
    rhs = np.concatenate(limits)
    limit = np.vstack(cap)[ranks]
    dif = block_diag([edge, edge], format="csr")
    before = dif @ np.concatenate([level for _, level in originals])
    D = dif[:, ranks]
    cap = np.maximum(np.tile(run, 2) * 0.178, abs(before))
    J = eye(len(ranks), format="csr")
    desired = vstack((D, J), format="csr")
    start = np.r_[before, np.zeros(len(ranks))]
    goal = np.r_[cap, np.zeros(len(ranks))]
    penalty = np.r_[np.full(len(before), 4.0), np.ones(len(ranks))]
    unit = eye(len(goal), format="csr")
    full = vstack(
        [
            hstack((desired, -unit)),
            hstack((-desired, -unit)),
            hstack((hard, csr_matrix((len(rhs), len(goal))))),
        ],
        format="csr",
    )
    equal = hstack((hard_eq, csr_matrix((len(boundary), len(goal)))), format="csr")
    result = linprog(
        np.r_[np.zeros(len(ranks)), penalty],
        A_ub=full,
        b_ub=np.r_[goal - start, goal + start, rhs],
        A_eq=equal,
        b_eq=target,
        bounds=np.vstack((limit, np.tile([0, np.inf], (len(goal), 1)))),
        method="highs",
    )
    if not result.success:
        raise ArithmeticError(result.message)
    amount = np.zeros(2 * n)
    amount[ranks] = result.x[: len(ranks)]
    # 同步最后一厘米，避免两次浮点取整把桥面和引道拆开。
    joined = (
        np.rint(
            (np.concatenate([level for _, level in originals]) + amount - np.tile(base, 2)) * 100
        )
        .astype(np.int32)
        .reshape(2, -1)
    )
    joined[1, boundary] = joined[0, boundary]
    for j, ((reference, _), inc) in enumerate(zip(originals, joined)):
        plan = plans[k if j else 0]
        for key, local, col, row in grid.local:
            floor = reference.delta[key]
            floor[row, col] = grid.delta[key][row, col] + inc[local]
            source = site["tiles"][key]
            dest = {"e": source["e"]}
            pack(dest, floor, grid.d)
            cells = dest.get("slopes", {}).get("cells", {})
            old = source.get("slopes", {}).get("cells", {})
            changes = {q: v for q, v in cells.items() if v != old.get(str(q), old.get(q))}
            for idx, v in old.items():
                if int(idx) not in cells:
                    changes[int(idx)] = [0] * len(v)
            if changes:
                plan["surfaces"][key] = dict(divisions=grid.d, cells=changes)
            else:
                plan["surfaces"].pop(key, None)


def seal(site, no):
    mesh = get_mesh(site)
    panels = next(t["stationPaving"] for t in site["tiles"].values() if t.get("stationPaving"))
    surfaces = [Surface(group) for group in mesh["groups"]]
    ground = surfaces[0]
    for k in range(1, len(panels)):
        upper = surfaces[k]
        contact = []
        for a, b in [(ground, upper), (upper, ground)]:
            p = a.vertices[:, [0, 2]]
            rows, ids = b.tree.query(sh.points(p), predicate="dwithin", distance=0.000015)
            h = heights_at(b.faces[ids], p[rows])
            use = abs(h - a.vertices[rows, 1]) < 2.8
            contact.append(p[rows[use]])
        xy = np.unique(np.vstack(contact), axis=0)
        if len(xy):
            join(site, no, panels, xy, k)
    return site


def splits(group, neighbors=None, plan=None):
    """相邻分流口有共线的长、短边。只在同高的路面放入共同分点，避免浮点舍入后露缝。"""
    pos = np.asarray(group["coords"]).reshape(-1, 3)
    idx = np.asarray(group["triangles"]).reshape(-1, 3)
    if not len(pos):
        return []
    xy = pos[:, [0, 2]]
    _, orig, unique = np.unique(
        np.rint(xy * 1.0e6).astype(int), axis=0, return_index=True, return_inverse=True
    )
    start = idx.ravel()
    end = idx[:, [1, 2, 0]].ravel()
    pairs = np.column_stack((unique[start], unique[end]))
    _, spec, count = np.unique(
        np.sort(pairs, axis=1), axis=0, return_counts=True, return_index=True
    )
    edge = spec[count == 1]
    a, b = xy[start[edge]], xy[end[edge]]
    ok = norm(b - a) > 0.002
    edge, a, b = edge[ok], a[ok], b[ok]
    tree = sh.STRtree(sh.linestrings(np.stack((a, b), axis=1)))
    limit = len(pos)
    if neighbors is not None and plan is not None:
        # 匝道离开主线时，另一层也可能在本层的长边上终止。只取确实靠近
        # 边界的候选顶点，随后还要按同一位置的实际标高排除上跨和下穿。
        _, extra = neighbors.query(tree.geometries, predicate="dwithin", distance=0.000002)
        extra = np.unique(extra)
        if len(extra):
            points = sh.get_coordinates(neighbors.geometries[extra], include_z=True)
            pos = np.vstack((pos, points[:, [0, 2, 1]]))
            xy = pos[:, [0, 2]]
            orig = np.r_[orig, np.arange(limit, len(pos))]
    i, j = tree.query(sh.points(xy[orig]), predicate="dwithin", distance=0.000002)
    v = orig[i]
    ab = b[j] - a[j]
    run = norm(ab)
    f = dot(xy[v] - a[j], ab) / (run**2)
    height = pos[start[edge[j]], 1] * (1.0 - f) + pos[end[edge[j]], 1] * f
    # 相邻端点仅差 0.09 毫米，会落在 Float32 的两个不同值上。长而窄的三角形
    # 沿行进方向可露出数厘米，因此也应共享这些靠近端点的分割位置。
    within = (np.minimum(f, 1.0 - f) * run > 0.000007) & (abs(height - pos[v, 1]) < 0.001)
    order = np.lexsort((f, edge[j]))
    order = order[within[order]]
    if not len(order):
        return []
    same = (np.diff(j[order]) == 0) & (np.abs(np.diff(f[order])) * run[order[1:]] < 0.00001)
    order = order[np.r_[True, ~same]]
    targets = v[order]
    cross = targets >= limit
    if np.any(cross):
        used, shared = np.unique(targets[cross], return_inverse=True)
        plan["anchors"] = pos[used].ravel().tolist()
        targets[cross] = -shared - 1
    return np.column_stack((edge[j[order]], targets)).ravel().tolist()


def reinforce(area):
    grids = area["tiles"]
    for tile in grids.values():
        tile.pop("stationTies", None)
    plans = next((t["stationPaving"] for t in grids.values() if t.get("stationPaving")), [])
    for panel in plans:
        panel.pop("anchors", None)
    surface = get_mesh(area)
    groups = surface["groups"]
    if len(groups) > 1:
        # STRtree 的平面索引使用 X、Z，地面标高留在第三个分量。
        points = np.vstack([np.asarray(g["coords"]).reshape(-1, 3) for g in groups])
        selected = np.unique(np.rint(points * 1.0e6).astype(int), axis=0, return_index=True)[1]
        candidates = sh.STRtree(sh.points(points[selected][:, [0, 2, 1]]))
        ties = [splits(g, candidates, p) for g, p in zip(groups, plans, strict=True)]
    else:
        ties = [splits(groups[0])]
    if any(ties):
        next(iter(grids.values()))["stationTies"] = ties
    return sum(len(group) // 2 for group in ties)
