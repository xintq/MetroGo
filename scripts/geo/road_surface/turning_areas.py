"""按原图回车场和街边停车位拓宽路缘。机动车道、路肩和泊位共用有纵坡的三角网。"""

import math

import numpy as np
import shapely as sh

from obstacles import polygons
from sources import read
from streets import across, norm

BATONG_WAY = 1083078605
PARK_LENGTH = 54.6
PARK_WIDTH = 5.35


def turning_radius(half, run, clearance):
    """以附近的楼脚、道路和现有接入长度为上限，不能为回车场挪动建筑或邻路。"""
    radius = min(half * 1.35 + 3.9, 8.2, run * 0.45, clearance - 0.82)
    radius = math.floor(radius * 10) * 0.1
    return round(radius, 1) if radius >= max(4.6, half + 1.23) else 0.0


def turn_clearance(net, row, node, buildings, used):
    pos = net.xy[node]
    center = sh.Point(pos)
    near = net.patches.query(center, predicate="dwithin", distance=10.0)
    heads = net.start[near]
    remote = (net.sid[near] != row) | (abs(net.m[heads] - net.m[node]) > 16.0)
    gaps = sh.distance(center, net.poly[near[remote]])
    clearance = gaps.min(initial=10.0)
    if buildings is not None:
        _, distances = buildings.query_nearest(center, return_distance=True, max_distance=10.0)
        clearance = min(clearance, distances.min(initial=10.0))
    for other, radius in used:
        clearance = min(clearance, np.linalg.norm(pos - other) - radius)
    if len(net.avenue):
        clearance = min(clearance, np.min(norm(net.avenue[:, [0, 2]] - pos) - net.avenue[:, 3]))
    return clearance


def batong_bays(net, row, node, extra):
    """巴同路靠近巴滨路一端。影像可辨两排垂直车位，保留中央双向通行净宽。"""
    count = 13
    if (
        net.roads[row]["name"] != "巴同路"
        or node != net.head[row]
        or net.tail[row] - node < count + 1
    ):
        raise ValueError("巴同路来路已改变，请复查停车区")
    nodes = node + np.arange(count + 1)
    along = net.dir[net.seg[node]]
    across_lane = across(along[None])[0]
    points = net.xy[nodes]
    meters = (points - points[0]) @ along
    if abs(meters[-1] - 67.54) > 0.08 or np.max(abs((points - points[0]) @ across_lane)) > 0.24:
        raise ValueError("巴同路泊位的原始断面已改变")
    # 第一和最后一个断面在原路缘上。其余斜接到拓宽后的路肩，留出完整的端线。
    for i in range(1, len(nodes)):
        for k in (i - 1, i):
            if k in (0, len(nodes) - 1):
                continue
            half = net.half[node] + PARK_WIDTH + 0.43
            corners = points[0] + meters[k] * along + np.outer([-half, half], across_lane)
            extra[net.seg[nodes[i - 1]]].append(corners)
    # 泊位边界与原路肩以圆角相接。曲线前后共用本段铺装，不用额外斜面压住尖角。
    for wide, narrow in ((1, 0), (count - 1, count)):
        segment = net.seg[nodes[min(wide, narrow)]]
        for t in (0.11, 0.23, 0.36, 0.48):
            station = meters[wide] + (meters[narrow] - meters[wide]) * t
            half = net.half[node] + (PARK_WIDTH + 0.43) * (1.0 - t * t * (2.0 - t))
            corners = points[0] + station * along + np.outer([-half, half], across_lane)
            extra[segment].append(corners)
    return dict(
        row=row,
        end=0,
        way=BATONG_WAY,
        role="parking",
        half=float(net.half[node]),
        first=5.92,
        length=PARK_LENGTH,
        depth=PARK_WIDTH,
        spaces=42,
    )


def enlarge(net, ends, extra):
    """只有带明确入口用途的原始节点才拓宽。未标示为回车场的住宅支路仍保留原宽度。"""
    selected = []
    areas = {}
    for node in ends.turn:
        row = int(net.owner[node])
        if net.bridge[node] or net.fixed[node] or net.exposed[node] < 18.0 or net.flags[node] & 64:
            continue
        d, idx = net.osm.query(net.xy[node] + net.offset)
        if d >= 0.15 or len(net.arms[idx]) != 1:
            continue
        way, tags, k, coords = net.arms[idx][0]
        if k not in (0, len(coords) - 1):
            continue
        if way == BATONG_WAY and net.line == "cq18":
            areas[node] = batong_bays(net, row, node, extra)
            continue
        source = tags.get("atNode", [None, None])[int(k != 0)]
        if source and source[1] in ("turning_circle", "turning_loop"):
            selected.append((node, row, way, source))
    if not selected:
        return areas
    records = read(net.survey / (net.line + ".sites.gz"))
    buildings = sh.STRtree(polygons(records)) if records else None
    used = []
    theta = np.arange(48) * math.pi / 24
    circle = np.column_stack([np.cos(theta), np.sin(theta)])
    for node, row, way, (original, role) in selected:
        half = net.half[node]
        length = net.m[net.tail[row]] - net.m[net.head[row]]
        gap = turn_clearance(net, row, node, buildings, used)
        radius = turning_radius(half, length, gap)
        if not radius:
            continue
        rim = net.xy[node] + radius * circle
        ground = net.ground.heights(rim)
        if not np.all(np.isfinite(ground)) or np.ptp(ground) > radius * 1.25:
            continue
        used.append((net.xy[node], radius))
        extra[ends.edges[node]].append(rim)
        areas[node] = dict(
            row=row,
            end=int(node == net.tail[row]),
            way=way,
            node=original,
            role=role,
            radius=radius,
        )
    return areas


def markings(net, ends, mesh):
    """烘焙局部横纵坐标，标线直接画进坡面的材质。每个控制点只归一个场地。"""
    if not ends.areas:
        return
    owners = net.sid[mesh.owner]
    labels = np.zeros((len(mesh.xz), 4), dtype=np.int32)
    for node, area in ends.areas.items():
        road = area["row"]
        ids = np.flatnonzero(owners == road)
        delta = mesh.xz[ids] - net.xy[node]
        parking = area["role"] == "parking"
        length = area["length"] + area["first"] + 8.0 if parking else area["radius"] + 8.0
        use = norm(delta) <= length
        ids = ids[use]
        vector = net.dir[ends.edges[node]]
        if not parking and not area["end"]:
            vector = -vector
        axis = across(vector[None])[0]
        local = delta[use]
        radius = area["half"] if parking else area["radius"]
        if not len(ids) or np.any(labels[ids, 3]):
            raise ValueError(f"{net.line} 道路 {road} 停车区域没有独立网格")
        labels[ids, 0] = np.rint((local @ axis) * 100)
        labels[ids, 1] = np.rint((local @ vector) * 100)
        labels[ids, 2] = round(radius * 100)
        labels[ids, 3] = 3 if parking else 2 if area["role"] == "turning_loop" else 1
    return labels
