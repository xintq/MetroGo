"""双洞口覆土、两侧翼墙和跨路廊道的共边三角网。所有位置均为米制投影。"""

from dataclasses import dataclass, field

import numpy as np
from scipy.ndimage import gaussian_filter1d, maximum_filter1d, minimum_filter, minimum_filter1d

from portal_terrain import AXIS, OFFSETS, Portal, Site, elevation
from slope_banks import DROPS, roadside_crown, smooth, stone_faces, terraces

SHOULDER = len(DROPS) - 1
CROWN = 9
WIDTH = SHOULDER * 2 + CROWN
MONORAILS = {"cq2", "cq3", "cq3b"}


def strip(first, second):
    """相邻两排顶点间的三角网。共用边，坡度变化时没有独立方块重叠。"""
    return np.stack(
        (
            first[..., :-1],
            first[..., 1:],
            second[..., :-1],
            second[..., :-1],
            first[..., 1:],
            second[..., 1:],
        ),
        axis=-1,
    ).reshape(-1, 3)


def width_at_sides(portal: Portal, site: Site, width, transition, ridge):
    """分别找路缘或房屋前的坡脚位置，用前后两排的限宽防止避让时出现尖角。"""
    sides = []
    shoulder = np.linspace(0.0, 1.0, SHOULDER + 1)[None, 1:]
    steps = np.arange(len(width))
    distance = portal.margin - 2.0
    for side in (-1, 1):
        gap = OFFSETS[None, :] * side - width[:, None]
        room = np.min(np.where((gap > -0.62) & site.obstacle, gap - 1.31, 50.0), axis=1)
        outer = elevation(site.surface, width * side)
        slope_height = np.maximum(2.0, portal.center[:, 1] + 6.42 + ridge - outer)
        wave = 5.4 * np.sin(0.065 * portal.meters - 1.7 * side) + 2.2 * np.sin(
            0.173 * portal.meters + 0.9 * side
        )
        spread = 10.0 + 1.61 * slope_height + wave
        mouth = np.where(
            steps * 2 <= distance + 0.01,
            site.wings.get((0, side), 1.0),
            site.wings.get((-1, side), 1.0),
        )
        free = np.minimum.reduce(
            [
                np.maximum(0.32, room),
                np.maximum(6.0, spread),
                OFFSETS[-1] - width,
                mouth + distance * 1.19,
            ]
        )
        # 跨过下层道路时由土坡过渡到近乎直立的廊道外壳。
        free = np.maximum(0.072, free * (1.0 - 0.977 * transition))
        limit = steps * 2.24
        reach = np.minimum.accumulate(free - limit) + limit
        reach = np.minimum.accumulate((reach + limit)[::-1])[::-1] - limit
        # 局部收窄后平滑推开坡脚，避免两米一排的锯齿。只向坡内收，不能越过路缘。
        shoulder_line = gaussian_filter1d(minimum_filter1d(reach, 3), 1.47, mode="nearest")
        reach = np.minimum(reach, shoulder_line)
        sides.append((width[:, None] + reach[:, None] * shoulder) * side)
    span = width[:, None] * np.linspace(-1.0, 1.0, CROWN)[None, :]
    return np.hstack((sides[0][:, ::-1], span, sides[1]))


@dataclass
class Profile:
    xyz: np.ndarray
    along: np.ndarray
    across: np.ndarray
    bridge: np.ndarray
    bottom: np.ndarray
    growth: np.ndarray
    ground: np.ndarray


