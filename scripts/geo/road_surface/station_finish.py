"""只对实际铺装三角形限制坡度。保留共边，既不借用其他桥层，也不移动站区房基。"""

from pathlib import Path
import numpy as np
from scipy.sparse import hstack, vstack, eye, csr_matrix
from scipy.spatial import cKDTree
from scipy.optimize import linprog
from station_grid import Grid, motor_sections, symmetric
from station_layers import separate, restore_rows, evaluate
from station_fill import seams
from survey import grid_delta
from streets import norm

import subprocess, orjson

from surfaces import oriented


def get_mesh(site, *, dense=False, models=False, plots=False, railwork=False, gardens=None, terrain=None):
    """调用与游戏一致的路面构造和投影，不用加宽的中心线代替分流口。"""
    command = ["bun", str(Path(__file__).with_name("station-mesh.ts"))]
    if dense:
        command.append("--dense")
    if models or railwork:
        command.append("--models")
    if railwork:
        command.append("--railwork")
    if plots:
        command.append("--plots")
    if gardens is not None and gardens.is_file():
        command.extend(["--canopies", str(gardens)])
    if terrain is not None:
        command.extend(["--terrain", str(terrain)])
    payload = orjson.dumps(site, option=orjson.OPT_NON_STR_KEYS | orjson.OPT_SERIALIZE_NUMPY)
    return orjson.loads(subprocess.check_output(command, input=payload))


