"""沿真实道路投影分别拟合上层车道。主线与同层匝道共享连续的高程，桥下坡地不随桥面升起。"""

import numpy as np
import shapely as sh
from scipy.optimize import linprog
from scipy.sparse import hstack, vstack, eye
from scipy.spatial import cKDTree
from streets import norm
from station_grid import Grid
from station_layers import evaluate, endpoints


def approach(site, no, groups, only, tracks):
    data, fixed = evaluate(site, groups, only)
    a = data[:, [1, 3]]
    b = data[:, [4, 6]]
    length = norm(b - a)
    axis = a[:, None, :] + (b - a)[:, None, :] * np.linspace(0, 1, 9)[None, :, None]
    right = (b - a)[:, [1, 0]] * [-1.0, 1.0] * (data[:, 0] * 0.5 / length)[:, None]
    xy = np.stack((axis, axis - right[:, None, :], axis + right[:, None, :]), axis=1)
    grid = Grid(site["tiles"])
    heights, matrix = grid.observe(xy)
    level = heights.ravel()
    ids = np.arange(heights.size).reshape(heights.shape)
    points, h = grid.coordinates()
    count = len(points)
    conditions = []
    goals = []
    prices = []

    def restrict(terms, values, peak, price):
        conditions.extend([terms, -terms])
        goals.extend([peak - values, peak + values])
        prices.extend([np.broadcast_to(price, (len(values),))] * 2)

    def grade(i, j, run, goal, weight):
        run = np.broadcast_to(run, i.shape).ravel()
        i, j = i.ravel(), j.ravel()
        terms = matrix[j] - matrix[i]
        diff = level[j] - level[i]
        restrict(terms, diff, run * goal, weight / np.maximum(run, 0.5))

    grade(ids[:, 0, 1:], ids[:, 0, :-1], length[:, None] / 8, 0.141, 135.0)
    grade(ids[:, 0, 1:], ids[:, 0, :-1], length[:, None] / 8, 0.183, 2.0e4)
    if no == 493:
        marked = set()
        tile = site["tiles"][groups[0][1]]
        for road in tile["stationDecks"]:
            marked.update(road["rows"])
        segments = sorted(groups[0][2])
        mask = np.asarray([k in marked for k in segments])
        grade(ids[mask, 0, 1:], ids[mask, 0, :-1], length[mask, None] / 8, 0.139, 2300.0)
    grade(ids[:, 1, :], ids[:, 2, :], data[:, 0, None], 0.021, 12.0)
    grade(ids[:, 1, :], ids[:, 2, :], data[:, 0, None], 0.071, 250.0)
    grade(ids[:, 1, :], ids[:, 2, :], data[:, 0, None], 0.174, 18000.0)
    for sign in [1, 2]:
        grade(ids[:, sign, :], ids[:, 0, :], data[:, 0, None] * 0.5, 0.044, 54.0)
        grade(ids[:, sign, 1:], ids[:, sign, :-1], length[:, None] / 8, 0.165, 35.0)
    # 相邻共边对桥面高差有直接影响。不能只校准中心线。
    delta = grid.ids
    before = []
    after = []
    for offset in [1, grid.stride, grid.stride - 1]:
        nxt = np.searchsorted(delta, delta + offset)
        valid = delta[np.minimum(nxt, len(delta) - 1)] == delta + offset
        i = np.flatnonzero(valid)
        before.append(i)
        after.append(nxt[i])
    first = np.concatenate(before)
    last = np.concatenate(after)
    edge_length = norm(points[first] - points[last])
    identity = eye(count, format="csr")
    edge = identity[first] - identity[last]
    restrict(edge, h[first] - h[last], edge_length * 0.076, 1.32)
    restrict(edge, h[first] - h[last], edge_length * 0.181, 95.0)
    curb = cKDTree(xy.reshape(-1, 2)).query(points)[0]
    risk = curb < 1.6
    # 首尾在平面位置和标高上与被连接的地面道路共用接缝。
    terminals = np.where(cKDTree(fixed).query(points)[0] < (7.65 if no == 619 else 5.5))[0]
    held = endpoints(no, points, h)
    hints = np.asarray(groups[only - 1][3])
    if len(hints):
        i = cKDTree(hints[:, :2]).query(points)[1]
        radius = norm(points - hints[i, :2])
        selected = np.flatnonzero(radius < 29.0)
        restrict(
            identity[selected], h[selected] - hints[i[selected], 2], 0.04 * radius[selected], 0.99
        )
    basic = np.zeros(count)
    # 桥面沿原始桥层和相交的下层道路取最小高度。先检测所有其他真实道路。
    spans = []
    for tile in site["tiles"].values():
        for road in tile.get("stationDecks", []):
            p = np.asarray(road["points"]).reshape(-1, 5) * 0.01
            geom = sh.LineString(p[:, [0, 2]])
            s = sh.line_locate_point(geom, sh.points(points))
            y = np.interp(s, p[:, 3], p[:, 1])
            gap = sh.distance(geom, sh.points(points)) - road["width"] * 0.5
            ids0 = np.flatnonzero(gap < 3.6)
            if len(ids0):
                spans.append((road["name"], ids0, y))
    for label, local_idx, target_y in spans:
        if no in (493, 553):
            reward = 75.0 if label == "渝澳大桥" or no == 553 else 14.0
            restrict(identity[local_idx], h[local_idx] - target_y[local_idx] + 0.12, 0.06, reward)
    # 嘉陵江大桥跨过 2 号线。相邻的渝澳大桥从 2 号线上方、3 号线下方通过。
    if no == 493 and only == 1:
        x, z = points.T
        river = (x < -150.0) & (x > -466.0) & (z < -148.0)
        target = np.interp(
            x, [-465.0, -433.0, -305.0, -120.0, 20.0], [214.2, 215.6, 215.8, 215.8, 217.0]
        )
        basic[river] = np.maximum(basic[river], target[river] - h[river])
        for route in tracks:
            if route["line"] != "cq2":
                continue
            rails = np.vstack([route["rows"], route["other"]])
            d, k = cKDTree(rails[:, [0, 2]]).query(points)
            higher = (d < 9.5) & (z < -94.0)
            basic[higher] = np.maximum(basic[higher], rails[k[higher], 1] + 8.47 - h[higher])
        for label, local_idx, target_y in spans:
            if label != "渝澳大桥":
                continue
            under = (x[local_idx] < -100.0) & (x[local_idx] > -461.0)
            keep = local_idx[under]
            basic[keep] = np.maximum(basic[keep], target_y[keep] - 0.45 - h[keep])
        # 四新路的支路和滨江路的双幅均在地面。上跨点须保留支路净空。
        for j in (445, 446, 447, 448, 451, 1654, 1695, 1651, 1697, 1649, 1700):
            r = site["tiles"]["14-13040-6782"]["r"][j]
            g = sh.LineString([r[1:4:2], r[4:7:2]])
            clear = sh.distance(sh.points(points), g) < r[0] * 0.5 + 3.4
            basic[clear] = np.maximum(basic[clear], 6.42)
    # 双层公路轨道桥按两股轨道的实际高程留出梁下空间。南侧引道逐步回到岸上。
    if no in (527, 573, 619):
        x, z = points.T
        if no == 619:
            water = z > 160.0
            target = np.interp(
                z,
                [-12.0, 90.0, 220.0, 340.0, 540.0, 630.0, 768.0],
                [236.0, 236.0, 234.0, 229.0, 222.0, 219.0, 218.0],
            )
            basic[water] = np.maximum(basic[water], target[water] - h[water])
        elif no == 573:
            water = (x > 340.0) & (z > -215.0)
            target = np.interp(
                z, [-215.0, -145.0, 240.0, 680.0, 820.0], [246.5, 246.5, 242.0, 239.4, 239.0]
            )
            basic[water] = np.maximum(basic[water], target[water] - h[water])
            west = (x < -421.0) & (x > -710.0)
            basic[west] = np.maximum(basic[west], 214.0 - h[west])
        elif no == 527 and only == 1:
            water = z < -80.0
            target = np.interp(
                z, [-840.0, -755.0, -623.0, -489.0, -80.0], [240.0, 240.0, 240.0, 243.0, 247.0]
            )
            basic[water] = np.maximum(basic[water], target[water] - h[water])
        if no == 527 and only == 2:
            high = np.interp(
                z, [-52.0, -7.0, 24.0, 124.0, 177.0], [258.0, 259.0, 260.0, 265.0, 270.0]
            )
            basic = np.maximum(basic, high - h)
        for route in tracks:
            rails = np.vstack([route["rows"], route["other"]])
            d, k = cKDTree(rails[:, [0, 2]]).query(points)
            higher = d < 8.5
            if no == 573:
                higher &= x > 325.0
            add = 9.9 if no != 527 else 11.6
            basic[higher] = np.maximum(basic[higher], rails[k[higher], 1] + add - h[higher])
        if no == 527 and only == 1:
            # 南铜路在双峰山路上行匝道下方。
            approach = (z >= 185.0) & (z < 230.0) & (x > -68.0) & (x < -12.0)
            basic[approach] = np.maximum(basic[approach], 7.28)
        if no == 619:
            ramp = (x < -68.0) & (x > -91.0) & (z > 35.0) & (z < 62.0)
            basic[ramp] = np.maximum(basic[ramp], 5.92)
    full = vstack(conditions, format="csr")
    end = np.concatenate(goals)
    price = np.concatenate(prices)
    cost = np.r_[0.08 + 0.045 * risk, price]
    upper = np.full(count, 100.0)
    if np.any(basic[terminals] > held[terminals] + 1e-6):
        raise ValueError(f"{no} 桥面未在接头处落地")
    basic[terminals] = held[terminals]
    upper[terminals] = held[terminals]
    bounds = np.vstack((np.stack((basic, upper), axis=1), np.tile([0.0, np.inf], (len(end), 1))))
    answer = linprog(
        cost,
        A_ub=hstack((full, -eye(len(end), format="csr")), format="csr"),
        b_ub=end,
        bounds=bounds,
        method="highs",
    )
    if not answer.success:
        raise ArithmeticError(answer.message)
    amount = np.rint(answer.x[:count] * 100).astype(np.int16)
    return grid.overlay(amount)