def section_grid(portal: Portal, site: Site, key, near_span=None):
    station = portal.meters
    top = portal.center[:, 1]
    near = np.abs(OFFSETS)[None, :] < portal.half[:, None] + 3.6
    low_pass = np.any(near & np.isfinite(site.clearance), axis=1)
    if near_span is not None:
        # 菜园坝等桥头，洞底比沿江地面高数十米。邻近原图桥跨且双线下方均未贴山时，
        # 延续封闭廊道并按地形落墩。只改变外部承托，不改隧道内景、里程或轨面。
        drop = top - np.percentile(site.surface[:, AXIS - 5 : AXIS + 6], 80, axis=1)
        high = near_span & (drop > 17.5)
        low_pass |= maximum_filter1d(high, 43) & (drop > 9.2)
    bridge = maximum_filter1d(low_pass, 11)
    transition = gaussian_filter1d(maximum_filter1d(low_pass, 9).astype(float), 1.25)
    opening = smooth((portal.margin - 2.0) / 11.0)
    amplitude = (
        2.65
        + 2.17 * np.cos(station * 0.046)
        + 1.2 * np.sin(station * 0.163)
        + 0.79 * np.cos(station * 0.081)
    )
    ridge = (0.45 + amplitude) * opening * (1.0 - transition)
    # 接近已被原地形覆盖的部分，只放坡到近处山地。
    ridge *= smooth((top + 7.5 - np.mean(site.surface[:, AXIS - 2 : AXIS + 2], axis=1)) / 4.3)
    width = portal.half + 3.16
    across = width_at_sides(portal, site, width, transition, ridge)
    xz = portal.center[:, None, [0, 2]] + across[:, :, None] * portal.normal[:, None, :]
    surface = elevation(site.surface, across)
    shoulder = np.linspace(0.0, 1.0, SHOULDER + 1)[1:]
    fraction = np.r_[shoulder[::-1], np.zeros(CROWN), shoulder]
    # 峰线沿山势左右变化，洞顶留足拱壳、接触线和测绘采样误差的厚度。
    s = station[:, None]
    tone = 0.17 * np.sin(0.23 * s + 0.28 * across) + 0.17 * np.cos(0.34 * across - 0.137 * s)
    mound = np.sin(0.09 * s + across * 0.13) * 0.75 + 0.62 * np.cos(0.036 * s - across * 0.19)
    crest = top[:, None] + 6.61 + tone * 0.42 + ridge[:, None] * (0.91 + 0.22 * tone)
    crest += mound * opening[:, None] * 1.3 * (1 - transition[:, None])
    # 对斜交面的三个顶点同时限高，不能只在相交的那个顶点处理。
    oblique = minimum_filter(site.cap, size=(3, 7))
    ceiling = oblique[np.arange(len(top))[:, None], np.rint(across + AXIS).astype(int)]
    lateral = np.maximum(0.0, np.abs(across) - portal.half[:, None])
    roof = top[:, None] + 2.86 + np.sqrt(np.maximum(0.0, 3.41**2 - lateral**2))
    crown = np.minimum(ceiling, np.where(bridge[:, None], roof, crest))
    minimum = top[:, None] + 6.11 - 0.13 * lateral**2
    middle = slice(SHOULDER, SHOULDER + CROWN)
    crown[:, middle] = np.maximum(crown[:, middle], minimum[:, middle])
    crown[:, middle] = roadside_crown(
        xz[:, middle], top, site.paving, crown[:, middle], minimum[:, middle], bridge
    )
    for start, direction in ((SHOULDER, -1), (SHOULDER + CROWN - 1, 1)):
        side = start + direction * np.arange(1, SHOULDER + 1)
        spread = abs(across[:, side] - across[:, start, None])
        crown[:, side] = np.minimum(crown[:, side], crown[:, start, None] + 0.28 * spread)
    # 土坡埋进原地面；经过下层道路时，墙脚接到承轨板，禁止继续填土。
    bottom = top - (1.92 if key in MONORAILS else 0.97)
    foot = np.where(bridge[:, None], bottom[:, None], surface - 0.69)
    blend = 1.0 - smooth(fraction**1.13)
    height = foot + (crown - foot) * blend
    height[:, fraction > 0] = np.minimum(height[:, fraction > 0], ceiling[:, fraction > 0])
    terraces(across, height, bridge, ceiling)
    growth = (
        smooth((height - surface + 0.32) / 1.37)
        * (0.85 + 0.14 * np.sin(across * 0.19 + s * 0.11))
        * (1.0 - 0.26 * fraction)
    )
    vertices = np.stack([xz[:, :, 0], height, xz[:, :, 1]], axis=2)
    # 廊道伸缩缝随断面正交铺设。砌石翼墙沿山坡斜向排布。
    along = np.where(bridge[:, None], s, s + across * 0.47)
    return Profile(vertices, along, across, bridge, bottom, growth, surface)


