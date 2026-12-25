"""青岛西段影像核对。分开裸岩、屋顶、院内空地和屋顶下的原地面。"""

import gzip
import math

import numpy as np
import shapely as sh

from survey import elevations, read, smooth, tile_points, transform
from surfaces import heights_at

BOLI_ROOF = "ours238mxJCHN"
WEST_HALL = "ours23BVhHCHN"
EAST_HALL = "ours23BVj2CHN"
WORKSHOPS = "ours23BVcGCHN"
VILLAGE = "ours23BW3RCHN"

# 影像显示的是连续裸岩和林带。只排除对应编号，不按海拔删楼。
OUTCROPS = {
    "ours23BW5CCHN",
    "ours23BW4TCHN",
    "ours23BW5sCHN",
    "ours23BW5kCHN",
    "ours23BW4ACHN",
    "ours23BW4zCHN",
    "ours239oxuCHN",
    "ours239owpCHN",
    "ours239ow2CHN",
}

# 面积用于在底图改变时识别过时的实景校准。单位为平方米。
VERIFIED_ROOFS = {
    BOLI_ROOF: ("27283-12903", 14983),
    WEST_HALL: ("27306-12885", 18288),
    EAST_HALL: ("27306-12885", 14254),
}


def passage(base, col, row, a, b, width):
    """按 18 级航片内的相对坐标还原中心线。宽度为地面米数，通道不参与车流排班。"""
    scale = 2 * math.pi * 6378137 / 2**18
    points = np.array([a, b]) + [col, row]
    x, y = transform(3857, 32651)(*((points - 2**17) * [scale, -scale]).T)
    return sh.LineString(np.column_stack((x, -y)) - base).buffer(width * 0.5, cap_style="flat")


def courtyards(entries, base, stats):
    """仅切开影像中可辨的屋面间隔。保留相邻房屋，避免把小巷误画成整片墙。"""
    for identity, height, outline in entries:
        cuts = []
        if identity == EAST_HALL:
            cuts.append(passage(base, 218451, 103083, (-0.05, 0.486), (1.4, 0.37), 17.0))
        elif identity == WORKSHOPS:
            cuts.append(passage(base, 218448, 103079, (0.306, -0.08), (0.413, 0.61), 5.4))
        elif identity == VILLAGE:
            # 左侧橙红屋面沿狭长带分排。地面空隙包括院落和屋檐间距。
            for center, width in (
                (0.18, 2.6),
                (0.323, 3.3),
                (0.47, 2.8),
                (0.54, 1.8),
                (0.61, 1.9),
                (0.776, 4.0),
                (0.89, 2.2),
            ):
                cuts.append(
                    passage(
                        base, 218415, 103118, (-0.12, center + 0.024), (0.46, center - 0.092), width
                    )
                )
        if not cuts:
            yield identity, height, outline
            continue
        roof = outline.difference(sh.union_all(cuts))
        groups = []
        for polygon in sh.get_parts(roof):
            part = sh.set_precision(polygon.simplify(0.08), 0.01)
            if part.geom_type == "Polygon" and part.area >= 38 and part.minimum_clearance > 0.1:
                groups.append(part)
        if len(groups) < 2:
            raise ValueError(f"{identity} 屋面间隔未切开")
        groups.sort(key=lambda p: p.centroid.y if identity != WORKSHOPS else p.centroid.x)
        stats["separatedSites"] += 1
        stats["separateWings"] += len(groups)
        for i, part in enumerate(groups):
            yield f"{identity}/{i}", height, part


def finish(identity):
    if identity == BOLI_ROOF or identity == EAST_HALL + "/0":
        return "bands"
    if identity == WEST_HALL:
        return "array"
    if identity == EAST_HALL + "/1" or identity == WORKSHOPS + "/0":
        return "slate"
    if identity.startswith(VILLAGE + "/"):
        return "tiles"
    if identity == WORKSHOPS + "/1":
        return "pale"


def align_trees(api, output, label, tile, original):
    """树林的平面位置和树种不变，只对有地形修正的格子按新三角面重取树根高度。"""
    if not tile.get("forest"):
        return 0
    relative = "woodland/" + tile["forest"] + ".gz"
    rows = (
        np.frombuffer(gzip.decompress((api / relative).read_bytes()), "<u2").reshape(-1, 4).copy()
    )
    corners = np.asarray(tile["c"]).reshape(4, 2)
    xy = corners[0] + (rows[:, :2] / 65535.0) @ (corners[1:3] - corners[0])
    a = elevations({label: original}, xy)
    b = elevations({label: tile}, xy)
    change = np.abs(a - b) > 0.0001
    if not np.any(change):
        return 0
    if np.min(b[change]) < 0 or not np.isfinite(b[change]).all():
        raise ValueError("树根落在有效地形之外")
    rows[change, 2] = np.rint(b[change] * 10).astype(np.uint16)
    dest = output / relative
    dest.parent.mkdir(parents=True, exist_ok=True)
    with dest.open("xb") as file:
        file.write(gzip.compress(rows.tobytes(), mtime=0))
    return int(change.sum())


