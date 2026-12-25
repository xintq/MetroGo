"""临水便道沿实绘道路采样，水域裁掉的路基用连续护岸接回岸坡。"""

import numpy as np
import shapely as sh
from scipy.interpolate import CubicHermiteSpline

from beaches import attach_beaches
from lane_contact import surface_levels
from portal_mesh import strip
from rendered import ground_levels
from slope_banks import smooth
from sources import read
from streets import across, unit
from waterfront import water_areas


def bank_grid(xy, direction, level, height):
    """每个断面共用四点。下缘一直埋到水面以下，陆侧最后一排全部收进原地形。"""
    normal = across(direction)
    half = np.full((len(xy), 2), 1.85)
    # 桥头转向约 65 度。内角有加宽，外角退到路缘内，以免坡顶挑出桥面。
    half[0] = (2.12, 1.52)
    inner = xy[:, None] + normal[:, None] * (half * [-1.0, 1.0])[:, :, None]
    # 桥端与便道斜交，两侧板端的进深不同。内弯的支承须沿桥底继续向后包住轮迹。
    seat = direction[0] * np.array([[1.38], [0.66]])
    inner[0] -= seat
    top = height[:, None] - np.array([0.38, 0.38])
    top[-2] -= 0.23
    top[-1] -= 0.97
    base = level - 0.82
    # 不向桥孔里铺长边坡。桥台端较陡，沿水边逐步放缓，再与陆侧合拢。
    reach = np.minimum(4.95, 2.19 + 0.71 * (top[:, 0] - level))
    reach[0] = 2.94
    reach[-1] = 2.45
    outer = xy[:, None] + normal[:, None] * (reach[:, None] * [-1.0, 1.0])[:, :, None]
    outer[0] -= seat + direction[0] * 0.63
    grid = np.empty((len(xy), 4, 3))
    grid[:, 1:3, 0] = inner[:, :, 0]
    grid[:, 1:3, 2] = inner[:, :, 1]
    grid[:, 1:3, 1] = top
    grid[:, ::3, 0] = outer[:, :, 0]
    grid[:, ::3, 2] = outer[:, :, 1]
    grid[:, ::3, 1] = base
    return grid


def shoulder_revetment(scene, plan, level, water, file, paving, patches):
    """870018167 只有外侧约半米路肩伸出自然岸线。沿弯道把挡墙脚放坡入水。"""
    road = scene["roads"][186]
    if 186 in plan["omit"] or road["bridge"] or road["width"] != 4:
        raise ValueError("沿岸便道路幅变更")
    rows = np.asarray(road["points"]).reshape(-1, 5)[27:34]
    if not np.array_equal(rows[3, [0, 2]], [-1306682, -184310]):
        raise ValueError("沿岸便道位置变更")
    arc = rows[:, 3] * 0.01
    axis = rows[:, [0, 2]] * 0.01
    normal = -across(unit(np.gradient(axis, axis=0)))
    # 左侧路缘外挑。以紧邻实铺的内侧线取高，向水面依次展开压顶、护脚和斜坡。
    along = np.linspace(-13, 16, 59)

    def sample(data):
        return np.column_stack([np.interp(along, arc - arc[3], values) for values in data.T])

    direction = unit(sample(normal))
    center = sample(axis)
    edge = center + direction * 1.77
    query = np.column_stack(
        (edge[:, 0], np.interp(along, arc - arc[3], rows[:, 1] * 0.01), edge[:, 1])
    )
    i, j = paving.tree.query(sh.points(edge))
    lane = surface_levels(query, paving.faces, i, j)
    if not np.all(np.isfinite(lane)) or not water.intersects(
        sh.LineString(center + direction * 2.15)
    ):
        raise ValueError("沿岸便道与岸线关系已变更")
    distance = np.abs(along - 1.5)
    weight = smooth((14.5 - distance) / 13.0)
    # 斜切岸线最深入的一点离道路轴线约 1.57 米。顶端内收至 1.26 米，
    # 保证路面下侧和岸坡始终有交叠，不在两者间留下纵缝。
    width = np.array([-0.83, 0.30, 0.72, 1.38, 2.45])
    # 两端都缩回陆侧，同一条折线由岸上延至水下，不用单独的矩形支座。
    run = (
        center[:, None, :]
        + direction[:, None, :]
        * (1.61 + width * (0.12 + 0.88 * weight[:, None]) + 0.48 * weight[:, None])[:, :, None]
    )
    ground = ground_levels(file, scene["tiles"], run.reshape(-1, 2), margin=4.0).reshape(
        run.shape[:2]
    )
    if not np.isfinite(ground[[0, -1]]).all():
        raise ValueError("石砌坡脚的两端未接回陆地")
    # 不能把缺少地形的顶点直接插值到水位。水线与斜向路缘相交时会在压顶切出 V 形缺口。
    crest = lane - 1.85 * smooth((distance - 4.5) / 10.0)
    h = crest[:, None] - np.array([0.38, 0.75, 1.36, 4.36, 0.0])
    h[:, -1] = level - 0.74
    if np.any(ground[[0, -1]] - h[[0, -1]] < 0.19):
        raise ValueError("沿岸便道护坡未收进原有地形")
    grid = np.stack((run[:, :, 0], h, run[:, :, 1]), axis=2)
    values = np.zeros_like(grid)
    values[:, :, 0] = along[:, None]
    values[:, :, 1] = np.clip((h - level) / 2.0, 0, 1)
    ids = np.arange(h.size).reshape(h.shape)
    faces = strip(ids[:-1], ids[1:])
    patches.append(grid.reshape(-1, 3), ([], faces, []), values.reshape(-1, 3), [], [], None)
    return dict(
        row=186,
        way=870018167,
        water=level,
        length=float(np.ptp(along)),
        wet=0.0,
        base=round(level - 0.74, 3),
        faces=len(faces),
    )


