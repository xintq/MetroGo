"""渝澳大桥靠四新路一端的分层与合流。不同驾驶场景有各自的地面和铁路高程基准。"""

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class Approach:
    west: int
    west_link: int
    east: int
    east_link: int
    ramp: int
    bridge: int
    avenue: int
    level: float

    def profile(self, net, write):
        """先按来路接坡。两支匝道在 4756908632 相接，约 41 米后在 632415539 汇到主路。"""
        high = self.level
        for road, target, rate in (
            (self.west, high - 7.2, 0.046),
            (self.east, high - 6.57, -0.077),
            (self.bridge, high, 0.055),
        ):
            row = np.arange(net.head[road], net.tail[road] + 1)
            distance = net.m[row[-1]] - net.m[row]
            level = target - distance * rate
            weight = np.clip((105.0 - distance) / 87.0, 0.0, 1.0)
            write(row, level * weight + (1 - weight) * net.y[row])
            fixed = distance < (17.0 if road == self.bridge else 1.0)
            write(row[fixed], level[fixed], True)
        for road, start in ((self.west_link, high - 7.2), (self.east_link, high - 6.57)):
            row = np.arange(net.head[road], net.tail[road] + 1)
            write(row, np.linspace(start, high - 6.21, len(row)), True)
        # 保留来路原来的地形趋势。以下是竖曲线的拟合控制值，实际合流高度由共同路面确定。
        for road, start in ((self.ramp, high - 6.21), (self.avenue, high)):
            row = np.arange(net.head[road], net.tail[road] + 1)
            distance = net.m[row]
            merge = high - (2.85 if net.line == "cq2" else 4.46)
            next_level = merge + (0.41 if net.line == "cq2" else -0.61)
            departure = start + (0.22 if road == self.ramp else -0.29)
            level = np.interp(
                distance, [0.0, 4.0, 32.0, 41.0], [start, departure, merge, next_level]
            )
            weight = np.clip((90.0 - distance) / 49.0, 0.0, 1.0)
            write(row, level * weight + (1 - weight) * net.y[row])
            write(row[:1], level[:1], True)

    def separate(self, net, crossings):
        """两条二层引桥在三层主桥下方。过了桥台，平行接坡的前段不应受远端共点影响。"""
        i, j = crossings.first, crossings.second
        for a, b, order in ((i, j, 1), (j, i, -1)):
            behind = (net.sid[a] == self.bridge) & np.isin(
                net.sid[b], [self.west, self.west_link, self.east_link, self.ramp]
            )
            crossings.separated[behind] = True
            crossings.priority[behind] = 0
            crossings.direction[behind] = order
            side = (net.sid[a] == self.avenue) & (net.m[net.start[a]] < 27.0)
            side &= np.isin(net.sid[b], [self.west_link, self.east_link, self.ramp])
            crossings.separated[side] = False
            crossings.approach_divider[side] = True

    def divider(self, net, drop):
        """并排行驶至合流前的最后两个断面。外侧路缘随内侧平移，保证每股车有可用宽度。"""
        for road, side, offsets in (
            (self.avenue, 0, [0.84, 2.81, 2.81, 0.0]),
            (self.ramp, 1, [0.45, 1.66, 1.66, 0.0]),
        ):
            row = np.arange(net.head[road], net.tail[road] + 1)
            inner = np.interp(net.m[row], [0.0, 31.0, 35.0, 61.0], offsets)
            drop[row, side] = inner
            drop[row, 1 - side] = -inner * 0.72


# 依据对应场景的原始桥台、轨道净空及现有桥面纵坡确定参考高度，并非实测绝对标高。
YUAO = {
    "cq2": Approach(833, 690, 838, 692, 693, 867, 1969, 214.35),
    "cq3": Approach(1396, 278, 1401, 282, 283, 11, 2789, 220.95),
    "cq10": Approach(543, 24, 548, 25, 26, 642, 1957, 228.35),
}
