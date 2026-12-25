"""双洞口的地面和公路横断面。以站心里程配对正反两股轨道，避让斜跨道路和楼基。"""

from dataclasses import dataclass

import numpy as np
from scipy.ndimage import maximum_filter1d
import shapely as sh

from end_grounds import Surface, terrain_faces


# 每列相距一米。两侧各留 41 米寻找回填范围和跨路支座。
OFFSETS = np.arange(-41, 42, dtype=float)
AXIS = len(OFFSETS) // 2


@dataclass
class Portal:
    meters: np.ndarray
    center: np.ndarray
    normal: np.ndarray
    half: np.ndarray
    margin: np.ndarray
    both_ends: bool

    def segment(self, count, both_ends):
        return Portal(
            self.meters[:count],
            self.center[:count],
            self.normal[:count],
            self.half[:count],
            self.margin[:count],
            both_ends,
        )

    def approach(self, end):
        """从洞内指向露天的单位向量，统一两个方向的翼墙和地形。"""
        positive = (self.meters[1] > self.meters[0]) == (end == 0)
        return self.normal[end, [1, 0]] * ([-1, 1] if positive else [1, -1])


def paired_portals(file):
    samples = np.fromfile(file, "<f8").reshape(-1, 8)
    forward = samples[samples[:, 5] == 0]
    back = samples[samples[:, 5] == 1]
    _, first, second = np.intersect1d(forward[:, 3], back[:, 3], return_indices=True)
    paired = np.linalg.norm(forward[first][:, [0, 2]] - back[second][:, [0, 2]], axis=1) < 13.3
    first, second = first[paired], second[paired]
    if not len(first):
        return
    breaks = np.flatnonzero(np.diff(forward[first, 3]) > 3) + 1
    for ids in np.split(np.arange(len(first)), breaks):
        if len(ids) < 7:
            continue
        a, b = forward[first[ids]], back[second[ids]]
        margin = np.maximum(a[:, 4], b[:, 4])
        # 错开的独立洞门由既有单线衬砌处理。只有齐头的双线才能整幅跨过两轨。
        front, rear = margin[0] <= 2.0, margin[-1] <= 2.0
        if not (front or rear):
            continue
        if rear and not front:
            a, b, margin = a[::-1], b[::-1], margin[::-1]
        delta = a[:, [0, 2]] - b[:, [0, 2]]
        gap = np.linalg.norm(delta, axis=1)
        if np.min(gap) < 4.0:
            raise ValueError("双洞轴线间距不足")
        yield Portal(
            a[:, 3],
            (a[:, :3] + b[:, :3]) * 0.5,
            delta / gap[:, None],
            gap * 0.5,
            margin,
            bool(front and rear),
        )


@dataclass
class Site:
    land: Surface
    paving: object
    buildings: object
    surface: np.ndarray
    cap: np.ndarray
    clearance: np.ndarray
    obstacle: np.ndarray
    wings: dict


def elevation(surface, across):
    """横断面插值时列号以双线中点为零。"""
    output = np.empty_like(across)
    for i, offset in enumerate(across):
        output[i] = np.interp(offset, OFFSETS, surface[i])
    return output


def shoulders(portal, land, paving, buildings):
    """只在两侧确有空地时向洞外放坡，车道、地块边缘或住宅旁保留立式翼墙。"""
    available = {}
    for end in [0, -1] if portal.both_ends else [0]:
        origin = portal.center[end, [0, 2]]
        outside = portal.approach(end)
        half = portal.half[end] + 3.05
        for side in (-1, 1):
            across = portal.normal[end] * side
            for extent in (24.0, 18.0, 12.0, 8.0):
                x = np.arange(extent + 1.0)
                z = np.arange(min(19.0, extent + 1.0))
                samples = np.stack(np.meshgrid(x, z), axis=-1).reshape(-1, 2)
                xy = origin + (half + samples[:, :1]) * across + samples[:, 1:] * outside
                ground = land.level(xy)
                if not np.all(np.isfinite(ground)):
                    continue
                points = sh.points(xy)
                i, j = paving.tree.query(points, predicate="dwithin", distance=2.8)
                if np.any(
                    (paving.lo[j, 1] < portal.center[end, 1] + 8.5)
                    & (paving.hi[j, 1] > ground[i] - 4.9)
                ):
                    continue
                if (
                    buildings is not None
                    and buildings.query(points, predicate="dwithin", distance=2.4).size
                ):
                    continue
                available[(end, side)] = extent
                break
    return available