def seasonal_bank(scene, plan, file, paving, patches, profile):
    """雅巴洞至中坝，按低水位影像中露出的狭窄弯道接两侧石滩，不设置无依据的桥孔。"""
    row = 1102
    road = scene["roads"][row]
    points = np.reshape(road["points"], (-1, 5))
    if row in plan["omit"] or road["bridge"] or road["width"] != 4 or points[0, 0] != 824924:
        raise ValueError("雅巴洞至中坝的服务路发生变化")
    xy = points[:, [0, 2]] * 0.01
    center = sh.LineString(xy)
    level, water = max(water_areas(profile), key=lambda pair: pair[1].intersection(center).length)
    wetted = center.intersection(water)
    if not 140.0 < wetted.length < 142.0:
        raise ValueError("中坝服务路与两侧水边的交点已变化")
    along = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(xy, axis=0), axis=1))]
    crossed = sh.line_locate_point(center, sh.points(sh.get_coordinates(wetted)))
    begin = float(crossed.min()) - 39.0
    end = float(crossed.max()) + 39.0
    distances = np.unique(
        np.r_[np.linspace(begin, end, 185), along[(along > begin) & (along < end)]]
    )
    samples = np.column_stack([np.interp(distances, along, values) for values in xy.T])
    directions = unit(np.gradient(xy, axis=0))
    tangent = unit(
        np.column_stack([np.interp(distances, along, values) for values in directions.T])
    )
    normal = across(tangent)
    y = np.interp(distances, along, points[:, 1] * 0.01)
    i, j = paving.tree.query(sh.points(samples))
    positions = np.column_stack((samples[:, 0], y, samples[:, 1]))
    heights = surface_levels(positions, paving.faces, i, j)
    if not np.all(np.isfinite(heights)) or np.min(heights) < level + 0.25:
        raise ValueError("雅巴洞弯道有缺面或过低的车行面")

    # 端部全部埋进岸坡。中段坡肩收进两侧路缘，向水下错开放坡，露出的石滩保持连续。
    shore = smooth(np.minimum(distances - begin, end - distances) / 22.0)
    # 弯道外侧有零散的露石。两侧各自放样，避免把水线做成与车道等距的竖墙。
    widths, crests = [], []
    bottom = level - 1.78
    for sign in (-1, 1):
        shelf = np.sin(distances * 0.137 + sign * 2.3)
        stones = np.sin(distances * 0.47 - sign * 0.61) * np.cos(distances * 0.178)
        rim = 4.33 + 0.31 * shelf + 0.12 * stones
        width = np.column_stack(
            (
                np.full(len(distances), 1.67),
                np.full(len(distances), 2.37),
                3.04 + 0.11 * stones,
                3.57 + 0.18 * shelf,
                rim,
                5.18 + 0.08 * stones,
                6.4 + 0.25 * shelf,
            )
        )
        crest = np.column_stack(
            (
                heights - 0.32,
                heights - 0.54,
                heights - 0.87 + 0.05 * stones,
                level + 0.38 + 0.07 * stones,
                level + 0.09 + 0.055 * stones,
                level - 0.55 + 0.05 * stones,
                np.full(len(distances), bottom),
            )
        )
        widths.append(sign * width[:, ::sign])
        crests.append(crest[:, ::sign])
    outline = samples[:, None, :] + np.hstack(widths)[:, :, None] * normal[:, None, :]
    crest = np.hstack(crests)
    levels = bottom + shore[:, None] * (crest - bottom)
    grid = np.stack((outline[:, :, 0], levels, outline[:, :, 1]), axis=2)
    feet = grid[[0, -1]].reshape(-1, 3)
    floor = ground_levels(file, scene["tiles"], feet[:, [0, 2]], margin=4.0)
    if not np.all(np.isfinite(floor)) or np.min(floor - feet[:, 1]) < 0.2:
        raise ValueError("中坝两岸的坡脚未埋入地面")
    ids = np.arange(grid.shape[0] * grid.shape[1]).reshape(grid.shape[:2])
    faces = strip(ids[:-1], ids[1:])
    vertices, faces = attach_beaches(grid, faces, center, water, level, crossed, file, scene)
    values = np.zeros_like(vertices)
    values[:, 1] = np.clip((vertices[:, 1] - level) / 1.8, 0.0, 1.0)
    patches.append(vertices, ([], faces, []), values, [], [], None, riprap=True)
    return dict(
        row=row,
        way=1198300368,
        water=level,
        length=round(end - begin, 2),
        wet=round(wetted.length, 2),
        base=round(float(vertices[:, 1].min()), 3),
        shores=2,
        faces=len(faces),
        sections=len(distances),
        buried=round(float(np.min(floor - feet[:, 1])), 3),
    )


