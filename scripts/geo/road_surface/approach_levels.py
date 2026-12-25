"""进出洞处的公路纵断面。上下层关系由地图、桥头接线和现有净高共同判定。"""

from pathlib import Path

import numpy as np
import shapely as sh

from sources import read
from streets import norm


CONTROLS = read(Path(__file__).with_name("approach-levels.json"))


def check_corridors(net, records):
    """坐标和 OSM 编号都来自原始道路。底图换版时不能把上一条路的控制点套给新路。"""
    needed = {entry["way"] for entry in records}
    routes = {}
    for arms in net.arms:
        for way, _, _, coordinates in arms:
            if way in needed and way not in routes:
                routes[way] = sh.LineString(np.asarray(coordinates) * 0.01)
        if len(routes) == len(needed):
            break
    for entry in records:
        road = entry["road"]
        start, stop = entry["points"]
        if (
            net.roads[road]["name"] != entry["name"]
            or not 0 <= start < stop <= net.tail[road] - net.head[road]
        ):
            raise ValueError(f"{net.line} 洞口接坡道路 {road} 已变更")
        section = net.xy[net.head[road] + start : net.head[road] + stop + 1]
        # 长江二路有分幅平移。保留起点厘米坐标，防止把另一幅道路认作同一组控制点。
        if "anchor" in entry and norm(section[:1] - np.asarray(entry["anchor"]) * 0.01)[0] > 0.011:
            raise ValueError(f"{net.line} 道路 {road} 分幅位置已变更")
        way = routes.get(entry["way"])
        tolerance = 4.0 if "anchor" in entry else 1.6
        if way is None or sh.distance(way, sh.LineString(section + net.offset)) > tolerance:
            raise ValueError(f"{net.line} 道路 {road} 与 OSM {entry['way']} 不匹配")


def clearance_limits(net, records):
    """为每个有约束的道路断面求上跨时的最低高程或下穿时的最高高程。"""
    tubes = np.fromfile(net.survey / (net.line + ".tunnels"), "<f8").reshape(-1, 8)
    above = np.full(len(net.xy), -np.inf)
    below = np.full(len(net.xy), np.inf)
    for entry in records:
        start, stop = entry["track"]
        # 前后各多检查一个折线断面。斜交的两线要在全车道宽度上检索最高和最低轨顶。
        rails = tubes[(tubes[:, 3] >= start - 6) & (tubes[:, 3] <= stop + 6)]
        if not len(rails):
            raise ValueError(f"{net.line} 在 {start} 米附近找不到洞口断面")
        first, last = entry["points"]
        rows = net.head[entry["road"]] + np.arange(first, last + 1)
        distances = np.linalg.norm(net.xy[rows, None, :] - rails[None, :, [0, 2]], axis=-1)
        nearby = distances < net.half[rows, None] + 7.9
        nearest = rails[distances.argmin(axis=1), 1]
        gap = entry["clearance"]
        if gap > 0:
            level = np.max(np.where(nearby, rails[:, 1], -np.inf), axis=1)
            target = np.maximum(nearest, level) + gap
            if "minimum" in entry:
                target = np.maximum(target, entry["minimum"])
            if "descent" in entry:
                # 云生大道从万宝大道桥下通过。FABDEM 中线及两侧均为下坡，不能将地下
                # 站台的水平轨面直接延伸到地表。只上调来路约束，保留原有拱顶净空。
                begin, end, rate = entry["descent"]
                if not first <= begin < end <= last or not 0 < rate < 0.12:
                    raise ValueError(f"{net.line} 道路 {entry['road']} 下坡控制点越界")
                anchor = rows[end - first]
                run = net.m[anchor] - net.m[rows]
                length = net.m[anchor] - net.m[rows[begin - first]]
                slope = target[end - first] + np.clip(run, 0.0, length) * rate
                target = np.where(run >= 0.0, np.maximum(target, slope), target)
            np.maximum.at(above, rows, target)
        else:
            level = np.min(np.where(nearby, rails[:, 1], np.inf), axis=1)
            # 延伸到相邻并行车道的断面只保留常规余量，局部梁厚不向两侧外推。
            np.minimum.at(below, rows, np.minimum(nearest - 6.83, level + gap))
    return above, below


def tie_approaches(net, lower, upper, connections, intersections):
    """先沿整条路和同层岔路传递可用接坡长度，再限定直接相交的断面。
    这里只放宽可接坡的范围，实际高度仍由全图坡度、路口和上下层约束共同求解。
    """
    records = CONTROLS.get(net.line)
    if not records:
        return
    check_corridors(net, records)
    above, below = clearance_limits(net, records)
    if np.any(above > below):
        raise ValueError(f"{net.line} 洞口层级冲突")
    lower_by = net.base - below
    raise_by = above - net.base
    endpoints, next_nodes, distances = connections
    first, second = intersections
    own, other = np.r_[endpoints, first], np.r_[next_nodes, second]
    lengths = np.r_[distances, norm(net.xy[first] - net.xy[second])]
    for _ in range(5):
        for road in np.unique(net.owner[(lower_by > -0.01) | (raise_by > -0.01)]):
            section = slice(net.head[road], net.tail[road] + 1)
            allowance = net.m[section] * 0.059
            for change in (lower_by, raise_by):
                ramp = change[section]
                ramp[:] = np.maximum.accumulate(ramp + allowance) - allowance
                ramp[:] = np.maximum.accumulate((ramp - allowance)[::-1])[::-1] + allowance
        for change in (lower_by, raise_by):
            prior = change.copy()
            np.maximum.at(change, own, prior[other] - lengths * 0.065)
            np.maximum.at(change, other, prior[own] - lengths * 0.065)
    # 不移动合建桥的固定支座、站厅开口和已有挡墙。
    movable = (upper - lower > 0.00001) & ~net.deck_levels
    down = movable & (lower_by > -0.01)
    up = movable & (raise_by > -0.01)
    lower[down] = np.minimum(lower[down], net.base[down] - lower_by[down] - 0.87)
    upper[up] = np.maximum(upper[up], net.base[up] + raise_by[up] + 0.87)
    if net.line == "cq3":
        # 金开大道下穿段接到 137839326。为 137839232 匝道留出开挖量，保持原桥上下层次序。
        branch = net.head[464] + np.arange(39)
        branch = branch[movable[branch]]
        lower[branch] = np.minimum(lower[branch], net.base[branch] - 14.0)
    lower[movable] = np.maximum(lower[movable], above[movable])
    upper[movable] = np.minimum(upper[movable], below[movable])
    if np.any(lower > upper + 0.000001):
        raise ValueError(f"{net.line} 洞口接坡超出固定结构的限界")
