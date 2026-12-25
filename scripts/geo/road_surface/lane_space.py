"""独立于行车采样帧的静态检验。车道按实际道路方向展开，与每个实体柱、墙、灯带和撑杆求交。"""

import numpy as np
import shapely as sh

from rendered import models
from solids import vertical_range
from surfaces import oriented


class Lanes:
    def __init__(self, filename, heights):
        pts = np.fromfile(filename, "<f8").reshape(-1, 9)
        self.samples = pts
        first = np.flatnonzero((pts[1:, 0] == pts[:-1, 0]) & (pts[1:, 1] == pts[:-1, 1]))
        self.owner = first
        self.lanes = len(pts) - len(first)
        # 车身矩形随道路偏移和纵坡变化，不将相邻道路末点和起点连成一条直线。
        corners = np.repeat(pts[:, None, 3:6], 2, axis=1)
        corners[:, 0, 0] += pts[:, 6]
        corners[:, 0, 2] += pts[:, 7]
        corners[:, 1, 0] -= pts[:, 6]
        corners[:, 1, 2] -= pts[:, 7]
        # 车道在路口的实际高程可以偏离道路中线。左右轮迹间距为车宽的 79%，
        # 沿两轮所在的横坡外推到车身边缘。远景车身回正时同时覆盖中心高度。
        if heights.shape != (len(pts), 3):
            raise ValueError("实测车道和模型断面数量不符")
        # 缺面由接地检查单独判错，仍用参考高度保留该断面的障碍物检查。
        levels = np.where(np.isfinite(heights), heights, pts[:, 4, None])
        center = (levels[:, 1] + levels[:, 2]) * 0.5
        tilt = (levels[:, 2] - levels[:, 1]) * (0.5 / 0.79)
        corners[:, 0, 1] = np.minimum(center + tilt, levels[:, 0])
        corners[:, 1, 1] = np.minimum(center - tilt, levels[:, 0])
        pts[:, 8] += np.abs(tilt) + np.abs(levels[:, 0] - center)
        quads = corners[np.stack([first, first + 1], axis=1)].reshape(-1, 4, 3)
        self.faces = quads[:, [0, 1, 2, 2, 1, 3]].reshape(-1, 3, 3)
        oriented(self.faces)
        self.lo = self.faces.min(axis=1)
        self.hi = self.faces.max(axis=1)
        self.tree = sh.STRtree(sh.box(self.lo[:, 0], self.lo[:, 2], self.hi[:, 0], self.hi[:, 2]))

    def extent(self):
        return self.tree


def obstructions(rendered, profile, heights):
    corridors = Lanes(profile, heights)
    contacts = []
    objects = 0
    for kind in (2, 3, 4):
        # 仅实体物件。平面指示牌与洞内远景不作为一米厚的混凝土方块。
        rows = [items for _, _, items in models(rendered, (kind,))]
        if not rows:
            continue
        matrices = np.vstack(rows).astype(float).reshape(-1, 4, 4)
        objects += len(matrices)
        affected = {}
        for i, j, low, high, area in vertical_range(matrices, kind, corridors, 4.0):
            section = corridors.samples[corridors.owner[j // 2]]
            if low > section[8] or high < 0.08:
                continue
            if i in affected and affected[i][5] >= area:
                continue
            center = matrices[i, 3, :3]
            size = np.linalg.norm(matrices[i, :3, :3], axis=1)
            affected[i] = [
                int(section[0]),
                int(section[1]),
                round(float(section[2]), 1),
                round(float(low), 4),
                round(float(high), 4),
                round(float(area), 6),
                *center.round(3).tolist(),
                *size.round(3).tolist(),
                kind,
            ]
        contacts.extend(affected.values())
    contacts.sort(key=lambda hit: -hit[5])
    return dict(
        lanes=corridors.lanes,
        samples=len(corridors.samples),
        objects=objects,
        blocked=len(contacts),
        examples=contacts[:24],
    )
