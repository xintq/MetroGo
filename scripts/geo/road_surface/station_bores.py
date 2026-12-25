"""河口站北侧两幅单向通道。沿原图节点接通道路，洞内衬砌和上方土坡共用断面。"""

import numpy as np
import shapely as sh
from scipy.ndimage import gaussian_filter1d
from scipy.interpolate import CubicHermiteSpline

from station_build import normalized
from station_cover import dimensions
from station_furniture import level_tiles, millimeters
from station_grade import overlay
from station_grid import Grid
from streets import norm


# 两条 OSM 道路方向相反，以第一条的行车方向排列衬砌断面。
HEKOU_WAYS = (655202733, 1271465283)
SEGMENTS = 32


def cut_and_cover(site, records):
    """用双幅共用的竖曲线和路拱接回原有引道。洞内路床不追随覆土起伏。"""
    axes = []
    for way in HEKOU_WAYS:
        ends = sorted([m for m in records if m["way"] == way], key=lambda m: m["coords"][0, 0])
        if len(ends) != 2 or ends[1]["coords"][0, 0] - ends[0]["coords"][0, 0] < 175:
            raise AssertionError("河口两侧通道轴线不符")
        axes.append([entry["coords"][0] for entry in ends])
    start, end = np.mean(axes, axis=0)
    axis = (end - start) / np.linalg.norm(end - start)
    side = axis[[1, 0]] * [-1.0, 1.0]
    tiles = site["tiles"]
    planes = next(t["stationPaving"] for t in tiles.values() if t.get("stationPaving"))
    bed = Grid(level_tiles(site, planes[0]))
    land = Grid(tiles)
    # 只改动两条接坡之间的地面三角形，避开西侧岔口、北侧楼脚和东侧轨道。
    patch = start + np.arange(-40.0, 231.0, 1.4)[:, None, None] * axis
    bed.observe(patch + np.arange(-20.0, 20.1, 1.4)[None, :, None] * side)
    pos, existing = bed.coordinates()
    land.ids = bed.ids
    _, earth = land.coordinates()
    d = (pos - start) @ axis
    lateral = (pos - start) @ side

    def blend(t):
        u = np.clip(t, 0.0, 1.0)
        return u * u * (3.0 - 2.0 * u)

    # 三张站图区段的边缘采样有差异。按原图引道高程过渡到共同剖面。
    # 两个洞口与中段标高根据 30 米级地形和净空拟合，不代表实测的隧道底标高。
    west = bed.observe((start - axis * 33.0 - side * 4.0)[None])[0][0]
    east = bed.observe((end + axis * 37.0)[None])[0][0]
    spline = CubicHermiteSpline(
        [-33.0, 0.0, 77.0, 115.0, 184.0, 221.0],
        [west, 30.32, 27.15, 27.15, 28.5, east],
        [
            np.clip((30.32 - west) / 33.0, -0.105, 0.04),
            -0.057,
            -0.009,
            0.008,
            0.015,
            np.clip((east - 28.5) / 37.0, -0.075, 0.02),
        ],
    )
    target = spline(d.clip(-33.0, 221.0)) - 0.019 * np.abs(lateral)
    weight = (
        blend((d + 38.0) / 20.0)
        * blend((228.0 - d) / 24.0)
        * blend((18.8 - np.abs(lateral)) / 6.45)
    )
    if np.any((weight > 0) & (bed.freeze | (np.abs(earth - existing) > 0.001))):
        raise ValueError("河口通道断面与原来桥跨或地块边界重叠")
    offset = np.rint((target - existing) * weight * 100).astype(np.int16)
    land.write(offset)
    planes[0]["surfaces"] = normalized(overlay(tiles, bed, offset))
    for tile in tiles.values():
        if tile.get("slopes"):
            tile["slopes"] = normalized(tile["slopes"])


def limit_change(values, meters, slope, *, upper):
    """双向传递约束。坡脚不能超过可用空间，净空则不能低于包络。"""
    sign = -1 if upper else 1
    allowance = meters * slope
    forward = np.maximum.accumulate(sign * values + allowance) - allowance
    return sign * (np.maximum.accumulate((forward - allowance)[::-1])[::-1] + allowance)


