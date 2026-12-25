"""对照上下层实际铺装的边界，区分落地挡墙、桥缘板和下穿道路两侧的挡土墙。"""

import numpy as np
import shapely as sh

from streets import NEAR_RAIL


def adjacent_faces(paving, tree, edges, low, high, width):
    """先按水平投影和高度剔除同层、远层，再测量路缘线到三角面的最短距离。"""
    corner = edges.min(axis=1) - width
    far = edges.max(axis=1) + width
    i, j = tree.query(sh.box(corner[:, 0], corner[:, 1], far[:, 0], far[:, 1]))
    possible = (paving.hi[j, 1] > low[i]) & (paving.lo[j, 1] < high[i])
    i, j = i[possible], j[possible]
    keep = sh.dwithin(sh.linestrings(edges[i]), sh.polygons(paving.faces[j][:, :, [0, 2]]), width)
    return i[keep], j[keep]


def over_traffic(paving, tree, edges, top, bottom, width):
    """路缘外挑后可能比上层路面先进入下层道路的投影。此时只封到桥板底，不能落地。"""
    affected = np.zeros(len(edges), bool)
    i, _ = adjacent_faces(
        paving, tree, edges, bottom.min(axis=1) - 4.35, top.max(axis=1) - 3.9, width
    )
    affected[i] = True
    return affected


def bridge_returns(net, paving, tree, segments, depths):
    """按外侧最宽 28 厘米的路缘和取整余量检查直线段。检测到的短边沿用相邻跨的封底。"""
    rows = np.stack((net.start[segments], net.start[segments] + 1), axis=1)
    top = net.y[rows]
    near_rail = np.any(net.flags[rows] & NEAR_RAIL, axis=1)
    hits = np.zeros(len(rows), bool)
    for side in range(2):
        edge = net.rim[rows, side]
        depth = np.maximum(1.92, depths[:, side] + 0.01)
        # 靠近轨道时，浏览器还按较宽的外沿重新测地形。把那部分挖方余量一并留出。
        depth[near_rail] = np.maximum(4.75, depth[near_rail])
        bottom = top - depth[:, None]
        hits |= over_traffic(paving, tree, edge, top, bottom, 0.32)
    return segments[hits]


def limit_cut_walls(rows, paving, tree):
    """下穿道路的墙顶只接到上层路板以内。相邻两片墙在同一端点取相同的最低值。"""
    if not len(rows):
        return 0
    floor = rows[:, :, 2]
    crown = rows[:, :, 3]
    i, j = adjacent_faces(
        paving, tree, rows[:, :, :2], floor.min(axis=1) + 3.9, crown.max(axis=1) + 0.22, 0.08
    )
    if not len(i):
        return 0
    # 同一立交边界可能有多层路面。高度先在当前层约束，再按平面位置和墙脚高度合并。
    limits = np.full(len(rows), np.inf)
    np.minimum.at(limits, i, paving.lo[j, 1] - 0.17)
    _, points = np.unique(rows[:, :, :3].reshape(-1, 3), axis=0, return_inverse=True)
    cap = np.full(points.max() + 1, np.inf)
    np.minimum.at(cap, points, np.repeat(limits, 2))
    result = np.maximum(floor - 0.10, np.minimum(crown, cap[points].reshape(-1, 2)))
    count = int((result < crown - 0.0005).any(axis=1).sum())
    crown[:] = result
    return count