def yard_grade(api, tiles, entries, road_index, fixed, base, terrain, identity):
    """以建筑四周的地形拟合缓坡。锁定开挖边、既有道路和地块外框，保持地形索引不变。"""
    key, area = VERIFIED_ROOFS[identity]
    found = [shape for source, _, shape in entries if source == identity]
    if len(found) != 1 or abs(found[0].area - area) > 10:
        raise ValueError(f"{identity} 大屋面轮廓已变，请核对影像")
    outline = found[0]
    tile = tiles[key]
    if tile.get("slopes") or tile.get("shore"):
        raise ValueError("原地形已增加局部加密或裁切，需重新定位屋面")
    size = math.isqrt(len(tile["e"]))
    side = size - 1
    if size != 65:
        raise ValueError("屋面地形网格分辨率变化")
    step = np.linspace(0, 1, size)
    grid = np.stack(np.meshgrid(step, step), axis=-1).reshape(-1, 2)
    xy = tile_points(tile["c"], grid[:, 0], grid[:, 1])
    gap = sh.distance(sh.points(xy), outline)
    before = np.asarray(tile["e"]) * 0.2
    loop = outline.buffer(34).exterior
    ring = sh.get_coordinates(
        sh.line_interpolate_point(loop, np.arange(128) / 128, normalized=True)
    )
    # 泊里的去地物图在屋面中心仍有明显凸起，采用 34 米外圈。大珠山以东用外圈的去地物高程。
    ground = (
        elevations(tiles, ring)
        if identity == BOLI_ROOF
        else terrain.heights(ring + base, 32651, "fabdem")
    )
    center = ring.mean(axis=0)
    design = np.column_stack((ring - center, np.ones(len(ring))))
    plane = np.linalg.lstsq(design, ground, rcond=None)[0]
    roof = float(before[gap < 0.01].max())
    if (
        not np.all(np.isfinite(ground))
        or np.ptp(ground) > 3
        or roof - plane[2] < 6
        or np.linalg.norm(plane[:2]) > 0.015
    ):
        raise ValueError("屋面相对外圈地面不再是孤立凸起，不自动压低山坡")
    # 此处没有细分坡面。左上、左下、右上和右上、左下、右下与 terrainSurface() 顺序相同。
    z, x = np.indices((side, side))
    tip = (z * size + x).ravel()
    triangles = np.stack(
        (tip, tip + size, tip + 1, tip + 1, tip + size, tip + size + 1), axis=1
    ).reshape(-1, 3)
    blocked = np.any((grid == 0) | (grid == 1), axis=1)
    cuts = read(api / "paving/qd13.gz")["cuts"][key]
    skipped = triangles[np.asarray(cuts["skip"], int)]
    blocked[skipped.ravel()] = True
    # 东侧旧房和新房之间相隔 13 米，共用的三角形宽约 16 米。按顶点离旧墙的距离
    # 收坡，再用完整旧楼基复核埋深，以免把旧房高侧的屋面高度带回新楼。
    projection, distance = fixed.query_nearest(
        sh.points(xy), max_distance=24, return_distance=True, all_matches=False
    )
    retention = np.ones(len(xy))
    retention[projection[0]] = smooth((distance - 6) / 12)
    # 保护一整格路基。斜向的三角形即使只在最远端碰到路肩，也要另按接触多边形量取变化。
    cell_size = float(np.linalg.norm(xy[1] - xy[0]))
    locked, _ = road_index.query(sh.points(xy), predicate="dwithin", distance=cell_size)
    blocked[locked] = True
    target = (xy - center) @ plane[:2] + plane[2]
    if identity != BOLI_ROOF:
        target += 0.35
    strength = smooth((32 - gap) / 20) * retention
    levels = before - np.maximum(0, before - target) * strength
    levels[blocked] = before[blocked]
    updated = np.rint(levels * 5).astype(int)
    delta = updated - np.asarray(tile["e"])
    if np.any(delta > 0) or np.any(delta[skipped]) or np.min(delta) < -60:
        raise ValueError("坡面改动超出屋顶修正范围")
    changed = triangles[np.any(delta[triangles] != 0, axis=1)]
    shapes = sh.polygons(xy[changed])
    i, j = road_index.query(shapes, predicate="intersects")
    below = 0.0
    if len(i):
        coords, ref = sh.get_coordinates(
            sh.intersection(shapes[i], road_index.geometries[j]), return_index=True
        )
        field = np.column_stack((xy[:, 0], -delta * 0.2, xy[:, 1]))
        below = float(heights_at(field[changed[i[ref]]], coords).max(initial=0.0))
        if below > 0.2:
            raise ValueError("路肩下方的土面变化超过原高程网格的一档")
    tile["e"] = updated.tolist()
    return dict(
        source=identity,
        tile=key,
        area=round(outline.area, 2),
        surrounding=[round(float(g), 3) for g in np.percentile(ground, [0, 50, 100])],
        planeGrade=float(round(np.linalg.norm(plane[:2]), 5)),
        fromLevel=round(roof, 3),
        finalLevel=round(float(updated[gap < 0.01].max() * 0.2), 3),
        unchangedCutFaces=len(skipped),
        shoulderGroundDrop=round(below, 5),
        vertices=int(np.count_nonzero(delta)),
        maximumLowering=round(float(-delta.min() * 0.2), 3),
    )