@dataclass
class Mesh:
    vertices: list = field(default_factory=list)
    attributes: list = field(default_factory=list)
    soil: list = field(default_factory=list)
    walls: list = field(default_factory=list)
    casing: list = field(default_factory=list)
    plants: list = field(default_factory=list)
    count: int = 0

    def append(self, points, meters, growth, relative):
        size = points.shape[:-1]
        forms = np.broadcast_arrays(meters, growth, relative, np.empty(size))
        ids = np.arange(self.count, self.count + int(np.prod(size))).reshape(size)
        self.count += ids.size
        self.vertices.append(points.reshape(-1, 3))
        self.attributes.append(np.stack(forms[:3], axis=-1).reshape(-1, 3))
        return ids

    def faces(self):
        vertices = np.vstack(self.vertices)
        soil = np.vstack(self.soil)
        # 上表面保持向上的法线，返程和正向在同一片航片上受光。
        a, b, c = vertices[soil].transpose(1, 0, 2)
        dark = np.cross(b - a, c - a)[:, 1] < 0
        soil[dark] = soil[dark, ::-1]
        walls = np.vstack(self.walls)
        a, b, c = vertices[walls].transpose(1, 0, 2)
        walls = walls[np.linalg.norm(np.cross(b - a, c - a), axis=1) > 1e-8]
        return (
            vertices,
            np.vstack(self.attributes),
            [soil, walls, np.vstack(self.casing)],
        )


def wing(mesh, portal, site, profile, end, side, row, extent):
    """从洞门侧墙向外展开弧形坡脚。两侧分别让开公路、站房和既有台地。"""
    axis = portal.normal[end]
    center = portal.center[end]
    tangent = portal.approach(end)
    direction = 1 if (portal.meters[1] > portal.meters[0]) == (end == 0) else -1
    half = portal.half[end] + 3.16
    columns = np.arange(SHOULDER + 1)
    indices = SHOULDER - columns if side < 0 else SHOULDER + CROWN - 1 + columns
    first = profile.xyz[end, indices]
    previous = row[indices]
    width = abs(profile.across[end, indices[-1]]) - half
    if width <= 4.0:
        return False
    x = columns / SHOULDER
    reach = min(extent * 0.83, 17.0)
    tone = 0.17 * np.sin(0.53 * x * width + center[0])
    point = first[0].copy()
    point[1] = min(profile.bottom[end], site.land.level(point[None, [0, 2]])[0] - 0.9)
    prior = mesh.append(point[None], profile.along[end, indices[0]], 0.0, point[1] - center[1])[0]
    for step in range(1, 11):
        t = step * 0.1
        outward = smooth(t) * 2.9
        dx = half + outward + x * (width * (1 - 0.59 * t * t) - outward * 0.6)
        d = reach * t * (1 - 0.30 * x + 0.03 * np.sin(x * 4.77 + t))
        pos = center[[0, 2]] + (side * dx[:, None]) * axis + d[:, None] * tangent
        base = site.land.level(pos)
        blend = (1 - smooth(t**1.05)) * (1 - smooth(x**1.13))
        # 横切斜坡时，坡脚跟随当地地面起伏。不能把洞门第一排的绝对高度
        # 直接向外拉到低洼处，否则收尾会露出悬空三角面。
        thickness = first[:, 1] - (profile.ground[end, indices] - 0.69)
        h = base - 0.69 + thickness * (1 - smooth(t))
        h += np.sin(np.pi * t) * tone * blend
        area = np.column_stack([pos[:, 0], h, pos[:, 1]])
        u = portal.meters[end] - direction * d + side * dx * 0.47
        growth = smooth((h - base) / 1.2) * 0.88
        current = mesh.append(area, u, growth, h - center[1])
        mesh.soil.append(strip(previous, current))
        point = area[0].copy()
        point[1] = min(profile.bottom[end], base[0] - 0.88)
        foot = mesh.append(point[None], u[0], 0.0, point[1] - center[1])[0]
        mesh.walls.append(np.array([[previous[0], current[0], prior], [prior, current[0], foot]]))
        previous, prior = current, foot
    return True


