"""沿公路洞门的肩墙布置覆土。只使用车道、轨道和楼房之间剩下的坡脚范围。"""

import numpy as np
import shapely as sh
from station_clearance import band
from station_furniture import millimeters
from station_gallery import connect_gallery


def dimensions(portal):
    top = portal["height"] * 0.001
    edge = np.asarray(portal["floor"][-6:]) * 0.001
    inner = np.asarray(portal["inner"]) * 0.001
    a, b = edge[[0, 2]], inner[[0, 2]]
    length = np.linalg.norm(b - a)
    pitch = (inner[1] - edge[1]) / np.hypot(length, inner[1] - edge[1])
    width = np.linalg.norm(edge[3:5]) + portal["clearance"] * 0.001
    outside = width + (0.164 if portal["compact"] else 0.36) + 0.022
    return a, b, edge[1], inner[1], top, outside, length, pitch


def surround(portal, space):
    a, b, h, y, top, width, length, pitch = dimensions(portal)
    # 顶板随纵坡旋转。纵向投影需计入门楣高度带来的位移。
    start = max(0.15, 0.239 - pitch * (top + 0.52))
    end = length + 0.115 + max(0.0, -pitch * (top + 0.5))
    axis = (b - a) / length
    ground = space.land.observe(np.stack((a, b)))[0]
    low = float(min(h, y, ground.min()) - 6.0)
    high = float(max(h, y) + top + 2.42)
    ramp = portal["mode"] == "ramp"

    def clear(first, last, left, right):
        shape = band(a + axis * first, a + axis * last, left, right)
        if not space.through(shape, low, high, False):
            return False
        return not space.hits(shape, lambda p: np.full(len(p), h), low - h, high - h)

    if not clear(end, end + 0.085, -width, width):
        return
    reach = 0.086
    for extra in (19.8, 14.0, 10.0, 7.3, 5.2, 3.8, 2.4, 1.3, 0.77, 0.44, 0.19):
        if not ramp and extra > 10.0:
            continue
        if clear(end, end + extra, -width, width):
            reach = extra
            break
    # 与邻街平行的肩墙往往只有一侧可放坡。两侧各求一次，不挪动任何相邻的车道。
    widths = []
    for side in (-1.0, 1.0):
        spread = 0.0
        for extra in (10.4, 8.2, 6.6, 4.9, 3.2, 2.1, 1.32, 0.82, 0.39, 0.17, 0.08):
            if not ramp and extra > 5.0:
                continue
            if clear(start, end + reach, side * width, side * (width + extra)):
                spread = extra
                break
        widths.append(spread)
    left, right = widths
    if reach < 0.42 and left + right < 1.6 and not ramp:
        return
    # 确认边界完全落在本地地图范围内，不能以海拔零米代替地面。
    envelope = band(a + axis * start, a + axis * (end + reach), -width - left, width + right)
    try:
        space.land.observe(sh.get_coordinates(envelope))
    except ValueError:
        return
    rise = min(1.59, reach * 0.16, (left + right) * 0.23)
    portal["bank"] = millimeters([start, end, reach, width, left, right, rise])
    return envelope, low, high


def banks(site, space):
    choices = []
    reservations = []
    for tile in site["tiles"].values():
        for portal in tile.get("stationPassages", []):
            if portal["mode"] == "guide":
                continue
            a, b, h, y, top, width, depth, pitch = dimensions(portal)
            shape = band(a, b, -width - 0.14, width + 0.14, 0.26, 0.23)
            reserved = (shape, min(h, y) - 1, max(h, y) + top + 0.93)
            reservations.append((portal, reserved))
            if portal["mode"] == "ramp":
                rows = np.asarray(portal["floor"]).reshape(-1, 6) * 0.001
                width = max(np.linalg.norm(rows[:, 3:5], axis=1))
                shape = sh.LineString(rows[:, [0, 2]]).buffer(width + 0.08, cap_style="flat")
                reservations.append(
                    (portal, (shape, rows[:, 1].min() - 1.0, rows[:, 1].max() + 5.0))
                )
            if not portal["covered"]:
                choices.append(portal)
    built = []
    ways = {}
    for portal in choices:
        ways.setdefault(portal["way"], []).append(portal)
    for pair in ways.values():
        if len(pair) != 2:
            continue
        space.occupied = [
            entry for owner, entry in reservations if all(owner is not p for p in pair)
        ] + built
        shell = connect_gallery(pair, space)
        if shell:
            built.append(shell)
    for portal in sorted(choices, key=lambda p: p["mode"] != "ramp"):
        if portal.get("through"):
            continue
        space.occupied = [entry for owner, entry in reservations if owner is not portal] + built
        patch = surround(portal, space)
        if patch:
            built.append(patch)
    return len(built)