def smooth_road(site, no, raw, plan, number):
    vertex = np.asarray(raw["coords"]).reshape(-1, 3)
    idx = np.asarray(raw["triangles"]).reshape(-1, 3)
    ground = np.asarray(raw["ground"])
    old = vertex[:, 1] - 0.12 - ground
    if np.max(old, initial=0.0) < 0.003:
        return
    faces = vertex[idx]
    centers = faces.mean(axis=1)[:, [0, 2]]
    active = old[idx].max(axis=1) > 0.0005
    dist = cKDTree(centers[active]).query(centers)[0]
    relevant = (dist < 108.0) & (np.asarray(raw["classes"]) >= 0)
    # 楼间步道随所在路面收坡，陡坡石阶不与公路纵断面作同等硬性限制。
    relevant |= (dist < 17.0) & active
    key_idx = np.unique(idx[dist < 145.0])
    selection = np.flatnonzero(relevant)
    grid = Grid(site["tiles"])
    groups = separate(site, no)
    if number:
        roads, _ = evaluate(site, groups, number)
    else:
        roads, _ = motor_sections(grid.tiles)
    a = roads[:, [1, 3]]
    b = roads[:, [4, 6]]
    length = norm(b - a)
    axis = a[:, None, :] + (b - a)[:, None, :] * np.linspace(0, 1, 9)[None, :, None]
    right = (b - a)[:, [1, 0]] * [-1.0, 1.0] * (roads[:, 0] * 0.5 / length)[:, None]
    measured = np.stack((axis, axis - right[:, None, :], axis + right[:, None, :]), axis=1)
    sample = np.vstack((centers[selection], vertex[key_idx][:, [0, 2]], measured.reshape(-1, 2)))
    expected, matrix = grid.observe(sample)
    count = measured.shape[0] * 27
    edge_pts = matrix[-count:]
    codes = np.arange(count).reshape(-1, 3, 9)
    first = np.column_stack((codes[:, 0, :-1], codes[:, 1, :]))
    second = np.column_stack((codes[:, 0, 1:], codes[:, 2, :]))
    profile = edge_pts[second.ravel()] - edge_pts[first.ravel()]
    profile.eliminate_zeros()
    levels = expected[-count:]
    reference = (levels[second] - levels[first]).ravel()
    span = np.where(np.arange(17) < 8, length[:, None] * 0.125, roads[:, 0, None]).ravel()
    matrix = matrix[:-count]
    positions, h = grid.coordinates()
    nt = len(selection)
    n = len(h)
    # 将上一步的厘米增量还原为标高。外侧未铺沥青的控制点可以移动，路面本身不得埋地。
    before = np.zeros(n)
    for k, sub, x, z in grid.local:
        data = plan["surfaces"].get(k)
        if not data:
            continue
        tile = site["tiles"][k]
        current = dict(
            tile,
            slopes={
                "divisions": data["divisions"],
                "cells": {**tile.get("slopes", {}).get("cells", {}), **data["cells"]},
            },
        )
        before[sub] = (grid_delta(current)[z, x] - grid.delta[k][z, x]) * 0.01
    held = seams(site, no, groups, positions, h)
    restore_rows(site, groups)
    height = ground[key_idx]
    cp = matrix[nt:]
    direct = np.unique(
        np.rint(
            matrix.indices[matrix.indptr[nt] :][matrix.data[matrix.indptr[nt] :] > 0.9999999]
        ).astype(int)
    )
    pt = matrix[:nt]
    sel = np.flatnonzero(pt.getnnz(axis=1) == 3)
    tr = pt.indices[pt.indptr[sel, None] + np.array([0, 1, 2])]
    tr, order = np.unique(np.sort(tr, axis=1), axis=0, return_inverse=True)
    mask = grid.ids[tr[:, 1]] - grid.ids[tr[:, 0]] != 1
    tr[mask] = tr[mask, ::-1]
    weight = np.bincount(order, weights=oriented(faces[selection[sel]]) * 0.5)
    grade_limit = np.where(
        np.bincount(order, weights=(np.asarray(raw["classes"])[selection[sel]] >= 0)) > 0,
        0.169,
        0.38,
    )
    edge = eye(n, format="csr")
    i, j, k = tr.T
    along = edge[j] - edge[i]
    normal = edge[k] - edge[i]
    dx = norm(positions[j] - positions[i])
    dz = norm(positions[k] - positions[i])
    diag = np.hypot(dx, dz)
    slope = vstack([along, normal, along + normal, along - normal], format="csr")
    length = np.r_[dx, dz, diag, diag]
    # 水平、竖直和两条对角线共同限制面内坡度。仅看道路中线会漏掉弯道外角。
    grade = slope @ h
    lhs = []
    rhs = []
    cost = []

    def abs_limit(Q, init, cap, penalty):
        lhs.append(Q)
        rhs.append((cap - init, cap + init))
        cost.append(np.broadcast_to(penalty, (len(init),)))

    abs_limit(
        slope,
        grade,
        length * np.tile(grade_limit, 4),
        np.tile(np.sqrt(np.clip(weight, 0.03, 14.0)), 4) * 4.0,
    )
    abs_limit(
        slope,
        grade,
        length * np.tile(grade_limit + 0.033, 4),
        np.tile(np.sqrt(np.clip(weight, 0.03, 14.0)), 4) * 250.0,
    )
    abs_limit(edge, -before, 0.005, 3.8 if number else 0.68)
    abs_limit(edge, np.zeros(n), 0.04, 0.36)
    Q = vstack(lhs, format="csr")
    rhs = np.r_[np.concatenate([v[0] for v in rhs]), np.concatenate([v[1] for v in rhs])]
    price = np.concatenate(cost)
    unit = eye(len(price), format="csr")
    full = vstack(
        [
            hstack((Q, -unit)),
            hstack((-Q, -unit)),
            hstack((-cp, csr_matrix((len(height), len(price))))),
        ],
        format="csr",
    )
    target = np.r_[rhs, np.zeros(len(height))]
    gap = cKDTree(centers[active]).query(positions)[0]
    limit = 26.0 * np.clip((92.0 - gap) / 32.0, 0.0, 1.0)
    low = -np.minimum(limit, 14.0)
    low[direct] = 0.0
    high = np.maximum(before, limit)
    # 同一桥头在地面及上层均使用同一横断面。四新路低于上清寺匝道。
    hold = np.isfinite(held)
    if no == 493:
        group = separate(site, no)
        _, tips = evaluate(site, group, 1)
        restore_rows(site, group)
        center = cKDTree(tips).query(positions)[0]
        hold &= center < 5.4
        if not number:
            x, z = positions.T
            near = (x > 15.0) & (x < 39.0) & (z > 122.0) & (z < 145.0)
            high[near] = np.maximum(before[near], np.minimum(high[near], 1.22))

    low[hold] = high[hold] = before[hold]
    if number:
        low = np.maximum(low, np.where(before > 1.3, before - 6.8, -12.6))
        high = np.maximum(high, before + 100.0)
        low[hold] = high[hold] = before[hold]
    if no == 493:
        x, z = positions.T
        joined_seam = hold & ((x - 18.1) ** 2 + (z - 6.21) ** 2 < 7.7**2)
        low[joined_seam] = high[joined_seam] = np.maximum(0.0, 195.22 - h[joined_seam])
    if no == 493 and number:
        x, z = positions.T
        over = (x > 12.0) & (x < 39.0) & (z > 122.0) & (z < 145.0)
        low[over] = np.maximum(low[over], 7.96)
        # 嘉陵江滨江路的两条短隧道穿过上清寺引道下方。把两幅路接回
        # 滨江一侧的洞门，避免顺着旁边的上桥匝道一同抬高。
        west = (x > 59) & (x < 135) & (z > -247) & (z < -96)
        east = (x > 26) & (x < 46) & (z > -80) & (z < -48)
        low[west] = np.maximum(0, low[west] - 32)
        low[east] = np.maximum(0, low[east] - 6)
        for u, v, y in [(68.37, -106.34, 190.5), (69.79, -181.68, 201.1), (37.05, -64.47, 189.68)]:
            local = (x - u) ** 2 + (z - v) ** 2 < 5.35**2
            low[local] = high[local] = np.maximum(0, y - h[local])
    peak = np.maximum(abs(reference + profile @ before), span * 0.19)
    if number:
        peak = np.maximum(peak, span * 0.192)
    hard, margin = symmetric(profile, reference, peak)
    full = vstack([full, hstack((hard, csr_matrix((len(margin), len(price)))))], format="csr")
    target = np.r_[target, margin]
    bounds = np.vstack([np.column_stack((low, high)), np.tile([0, np.inf], (len(price), 1))])
    # 给所有三角形再设一条共用的最大值限制，防止把很陡的坡集中到极少量的角点。
    uniform = vstack([slope, -slope], format="csr")
    ul = np.r_[length, length]
    upper = np.r_[-grade, grade] + ul * 0.239
    A = hstack((uniform, csr_matrix((len(upper), len(price))), csr_matrix(-ul[:, None])))
    full = vstack([hstack((full, csr_matrix((len(target), 1)))), A], format="csr")
    bounds = np.vstack([bounds, [0.0, 30.0]])
    target = np.r_[target, upper]
    res = linprog(
        np.r_[np.zeros(n), price, 3.0e7], A_ub=full, b_ub=target, bounds=bounds, method="highs"
    )
    if not res.success:
        raise ArithmeticError(res.message)
    amount = np.rint(res.x[:n] * 100).astype(np.int16)
    plan["surfaces"] = grid.overlay(amount)
    return dict(
        cells=len(tr),
        nodes=int(np.count_nonzero(amount)),
        worstAllowance=round(float(res.x[-1]), 5),
    )