def carriageways(site, records, grade):
    axes = []
    for way in HEKOU_WAYS:
        start = next(r for r in records if r["way"] == way and r["end"] == 1)
        end = next(r for r in records if r["way"] == way and r["end"] == 0)
        if start["layer"] or end["layer"]:
            raise ValueError("河口通道的两端必须接回同一层")
        a, b = start["coords"][0], end["coords"][0]
        length = np.linalg.norm(b - a)
        if len(start["coords"]) != 2 or not (182 < length < 186):
            raise ValueError("河口通道的原始轴线已改变")
        # 原图的两点直线到出入口略有转角。只在两端最后 18 米逐渐接回测绘切线。
        points = np.linspace(a, b, SEGMENTS + 1)
        direction = (b - a) / length
        run = np.linspace(0.0, length, len(points))
        for d, correction in (
            (run, start["tangent"] - direction),
            (length - run, end["tangent"] + direction),
        ):
            points += (d * np.maximum(0.0, 1.0 - d / 18.0) ** 2)[:, None] * correction
        points = points.round(3)
        points[0], points[-1] = a, b
        levels = grade.observe(points)[0] + 0.12
        block = site["tiles"][start["key"]]
        for j in range(SEGMENTS):
            segment = []
            for n in (j, j + 1):
                x, z = points[n]
                segment.extend([float(x), round(float(levels[n]), 3), float(z)])
            block.setdefault("stationBores", {})[len(block["r"])] = way
            block["r"].append([6.88, *segment, 2])
        axes.append(points if way == HEKOU_WAYS[0] else points[::-1])
    return np.array(axes)


def portal_lip(portal, reverse):
    """门楣上方各取六段，顶面与倾斜后的洞门顶板相切。"""
    a, b, h, y, top, width, length, _ = dimensions(portal)
    axis = (b - a) / length
    vector = axis[[1, 0]] * [-1.0, 1.0] * (-1.0 if reverse else 1.0)
    run = np.linspace(portal["bank"][0] * 0.001, length, 7)
    roof = h + top * np.hypot(1, (y - h) / length) + (y - h) * run / length
    points = a + axis * run[:, None]
    return np.column_stack((points, np.tile(vector * width, (len(run), 1)), roof - top - 1.0, roof))


def obstacles(site):
    shapes = []
    for tile in site["tiles"].values():
        for building in tile["b"]:
            shapes.append(sh.Polygon(np.asarray(building[2:]).reshape(-1, 2)).buffer(0.67))
        for n, road in enumerate(tile["r"]):
            if n in tile.get("stationBores", {}):
                continue
            edge = sh.LineString([(road[1], road[3]), (road[4], road[6])])
            shapes.append(edge.buffer(0.5 * road[0] + 0.29, cap_style="flat"))
        for x, _, z, height, *_ in tile["t"]:
            shapes.append(sh.Point(x, z).buffer(0.36 * height + 0.14))
        for x, _, z, height in np.asarray(tile.get("grove", [])).reshape(-1, 4) * 0.1:
            shapes.append(sh.Point(x, z).buffer(0.36 * height + 0.14))
    for arm in [site["rail"], *site.get("connections", [])]:
        shapes.append(sh.LineString(np.asarray(arm["rows"])[:, [0, 2]]).buffer(11.25))
    return sh.STRtree(shapes)


def shoulders(site, points, normals, widths, stations):
    """在房屋、轨道、绿化和其余道路以外放坡。两个入口让出车道前方的视野。"""
    obstacle = obstacles(site)
    result = []
    for side in (-1.0, 1.0):
        length = (
            22.0 + 2.75 * np.cos(stations * 0.072 + side * 0.8) + np.sin(stations * 0.163 - 0.5)
        )
        for j, (a, b) in enumerate(zip(points, points[1:])):
            u = normals[j] * side
            v = normals[j + 1] * side
            a = a + widths[j] * u
            b = b + widths[j + 1] * v
            for extra in (
                26.0,
                22.0,
                19.0,
                16.0,
                13.0,
                10.0,
                7.5,
                5.0,
                3.2,
                1.8,
                0.85,
                0.39,
                0.17,
                0.04,
            ):
                box = sh.Polygon([a, b, b + extra * v, a + extra * u])
                if box.is_valid and not len(obstacle.query(box, predicate="intersects")):
                    break
            else:
                raise ArithmeticError(f"河口通道第 {j} 断面没有可用坡脚")
            length[j : j + 2] = np.minimum(length[j : j + 2], extra)
        run = np.minimum(stations, stations[-1] - stations)
        length = np.minimum(length, 0.18 + run * 1.52)
        result.append(limit_change(length, stations, 1.22, upper=True))
    return np.column_stack(result)


