"""利用原图江岸生成雅巴洞和中坝两侧裸露块石。"""

import numpy as np
import shapely as sh
from scipy.ndimage import gaussian_filter1d

from junction_mesh import triangulate
from streets import unit, across
from surfaces import heights_at
from slope_banks import smooth
from rendered import ground_levels
from portal_mesh import strip


def beach_band(center, water, level, station):
    # 长江外环与中坝岛的内环方向不固定。用水域几何核实两岸向陆侧的法线。
    landing = center.interpolate(station)
    ring = min(sh.get_parts(water.boundary), key=lambda part: part.distance(landing))
    if landing.distance(ring) > 0.01 or ring.length < 650:
        raise ValueError("江滩两岸接坡位置不在预期的岸线")
    anchor = ring.project(landing)
    d = np.arange(-222.0, 223.0, 1.0)
    samples = sh.get_coordinates(sh.line_interpolate_point(ring, (d + anchor) % ring.length))
    along = unit(gaussian_filter1d(np.gradient(samples, axis=0), 4, axis=0))
    inward = across(along)
    middle = len(d) // 2
    if water.contains(sh.Point(samples[middle] + inward[middle])):
        inward = -inward
    side = samples + inward * 3.0
    outside = samples - inward * 2.7
    if np.any(sh.contains(water, sh.points(side))) or not np.all(
        sh.contains(water, sh.points(outside))
    ):
        raise ValueError("中坝坡脚不能跨到另一侧水岸")
    # DEM 记录的是固定 168 米的旧水面。两端和内缘收进其下，露出面沿实际岸线起伏。
    wave = np.sin(d * 0.145 + station) + 0.48 * np.sin(d * 0.41) + 0.21 * np.cos(d * 0.93)
    margin = np.column_stack(
        (
            -2.9 - 0.11 * wave,
            -1.52 - 0.14 * wave,
            -0.65 - 0.13 * wave,
            0.36 + 0.14 * wave,
            1.35 + 0.27 * wave,
            2.77 + 0.22 * wave,
            4.36 + 0.19 * wave,
            6.34 + 0.3 * wave,
            8.48 + 0.3 * wave,
        )
    )
    ceiling = np.column_stack(
        (
            -1.65 + 0.02 * wave,
            -0.58 + 0.06 * wave,
            0.07 + 0.044 * wave,
            0.22 + 0.055 * wave,
            0.34 + 0.079 * wave,
            0.14 + 0.048 * wave,
            -0.34 + 0.06 * wave,
            -1.03 + 0.03 * wave,
            -1.66 + 0.03 * wave,
        )
    )
    # 向两端渐渐收进旧地面，坡脚在水下闭合。
    fade = smooth((212 - np.abs(d)) / 34.0)
    levels = level - 1.82 + fade[:, None] * (ceiling + 1.82)
    outline = samples[:, None, :] + margin[:, :, None] * inward[:, None, :]
    both = np.stack((outline[:, :, 0], levels, outline[:, :, 1]), axis=2)
    if not sh.LineString(outline[:, -1]).is_simple or not sh.LineString(outline[:, 0]).is_simple:
        raise ValueError("江岸块石在急弯处折回")
    ids = np.arange(len(d) * both.shape[1]).reshape(len(d), -1)
    faces = strip(ids[:-1], ids[1:])
    vertices = both.reshape(-1, 3)
    a, b, c = vertices[faces].transpose(1, 0, 2)
    det = np.cross(b - a, c - a)[:, 1]
    if np.min(np.abs(det)) < 0.001 or np.min(det) * np.max(det) < 0:
        raise ValueError("江岸出现翻面 " + str((det.min(), det.max())))
    if np.max(det) < 0:
        faces = faces[:, ::-1]
    return both, faces


def outline(grid):
    loop = np.concatenate((grid[:, 0], grid[-1, 1:], grid[-2::-1, -1], grid[0, -2:0:-1]))
    surface = sh.Polygon(loop[:, [0, 2]])
    if not surface.is_valid:
        raise ValueError("江滩外缘存在折回")
    return surface


def height_field(points, faces, samples, base):
    triangles = points[faces]
    polygons = sh.polygons(triangles[:, :, [0, 2]])
    tree = sh.STRtree(polygons)
    i, j = tree.query(sh.points(samples), predicate="dwithin", distance=0.00012)
    levels = np.full(len(samples), base)
    np.maximum.at(levels, i, heights_at(triangles[j], samples[i]))
    return levels


def attach_beaches(grid, faces, center, water, level, crossed, file, scene):
    surfaces = [grid]
    groups = [faces]
    feet = []
    probes = []
    axis = np.arange(-13.0, 13.0, 0.6)
    lattice = np.stack(np.meshgrid(axis, axis), axis=-1).reshape(-1, 2)
    for at in [float(crossed.min()), float(crossed.max())]:
        band, polys = beach_band(center, water, level, at)
        groups.append(polys)
        surfaces.append(band)
        feet.append(band[:, -1, [0, 2]])
        anchor = sh.get_coordinates(center.interpolate(at))[0]
        probes.append(lattice + anchor)
    lands = np.vstack(feet)
    floor = ground_levels(file, scene["tiles"], lands, margin=4.0)
    if not np.all(np.isfinite(floor)) or np.min(floor) < level - 1.45:
        raise ValueError("两侧接岸端没有沉入陆地")
    # 把石滩与路堤都投向同一张三角网。两者不再相互叠压或在交界处露出裁切面。
    region = sh.union_all([outline(s) for s in surfaces])
    if not isinstance(region, sh.Polygon) or len(region.interiors):
        raise ValueError("两处江滩的接坡存在缺口")
    grids = [g.reshape(-1, 3) for g in surfaces]
    samples = np.vstack([g[:, [0, 2]] for g in grids] + probes)
    coords, rows, _ = triangulate(region, samples)
    road, left, right = [
        height_field(g, f, coords, level - 3.0) for g, f in zip(grids, groups, strict=True)
    ]
    bank = np.maximum(left, right)
    # 在横坡接近时平滑取较高一面。岸脚与路肩的差值较大时保留各自的原始高程。
    blend = np.maximum(0.85 - np.abs(road - bank), 0.0) ** 2 / (4 * 0.85)
    y = np.maximum(road, bank) + blend * smooth((np.minimum(road, bank) - level + 1.28) / 0.84)
    if np.min(y) < level - 1.83:
        raise ValueError("石滩接合处找不到原始坡面")
    vertices = np.round(np.column_stack([coords[:, 0], y, coords[:, 1]]), 3)
    a, b, c = vertices[rows].transpose(1, 0, 2)
    if np.min(-np.cross(b - a, c - a)[:, 1]) < 0.0000001:
        raise ValueError("两岸接坡含毫米取整后的退化面")
    return vertices, rows[:, ::-1]
