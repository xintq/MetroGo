"""核对双车道分流后、紧邻支路的单车道洞口。"""

from dataclasses import dataclass

import numpy as np
import shapely as sh

from surfaces import heights_at


@dataclass
class Branch:
    start: np.ndarray
    last: np.ndarray
    normal: np.ndarray
    half: float
    apron: np.ndarray


def split_lane(net, entry):
    # 体育路 60104523 的两股车道在路口分流。1348652267 的洞身只有一股，
    # 靠支路一侧留给地面转向，另一股在洞内第一个测绘点接回原轴线。
    if entry.way != 1348652267 or entry.side != 1:
        return
    node = entry.node
    tip = net.xy[node]
    distance, index = net.osm.query(tip + net.offset)
    tags = {way: tag for way, tag, _, _ in net.arms[index]}
    if distance >= 0.15 or tags.get(60104523, {}).get("lanes") != "2":
        return
    if tags.get(entry.way, {}).get("lanes") != "1":
        return
    forward = net.dir[entry.segment]
    across = forward[[1, 0]] * [-1.0, 1.0]
    half = net.half[node] * 0.5
    start = tip + forward * 2.83 + across * half
    last = tip + entry.coords[1] - entry.coords[0]
    axis = last - start
    length = np.linalg.norm(axis)
    if not (4.0 < length < 9.0 and axis @ forward > length * 0.94):
        raise ValueError("体育路隧道首段已改变")
    normal = axis[[1, 0]] * [-1.0, 1.0] / length
    # 洞口接近弯道，在门楣和末端分别放样。只延长末端会在外弯切掉一角。
    approach = start - axis / length * 0.22
    finish = last + axis / length * 0.16
    sides = normal * (half + 0.27)
    apron = np.array([approach - sides, approach + sides, finish - sides, finish + sides])
    return Branch(start, last, normal, half, apron)


def one_lane_mouth(net, entry, paving, lanes, occupied):
    branch = split_lane(net, entry)
    if branch is None:
        return
    first, last = branch.start, branch.last
    road = int(net.owner[entry.node])
    footprint = sh.buffer(sh.LineString([first, last]), branch.half + 0.27, cap_style="flat")
    if any(footprint.intersects(other) for other in occupied):
        raise ValueError("单车道洞门与另一处洞口重合")
    ids = net.index.query(footprint, predicate="dwithin", distance=12.0)
    others = ids[net.sid[ids] != road]
    if np.any(sh.distance(net.lines[others], footprint) < net.half[net.start[others]]):
        raise ValueError("体育路洞口侵入支路")

    checks = np.linspace(first, last, 15)
    across = np.array([-branch.half, 0.0, branch.half])
    points = (checks[:, None] + branch.normal * across[None, :, None]).reshape(-1, 2)
    ids, faces = lanes.query(sh.points(points), predicate="intersects")
    y = heights_at(paving.faces[faces], points[ids])
    at = np.full(len(points), np.nan)
    keep = abs(y - net.y[entry.node]) < 1.9
    at[ids[keep]] = y[keep]
    profile = at.reshape(-1, 3)
    first_y, last_y = profile[[0, -1], 1]
    error = profile - np.linspace(first_y, last_y, len(checks))[:, None]
    if not np.isfinite(at).all() or abs(error).max() > 0.31:
        raise ValueError("体育路单股进洞路面不连续")
    occupied.append(footprint)
    values = np.array([first[0], first_y, first[1], last[0], last_y, last[1], branch.half, 4.76])
    return [road, int(entry.side), -1, 0, *np.rint(values * 1000.0).astype(int).tolist()]