def lining(rows, grade, a, b):
    # 斜交洞门的中心并不恰好位于两条道路正中间，沿首末三段逐步并回道路中心。
    d = np.linspace(0.0, SEGMENTS, 113)
    axes = np.stack(
        [
            np.column_stack([np.interp(d, np.arange(len(axis)), axis[:, i]) for i in [0, 1]])
            for axis in rows
        ]
    )
    center = axes.mean(axis=0)
    center += np.maximum(0.0, 1.0 - d[:, None] / 3.0) ** 2 * (a[-1, :2] - center[0])
    center += np.maximum(0.0, 1.0 - (SEGMENTS - d[:, None]) / 3.0) ** 2 * (b[0, :2] - center[-1])
    right = np.gradient(center, axis=0)[:, [1, 0]] * [-1.0, 1.0]
    right /= norm(right)[:, None]
    right[0] = a[-1, 2:4] / np.linalg.norm(a[-1, 2:4])
    right[-1] = b[0, 2:4] / np.linalg.norm(b[0, 2:4])
    run = np.r_[0.0, np.cumsum(norm(np.diff(center, axis=0)))]
    # 两幅路各宽 6.88 米，路肩外再留半米。取整条横断面上的最高点来确定净空。
    extent = np.linalg.norm(axes - center, axis=2).max(axis=0) + 3.94
    width = limit_change(extent, run, 0.13, upper=False)
    samples = (
        center[:, None]
        + right[:, None, :] * width[:, None, None] * np.linspace(-1.0, 1.0, 15)[None, :, None]
    )
    heights = grade.observe(samples)[0] + 0.12
    roof = gaussian_filter1d(heights.max(axis=1), 3) + 5.24
    roof = np.maximum(roof, heights.max(axis=1) + 5.03)
    roof[0] = a[-1, 5]
    roof[-1] = b[0, 5]
    roof = limit_change(roof, run, 0.144, upper=False)
    middle = np.column_stack((center, right * width[:, None], heights.min(axis=1) - 0.71, roof))
    return np.vstack((a, middle[1:-1], b))


def hekou_tunnel(site, records):
    tiles = site["tiles"]
    planes = next(t["stationPaving"] for t in tiles.values() if t.get("stationPaving"))
    grade = Grid(level_tiles(site, planes[0]))
    pair = [
        p
        for tile in tiles.values()
        for p in tile.get("stationPassages", [])
        if p.get("sharesWith") == HEKOU_WAYS[1] and p["way"] == HEKOU_WAYS[0]
    ]
    if len(pair) != 2 or not all(p["mode"] == "inset" and p.get("bank") for p in pair):
        raise ValueError("河口两端的共用门楣不完整")
    west, east = sorted(pair, key=lambda p: p["floor"][0])
    rows = carriageways(site, records, grade)
    a = portal_lip(west, False)
    b = portal_lip(east, True)[::-1]
    profile = lining(rows, grade, a, b)
    stations = np.r_[0.0, np.cumsum(norm(np.diff(profile[:, :2], axis=0)))]
    widths = norm(profile[:, 2:4])
    normal = profile[:, 2:4] / widths[:, None]
    spread = shoulders(site, profile[:, :2], normal, widths, stations)
    edge = np.clip(np.minimum(stations, stations[-1] - stations) / 8.0, 0.0, 1.0)
    crown = (
        edge
        * edge
        * (3 - 2 * edge)
        * (1.12 + 0.34 * np.sin(stations * 0.058) + 0.11 * np.cos(stations * 0.29))
    )
    cover = np.column_stack((profile, spread, crown))
    west["through"] = east["through"] = True
    # 两个门头只由一片连续覆土覆盖，防止接缝和相同位置重复绘制。
    west["gallery"] = dict(rows=millimeters(cover), first=len(a) - 1, last=len(profile) - len(b))
    east.pop("bank")
