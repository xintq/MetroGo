"""对地形不能再移动的路缘增加局部路堤。路堤有独立的标高，原有房基不变。"""

import numpy as np
from scipy.optimize import linprog
from scipy.sparse import hstack, vstack, eye, csr_matrix
from scipy.spatial import cKDTree
from station_grid import Grid, motor_sections, survey, neighbors, symmetric
from station_layers import endpoints, evaluate


def seams(area, number, groups, xy, ground):
    """桥、路交点周围的同一组三角形直接共用标高。"""
    held = np.full(len(xy), np.nan)
    for layer in range(1, len(groups) + 1):
        _, tips = evaluate(area, groups, layer)
        if not len(tips):
            continue
        use = cKDTree(tips).query(xy)[0] < 7.65
        held[use] = endpoints(number, xy[use], ground[use])
    for key, tile in area["tiles"].items():
        integrated = {row for _, owner, rows, _ in groups if key == owner for row in rows}
        for road in tile.get("stationDecks", ()):
            if road["rows"][0] in integrated:
                continue
            p = np.asarray(road["points"]).reshape(-1, 5) * 0.01
            use = cKDTree(p[[0, -1]][:, [0, 2]]).query(xy)[0] < road["width"] * 0.5 + 5.9
            held[use] = 0.0
    return held


def fill(area, number, groups, radius=248.0):
    grid = Grid(area["tiles"])
    edges, near = motor_sections(grid.tiles)
    if not near.any():
        return
    base, length, matrix = survey(grid, edges)
    grades = np.max(abs(base) / length, axis=1)
    if np.max(grades[near], initial=0.0) <= 0.199 and number != 619:
        return
    # 只有需要接坡的道路才向外延伸，接近地图边缘时保留仍在图内的完整测点。
    for extent in (712.0, 646.0, 590.0):
        trial, inside = motor_sections(grid.tiles, extent)
        try:
            samples = survey(grid, trial)
        except ValueError as error:
            if "站区测点在地图外" not in str(error):
                raise
            continue
        edges, near = trial, inside
        base, length, matrix = samples
        grades = np.max(abs(base) / length, axis=1)
        break
    severe = (grades > 0.193) & near
    xy, level = grid.coordinates()
    held = seams(area, number, groups, xy, level)
    centers = (edges[severe][:, [1, 3]] + edges[severe][:, [4, 6]]) * 0.5
    centers = np.vstack((centers, xy[held > 0]))
    gap = cKDTree(centers).query(xy)[0]
    active = (gap < radius) & ~grid.freeze
    size = int(active.sum())
    if not size:
        return
    matrix = matrix[:, active]
    matrix.eliminate_zeros()
    selected = matrix.getnnz(axis=1) > 0
    values = base.ravel()[selected]
    run = length.ravel()[selected]
    vertical = (np.arange(base.size) % 17 < 8)[selected]
    terms = matrix[selected]
    controlled = np.repeat(near, 17)[selected]
    aim = run * np.where(vertical, 0.155, 0.095)
    limit = run * np.where(vertical, 0.187, 0.168)
    limit = np.where(controlled, limit, np.maximum(abs(values), limit))
    desired, b = symmetric(terms, values, aim)
    strong, c = symmetric(terms, values, limit)
    edge, edge_length = neighbors(grid, xy, active)
    smooth, d = symmetric(edge, np.zeros(len(edge_length)), 0.09 * edge_length)
    constraint = vstack([desired, strong, smooth], format="csr")
    goals = np.r_[b, c, d]
    cost = np.r_[
        np.tile(0.24 / np.maximum(run, 0.5), 2),
        np.tile(960.0 / np.maximum(run, 0.4), 2),
        np.full(len(d), 0.33),
    ]
    bound = 16.0 * np.clip((radius - gap[active]) / 48.0, 0.001, 1.0)
    full = hstack((constraint, -eye(len(goals), format="csr")), format="csr")
    minimum = np.zeros(size)
    fixed = np.isfinite(held[active])
    minimum[fixed] = held[active][fixed]
    bound[fixed] = minimum[fixed]
    limits = np.vstack(
        (np.stack((minimum, bound), axis=1), np.tile([0.0, np.inf], (len(goals), 1)))
    )
    # 单个纵横坡不允许被优化器推到极端值。桥头两侧允许重排，在原路附近渐变。
    ceiling = np.maximum(abs(values), run * 0.19)
    if number == 619:
        ceiling = np.maximum(ceiling, run * 0.234)
    ceiling_matrix, margin = symmetric(terms, values, ceiling)
    full = vstack(
        [full, hstack((ceiling_matrix, csr_matrix((len(margin), len(goals)))))], format="csr"
    )
    goals = np.r_[goals, margin]
    answer = linprog(
        np.r_[np.ones(size), cost], A_ub=full, b_ub=goals, bounds=limits, method="highs"
    )
    if not answer.success:
        raise ArithmeticError(f"{number} {answer.message}")
    offset = np.zeros(len(active), np.int16)
    offset[active] = np.rint(answer.x[:size] * 100).astype(np.int16)
    return grid.overlay(offset)