def terrain_section(key, portal, file, tiles, road, buildings):
    center = portal.center
    bounds = np.r_[center[:, [0, 2]].min(axis=0) - 50, center[:, [0, 2]].max(axis=0) + 50]
    land = Surface(terrain_faces(file, tiles, bounds))
    grid = center[:, None, [0, 2]] + portal.normal[:, None, :] * OFFSETS[None, :, None]
    xy = grid.reshape(-1, 2)
    heights = land.level(xy).reshape(len(center), -1)
    # 河岸网格在水体边界处留有空白。窄缺口沿同一横断面补齐，不能从水中长出山顶。
    for i, row in enumerate(heights):
        valid = np.isfinite(row)
        if not valid.all():
            row[~valid] = (
                np.interp(OFFSETS[~valid], OFFSETS[valid], row[valid])
                if valid.any()
                else center[i, 1] - 5.0
            )
    middle = np.abs(OFFSETS)[None, :] < portal.half[:, None] + 3.24
    exposure = np.max(np.where(middle, center[:, 1, None] + 6.35 - heights, -np.inf), axis=1)
    if exposure.max() <= 0.01:
        return
    # 山脊已连续包住 13 道横断面时接回原地面。进入连续地下区间后，驾驶视野
    # 最远保留 260 米室外场景，另留两端衔接余量，不延伸至下一处地下站厅。
    covered = np.flatnonzero(maximum_filter1d(exposure, 13) < -0.6)
    count = len(center)
    both = portal.both_ends
    if key == "dl13" and abs(portal.meters[0] - 41372.0) < 3.0:
        # 北端的 G202 斜跨有独立精细护坡。这里只处理同一隧道的另一端。
        count = min(count, 45)
        both = False
    elif not both:
        count = min(count, int(covered[0]) + 5 if len(covered) else 135)
    if count < 6 or not np.any(exposure[:count] > 0.01):
        return
    portal = portal.segment(count, both)
    heights = heights[:count]
    xy = grid[:count].reshape(-1, 2)
    points = sh.points(xy)
    cap = np.full(len(points), np.inf)
    clearance = np.full(len(points), -np.inf)
    obstacle = np.zeros(len(points), bool)
    # 搜索实际路面三角形，不能把斜交面的外接矩形当作一条更宽的车道。
    i, j = road.tree.query(points, predicate="dwithin", distance=2.1)
    use = sh.dwithin(points[i], sh.polygons(road.faces[j][:, :, [0, 2]]), 2.1)
    i, j = i[use], j[use]
    axis = center[i // len(OFFSETS), 1]
    high = road.lo[j, 1] > axis + 4.8
    low = road.hi[j, 1] < axis - 5.3
    obstacle[i[~high]] = True
    np.minimum.at(cap, i[high], road.lo[j[high], 1] - 0.23)
    np.maximum.at(clearance, i[low], road.hi[j[low], 1] + 4.44)
    if buildings is not None:
        houses = buildings.query(points, predicate="dwithin", distance=2.4)[0]
        obstacle[houses] = True
    available = shoulders(portal, land, road, buildings)
    reshape = heights.shape
    return portal, Site(
        land,
        road,
        buildings,
        heights,
        cap.reshape(reshape),
        clearance.reshape(reshape),
        obstacle.reshape(reshape),
        available,
    )
