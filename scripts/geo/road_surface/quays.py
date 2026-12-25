"""码头和接岸坡道。先验证道路的确落在承台范围内，再按平台和引道分别取高。"""

import numpy as np
import shapely as sh


def dock_roads(net, write):
    """寸滩港堆场至码头。水面上的高度来自承台，不能以水下地形作为路基。"""
    if net.line != "cq4":
        return []
    tile, pier = next(
        (key, berth)
        for key, block in net.tiles.items()
        for berth in block.get("berths", [])
        if berth["way"] == 880880828 and berth["kind"] == "pier"
    )
    outline = np.asarray(pier["points"])
    polygon = sh.Polygon(outline[:, [0, 2]])
    deck = float(outline[2, 1])
    if len(outline) != 51 or np.max(abs(outline[1:6, 1] - deck)) > 0.001:
        raise ValueError("寸滩港承台轮廓或标高已改变")
    # 36 至 38 是接岸脚，35、39 是斜坡接入码头的横断面。
    start = outline[37]
    end = outline[[35, 39]].mean(axis=0)
    axis = (end - start)[[0, 2]]
    records = []
    for row, way, first in ((837, 531288259, 0), (838, 306023592, 137)):
        road = net.roads[row]
        nodes = np.arange(net.head[row] + first, net.tail[row] + 1)
        if road["width"] != 4 or road["rank"] or road["bridge"] or road.get("departures"):
            raise ValueError("寸滩港服务路属性已改变")
        for tip in (net.head[row], net.tail[row]):
            distance, nearest = net.osm.query(net.xy[tip] + net.offset)
            if distance > 0.1 or way not in {a[0] for a in net.arms[nearest]}:
                raise ValueError(f"寸滩港服务路 {way} 端点与原地图不符")
        xy = net.xy[nodes]
        if not polygon.covers(sh.LineString(xy[1:] if first else xy).buffer(2.16)):
            raise ValueError(f"寸滩港服务路 {way} 超出承台")
        levels = np.full(len(nodes), deck + 0.155)
        if first:
            t = (xy - start[[0, 2]]) @ axis / (axis @ axis)
            if len(t) != 16 or not (t[0] < 0 < t[1] and t[10] < 1 < t[11]):
                raise ValueError("寸滩港引道控制断面已变更")
            levels[1:11] = start[1] + t[1:11] * (deck - start[1]) + 0.165
            # 进坡和上平台各留两道过渡。控制最靠岸的凹曲线和坡顶的凸曲线，
            # 保证路肩也不低于斜坡的三角网。
            levels[:2] = start[1] + np.array([0.84, 0.91])
            levels[9:11] += [0.061, 0.032]
            write(np.array([nodes[0] - 1]), np.array([start[1] + 1.31]), True)
        write(nodes, levels, True)
        records.append(dict(row=row, way=way, tile=tile, pier=pier["way"], first=first))
    return records


def on_quay(net, segments):
    active = np.zeros(len(segments), bool)
    for berth in net.quays:
        active |= (net.sid[segments] == berth["row"]) & (
            net.local[net.start[segments]] >= berth["first"]
        )
    return active
