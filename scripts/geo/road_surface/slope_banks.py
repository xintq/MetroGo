"""沿实铺道路收平洞顶。放坡宽度不足时，将陡长坡分为砌石护面和可绿化的台阶。"""

import numpy as np
from scipy.ndimage import gaussian_filter1d
import shapely as sh


def smooth(value):
    t = np.clip(value, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def fit_crown(crest, minimum, xz):
    """在拱壳和道路之间平顺覆土。相邻断面宽度不同，纵横向均用实际水平距离。"""
    longitudinal = 0.46 * np.linalg.norm(np.diff(xz, axis=0), axis=2)
    lateral = 0.60 * np.linalg.norm(np.diff(xz, axis=1), axis=2)
    cap = crest.copy()
    for _ in range(10):
        prior = cap.copy()
        cap[1:] = np.minimum(cap[1:], prior[:-1] + longitudinal)
        cap[:-1] = np.minimum(cap[:-1], prior[1:] + longitudinal)
        cap[:, 1:] = np.minimum(cap[:, 1:], prior[:, :-1] + lateral)
        cap[:, :-1] = np.minimum(cap[:, :-1], prior[:, 1:] + lateral)
        np.maximum(cap, minimum, out=cap)
    limited = gaussian_filter1d(cap, 1.05, axis=0, mode="nearest")
    return np.minimum(crest, np.maximum(minimum, np.minimum(cap, limited)))


def roadside_crown(xz, top, road, crown, minimum, bridge):
    """实测断面外缘靠近并行公路时，坡顶应在临路一侧提前回落。"""
    points = sh.points(xz.reshape(-1, 2))
    count = crown.shape[1]
    i, j = road.tree.query(points, predicate="dwithin", distance=9.0)
    rail = top[i // count]
    match = (road.hi[j, 1] > rail - 4.9) & (road.lo[j, 1] < rail + 11.5)
    i, j = i[match], j[match]
    gap = sh.distance(points[i], sh.polygons(road.faces[j][:, :, [0, 2]]))
    bound = road.lo[j, 1] - 0.14 + 0.53 * np.maximum(0.0, gap - 1.6)
    cap = crown.copy()
    np.minimum.at(cap, (i // count, i % count), bound)
    fitted = fit_crown(np.maximum(minimum, cap), minimum, xz)
    return np.where(bridge[:, None], crown, fitted)


# 横坡分十段。三段较陡的石砌挡墙间，各留一小段带排水坡度的绿化台地。
DROPS = np.array([0.0, 0.019, 0.288, 0.313, 0.343, 0.620, 0.650, 0.680, 0.938, 0.975, 1.0])
RISERS = np.flatnonzero(np.diff(DROPS) > 0.2)


def terraces(across, heights, bridge, ceiling):
    """不移动坡脚和中段拱顶。过窄的侧沟收成整幅挡墙，缓坡恢复自然坡形。"""
    columns = np.arange(len(DROPS))
    linear = np.linspace(0.0, 1.0, len(DROPS))
    for indices in (columns[::-1], heights.shape[1] - len(DROPS) + columns):
        x = across[:, indices]
        width = abs(x[:, -1] - x[:, 0])
        z = heights[:, indices]
        rise = z[:, 0] - z[:, -1]
        grade = rise / np.maximum(width, 0.1)
        hard = smooth((grade - 0.69) / 0.58) * smooth((rise - 3.0) / 3.0)
        tiered = smooth((width - 1.9) / 2.0)
        hard = gaussian_filter1d(hard, 1.0, mode="nearest")
        hard[bridge] = 0.0
        hard *= np.clip((grade - 0.5) * 3.0, 0.0, 1.0)
        proportion = linear[None, :] * (1 - tiered[:, None]) + DROPS[None, :] * tiered[:, None]
        steps = z[:, 0, None] - rise[:, None] * proportion
        proposed = (1.0 - hard[:, None]) * z + hard[:, None] * steps
        interior = indices[1:-1]
        heights[:, interior] = np.minimum(proposed[:, 1:-1], ceiling[:, interior])


def stone_faces(xyz):
    """同一级护面沿线路连续设置。同一四边形里的两个三角面保持相同材质。"""
    side = len(DROPS) - 1
    left = xyz[:, : side + 1][:, ::-1]
    right = xyz[:, -side - 1 :]
    steep = np.zeros((len(xyz) - 1, xyz.shape[1] - 1), bool)
    for slope, edge in ((left, steep[:, :side][:, ::-1]), (right, steep[:, -side:])):
        height = slope[:, :, 1]
        distance = np.linalg.norm(np.diff(slope[:, :, [0, 2]], axis=1), axis=2)
        grade = (height[:, :-1] - height[:, 1:]) / np.maximum(0.001, distance)
        line = gaussian_filter1d(grade, 1.32, axis=0, mode="nearest")
        fitted = (line[1:] + line[:-1]) * 0.5
        edge[:] = (fitted > 1.45) & np.isin(np.arange(side), RISERS)[None, :]
    return np.repeat(steep.ravel(), 2)