def shore_bank(api, key, scene, plan, file, paving, patches):
    if key == "cqloop":
        profile = read(api / "tracks.json")[key]
        return [seasonal_bank(scene, plan, file, paving, patches, profile)]
    if key != "cq1":
        return []
    bridge, road = scene["roads"][1], scene["roads"][190]
    head = np.asarray(bridge["points"]).reshape(-1, 5)
    points = np.asarray(road["points"]).reshape(-1, 5)
    if (
        not bridge["bridge"]
        or road["bridge"]
        or road["width"] != 4
        or 190 in plan["omit"]
        or 1 in plan["omit"]
        or not np.array_equal(head[-1, [0, 2]], points[0, [0, 2]])
        or not np.array_equal(points[0, [0, 2]], [-1303766, -187797])
        or points[-1, 3] != 17645
        or head[-1, 3] != 3614
    ):
        raise ValueError("嘉陵江便道与桥头位置已改变")
    profile = read(api / "tracks.json")[key]
    xy = points[:, [0, 2]] * 0.01
    center = sh.LineString(xy)
    level, water = max(water_areas(profile), key=lambda pair: pair[1].intersection(center).length)
    wet = water.intersection(center)
    if not 43.3 < wet.length < 43.6 or not water.contains(sh.Point(xy[0])):
        raise ValueError("嘉陵江便道岸线已改变")
    xy = xy[:10]
    previous = head[-2, [0, 2]] * 0.01
    direction = unit(np.vstack((xy[1] - previous, points[2:11, [0, 2]] * 0.01 - xy[:-1])))
    xyz = points[: len(xy), :3] * 0.01
    i, j = paving.tree.query(sh.points(xy))
    heights = surface_levels(xyz, paving.faces, i, j)
    if not np.isfinite(heights).all() or np.min(heights) < level + 1.7:
        raise ValueError("护岸顶面缺少便道路面")
    grid = bank_grid(xy, direction, level, heights)
    apron = grid[-1, :, [0, 2]].T
    floor = ground_levels(file, scene["tiles"], apron)
    if not np.isfinite(floor).all() or np.any(floor < grid[-1, :, 1] + 0.21):
        raise ValueError("嘉陵江便道的陆侧收口未完全埋入岸坡")

    # 路肩上沿保留直线段。两侧坡脚沿转弯前后的切向过渡，避免弯道外缘出现折角。
    stations = points[: len(grid), 3] * 0.01
    meters = np.linspace(0, len(grid) - 1, 4 * (len(grid) - 1) + 1)
    meters = np.interp(meters, np.arange(len(grid)), stations)
    feet = grid[:, ::3]
    tangent = np.gradient(feet, stations, axis=0)
    curve = CubicHermiteSpline(stations, feet, tangent)
    refined = np.empty((len(meters), 4, 3))
    refined[:, ::3] = curve(meters)
    for column in (1, 2):
        for component in range(3):
            refined[:, column, component] = np.interp(meters, stations, grid[:, column, component])
    grid = refined
    ids = np.arange(grid.shape[0] * 4).reshape(-1, 4)
    front = strip(ids[0, :2], ids[0, 3:1:-1])
    faces = np.vstack((strip(ids[:-1], ids[1:]), front))
    values = np.zeros_like(grid)
    values[:, :, 0] = meters[:, None]
    values[:, :, 1] = np.clip((grid[:, :, 1] - level) / 1.8, 0, 1)
    # 桥台端面按实际横向长度展开纹理，不能和沿岸纵向共用同一个纹理坐标。
    vertices = np.vstack((grid.reshape(-1, 3), grid[0]))
    features = np.vstack((values.reshape(-1, 3), values[0]))
    features[-4:, 0] = (grid[0, :, [0, 2]].T - xy[0]) @ across(direction[:1])[0]
    faces[-2:] += grid.size // 3
    patches.append(vertices, ([], faces, []), features, [], [], None)
    return [
        shoulder_revetment(scene, plan, level, water, file, paving, patches),
        dict(
            row=190,
            way=1287411872,
            bridge=1287411874,
            water=level,
            length=round(float(meters[-1]), 2),
            wet=round(wet.length, 2),
            base=round(float(grid[0, 0, 1]), 3),
            faces=len(faces),
        ),
    ]