def close_end(mesh, portal, site, profile, end, rows):
    """门额以上为顶盖，轨道两侧是翼墙，轨道下方只封到板底。"""
    lower = profile.xyz[end].copy()
    lower[:, 1] = np.minimum(profile.bottom[end], lower[:, 1] - 0.1)
    rail = portal.center[end, 1]
    bottom = mesh.append(lower, profile.along[end], 0.0, lower[:, 1] - rail)
    for side in (-1, 1):
        extent = site.wings.get((end, side))
        if (
            not profile.bridge[end]
            and extent
            and wing(mesh, portal, site, profile, end, side, rows[end], extent)
        ):
            continue
        columns = slice(0, SHOULDER + 1) if side < 0 else slice(-SHOULDER - 1, None)
        mesh.walls.append(strip(rows[end, columns], bottom[columns]))
    if profile.bridge[end]:
        return
    floor = lower[[0, -1]].copy()
    floor[:, 1] = min(profile.bottom[end] - 0.04, np.min(profile.ground[end]) - 1.84)
    foot = mesh.append(floor, profile.along[end, [0, -1]], 0.0, floor[:, 1] - rail)
    mesh.walls.append(strip(bottom[[SHOULDER, -1 - SHOULDER]], foot))


def shape(portal, site, profile):
    mesh = Mesh()
    rail = portal.center[:, 1, None]
    rows = mesh.append(profile.xyz, profile.along, profile.growth, profile.xyz[:, :, 1] - rail)
    width = portal.half + 3.16
    spread = (
        np.where(profile.across > 0, profile.across[:, -1, None], -profile.across[:, 0, None])
        - width[:, None]
    )
    side = np.abs(profile.across) > width[:, None] + 0.001
    faces = strip(rows[:-1], rows[1:])
    casing = profile.bridge[faces // WIDTH].all(axis=1)
    stone = (spread.ravel()[faces] < 3.7).any(axis=1) & side.ravel()[faces].any(axis=1)
    stone |= stone_faces(profile.xyz)
    mesh.soil.append(faces[~stone & ~casing])
    mesh.walls.append(faces[stone & ~casing])
    # 反向洞口的断面顺序相反。顶板法线向上、梁底向下，避免背面阴影偏移在弧顶形成暗纹。
    deck = faces[casing]
    a, b, c = profile.xyz.reshape(-1, 3)[deck].transpose(1, 0, 2)
    flip = np.cross(b - a, c - a)[:, 1] < 0
    deck[flip] = deck[flip, ::-1]
    mesh.casing.append(deck)
    # 两侧的下缘。下穿路段布设连续梁底，梁底不得斜插进入洞口道路。
    lower = profile.xyz[:, [0, -1]].copy()
    lower[:, :, 1] = np.minimum(profile.bottom[:, None], profile.ground[:, [0, -1]] - 1.0)
    lower[profile.bridge, :, 1] = profile.bottom[profile.bridge, None]
    feet = mesh.append(lower, profile.along[:, [0, -1]], 0.0, lower[:, :, 1] - rail)
    both = profile.bridge[1:] & profile.bridge[:-1]
    for index in (0, -1):
        line = np.column_stack([rows[:, index], feet[:, index]])
        edges = strip(line[:-1], line[1:])
        mask = both.repeat(2)
        mesh.walls.append(edges[~mask])
        # 廊道两侧的上表面已一直收至梁底。在此再接一条侧墙会产生零面积三角形。
    underside = strip(feet[:-1][both], feet[1:][both])
    a, b, c = lower.reshape(-1, 3)[underside - feet.min()].transpose(1, 0, 2)
    flip = np.cross(b - a, c - a)[:, 1] > 0
    underside[flip] = underside[flip, ::-1]
    mesh.casing.append(underside)
    close_end(mesh, portal, site, profile, 0, rows)
    if portal.both_ends:
        close_end(mesh, portal, site, profile, -1, rows)
    return mesh.faces()
