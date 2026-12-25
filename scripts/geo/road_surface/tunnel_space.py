"""桥墩、门架和照明设施必须避让隧道内景。洞口附近两股轨道按各自的里程和高度处理。"""

import numpy as np
import shapely as sh


class TunnelSpace:
    def __init__(self, filename, *, reach=308.0):
        samples = np.fromfile(filename, "<f8").reshape(-1, 8)
        # 逐面验收至 282 米。另留相邻横梁、洞门和 2 米采样端部的余量。
        tube = samples[samples[:, 4] <= reach]
        a = np.flatnonzero(tube[:, 5] == 0)
        b = np.flatnonzero(tube[:, 5] == 1)
        _, front, back = np.intersect1d(tube[a, 3], tube[b, 3], return_indices=True)
        left, right = a[front], b[back]
        xy = tube[:, [0, 2]]
        paired = np.linalg.norm(xy[left] - xy[right], axis=1) < 13.3
        left, right = left[paired], right[paired]
        lone = np.setdiff1d(np.arange(len(tube)), np.r_[left, right])
        # 共用门架包含两轨之间的空间。错开的独立洞口只占自己一孔。
        spans = sh.linestrings(np.stack((xy[left], xy[right]), axis=1))
        self.tree = sh.STRtree(np.r_[spans, sh.points(xy[lone])])
        self.floor = np.r_[np.minimum(tube[left, 1], tube[right, 1]), tube[lone, 1]] - 2.15
        self.roof = np.r_[np.maximum(tube[left, 1], tube[right, 1]), tube[lone, 1]] + 6.48

    def blocked(self, objects, low, high, radius):
        """以实际平面轮廓和竖向范围检查。横向留出衬砌、廊道外墙及转弯采样余量。"""
        result = np.zeros(len(objects), bool)
        if len(self.tree):
            i, j = self.tree.query(objects, predicate="dwithin", distance=4.02 + radius)
            overlap = (low[i] < self.roof[j]) & (high[i] > self.floor[j])
            result[i[overlap]] = True
        return result
