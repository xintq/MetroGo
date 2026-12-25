"""将相连的支路、接道与场地作为一片地面放坡。所有高度均从实绘的三角网还原。"""

import numpy as np
from scipy.spatial import cKDTree
import shapely as sh

from bank_contacts import ground_trace
from end_banks import raised_ends
from lane_contact import surface_levels
from rendered import FaceIndex, ground_levels, intersect
from slope_banks import smooth
from verge_banks import obstacles

STEP = 0.5
OFFSETS = np.asarray([[0, 0], [1, 0], [0, 1], [1, 1]])


def pads(plan):
    for site in plan.get("sites", {}).values():
        for field in site.get("grounds", []):
            yield field
            yield from field.get("walks", [])


def surface(patch):
    xyz = np.asarray(patch["vertices"]).reshape(-1, 3) * [1 / 256, 0.001, 1 / 256]
    xyz[:, 1] += 0.032
    return xyz.astype(np.float32).astype(float)


def pad_index(plan):
    groups = [surface(patch)[np.asarray(patch["faces"]).reshape(-1, 3)] for patch in pads(plan)]
    return FaceIndex(np.vstack(groups)) if groups else None


def samples(pairs):
    """以不超过 22 厘米的间距取外缘标高。首尾相邻的两段使用同一个端点。"""
    distances = np.linalg.norm(pairs[:, 1] - pairs[:, 0], axis=1)
    count = np.maximum(1, np.ceil(distances / 0.22).astype(int))
    segment = np.repeat(np.arange(len(count)), count)
    along = np.arange(len(segment)) - np.repeat(np.cumsum(count) - count, count)
    t = along / count[segment]
    first, last = pairs[segment].transpose(1, 0, 2)
    return first + (last - first) * t[:, None]


def supports(plan, scene, references, pavement):
    sources = []
    ways = set()
    links = set()
    for patch in pads(plan):
        if patch.get("ends"):
            links.add(patch["way"])
            links.add(patch.get("street"))
            links.add(patch.get("other"))
        if patch.get("fill", 0) < 280 or not patch.get("rim"):
            continue
        rim = np.asarray(patch["rim"]).reshape(-1, 4)
        sources.append(samples(surface(patch)[rim[:, :2]]))
        ways.add(patch["way"])
    if not sources:
        return [], set()
    for rim in raised_ends(scene, plan, references):
        if rim.bridge or rim.way not in links:
            continue
        # 只接实绘路面。沿原图高程外推会忽略尽端圆弧自身的纵坡。
        inner = rim.edge - rim.outward * 0.22
        i, j = pavement.tree.query(sh.points(inner))
        probe = np.column_stack((inner[:, 0], rim.height, inner[:, 1]))
        levels = surface_levels(probe, pavement.faces, i, j)
        use = np.isfinite(levels) & (abs(levels - rim.height) < 0.95)
        profile = np.column_stack((rim.edge[:, 0], levels, rim.edge[:, 1]))
        pairs = np.stack((profile[:-1], profile[1:]), axis=1)
        good = pairs[use[:-1] & use[1:]]
        if len(good):
            sources.append(samples(good))
            ways.add(rim.way)
    return sources, ways


def land_grid(sources):
    """重叠的放坡范围使用全图同一套半米网格。相接的圆角不留竖缝，不叠放两片草坡。"""
    cells = []
    for curve in sources:
        xz = curve[:, [0, 2]]
        lo = np.floor((xz.min(axis=0) - 8.0) / STEP).astype(int)
        hi = np.ceil((xz.max(axis=0) + 8.0) / STEP).astype(int)
        x, z = np.meshgrid(np.arange(lo[0], hi[0]), np.arange(lo[1], hi[1]))
        local = np.column_stack((x.ravel(), z.ravel()))
        distance = cKDTree(xz).query((local + 0.5) * STEP)[0]
        cells.append(local[distance < 7.65])
    cells = np.unique(np.vstack(cells), axis=0)
    corners = (cells[:, None] + OFFSETS).reshape(-1, 2)
    points, lookup = np.unique(corners, axis=0, return_inverse=True)
    faces = lookup.reshape(-1, 4)[:, [0, 2, 1, 1, 2, 3]].reshape(-1, 3)
    return points * STEP, faces


def slope(xz, floor, sources):
    """在临街一侧留出路缘高度，向外缓慢降低坡度。路头接人行通道时平滑混合两边的高度。"""
    anchors = np.vstack(sources)
    distance, nearest = cKDTree(anchors[:, [0, 2]]).query(xz, k=min(len(anchors), 12))
    delta = distance - distance[:, :1]
    weight = np.exp(-5.3 * delta - 0.38 * distance**2)
    level = np.sum(anchors[nearest, 1] * weight, axis=1) / weight.sum(axis=1)
    rise = level - floor
    breadth = np.clip(1.63 + rise * 2.45, 1.65, 7.0)
    reveal = np.clip(0.13 * rise, 0.14, 0.29)
    drop = smooth(np.maximum(distance[:, 0] - 0.24, 0.0) / breadth)
    height = (np.maximum(0, rise - reveal + 0.16)) * (1.0 - drop) - 0.16
    return floor + height


def boundary(faces):
    edges = np.sort(faces[:, [0, 1, 1, 2, 2, 0]].reshape(-1, 2), axis=1)
    unique, counts = np.unique(edges, axis=0, return_counts=True)
    if counts.max() > 2:
        raise ValueError("场地边坡重面")
    return unique[counts == 1]


def lower_to_clear(vertices, faces, model):
    """逐面裁切，按交叠区最小高差下调。即使锐角只压到车道几厘米也必须留出净距。"""
    i, _, _, low, _ = intersect(vertices[faces], model)
    lower = np.zeros(len(vertices))
    np.maximum.at(lower, faces[i], (0.117 - low)[:, None])
    vertices[:, 1] -= np.ceil(lower * 1000) * 0.001


def check_site_fill(plan, filename, pavement):
    """从下发的地块索引合回共享顶点，复核外边、树池等内孔和所有叠合区间。"""
    sheets = []
    for site in plan.get("sites", {}).values():
        ground = site.get("portalGround")
        if not ground or not ground.get("siteFill"):
            continue
        begin, size = ground["siteFill"]
        rows = np.asarray(ground["xyz"]).reshape(-1, 6)
        faces = np.asarray(ground["soil"][begin : begin + size]).reshape(-1, 3)
        if size != faces.size or not size or faces.min() < ground["soilStart"]:
            raise ValueError("场地坡面索引不完整")
        sheets.append(rows[faces, :3])
    if not sheets:
        return dict(faces=0, edges=0, conflicts=0)
    xyz, indices = np.unique(np.vstack(sheets).reshape(-1, 3), axis=0, return_inverse=True)
    positions = (xyz * 0.001).astype(np.float32).astype(float)
    faces = indices.reshape(-1, 3)
    if len(np.unique(xyz[:, [0, 2]], axis=0)) != len(positions):
        raise ValueError("场地接坡在同一位置出现两个高程")
    triangles = positions[faces]
    a, b, c = triangles.transpose(1, 0, 2)
    area = np.cross(b - a, c - a)[:, 1] * 0.5
    if not np.all(area == STEP * STEP * 0.5):
        raise ValueError("场地接坡的网格退化或翻面")
    edge = boundary(faces)
    depth, gap, count = ground_trace(filename, positions[edge])
    conflicts = np.count_nonzero((depth < 0.1) | (gap > 0.006) | ~np.isfinite(depth))
    minimum = np.inf
    tests = 0
    for model in (pavement, pad_index(plan)):
        _, _, _, low, _ = intersect(triangles, model)
        minimum = min(minimum, low.min(initial=np.inf))
        tests += len(low)
        conflicts += int(np.count_nonzero(low < 0.1))
    return dict(
        faces=len(faces),
        area=float(area.sum()),
        edges=len(edge),
        intervals=count,
        contacts=tests,
        minimumCover=round(float(minimum), 6) if np.isfinite(minimum) else None,
        minimumEmbed=round(float(depth.min()), 6),
        conflicts=int(conflicts),
    )


def site_banks(
    api, key, scene, plan, drawn, pavement, protected, trains, tube, patches, references
):
    sources, ways = supports(plan, scene, references, pavement)
    if not sources:
        return {}
    xz, faces = land_grid(sources)
    filename = drawn / (key + ".ground")
    floor = ground_levels(filename, scene["tiles"], xz, margin=2)
    solid = np.isfinite(floor)
    floor[~solid] = 0.0
    y = slope(xz, floor, sources)
    # 楼脚、支座、树根、水面和另有地形的地方，按实际三角面留空。
    keep = solid[faces].all(axis=1) & ((y - floor)[faces].max(axis=1) > 0.005)
    faces = faces[keep]
    for index, distance in obstacles(api, key, scene, plan, drawn, protected, trains, tube):
        if index is None or not len(faces):
            continue
        blocks = sh.polygons(xz[faces])
        i = index.query(blocks, predicate="dwithin", distance=distance)[0]
        mask = np.ones(len(faces), dtype=bool)
        mask[i] = False
        faces = faces[mask]
    if not len(faces):
        return {}
    vertices = np.column_stack((xz[:, 0], np.rint(y * 1000) * 0.001, xz[:, 1]))
    lower_to_clear(vertices, faces, pavement)
    lower_to_clear(vertices, faces, pad_index(plan))
    # 空地和植被孔洞的每一条坡脚也要埋入地面。远端低洼处不能只检查两端。
    edges = boundary(faces)
    depth, gap, _ = ground_trace(filename, vertices[edges])
    if gap.max() > 0.006 or not np.isfinite(depth).all():
        raise ValueError(f"{key} 场地坡脚下方地形不完整")
    lower = np.zeros(len(vertices))
    np.maximum.at(lower, edges, (0.123 - depth)[:, None])
    vertices[:, 1] -= np.ceil(lower * 1000) * 0.001
    rise = vertices[:, 1] - floor
    grass = 0.31 * smooth(rise / 0.85)
    attributes = np.column_stack((xz[:, 0], grass, np.zeros_like(grass)))
    patches.append(vertices, [faces, [], []], attributes, [], [], None, site_fill=True)
    return dict(
        ways=sorted(ways),
        faces=len(faces),
        area=round(len(faces) * STEP**2 / 2, 3),
        maxFill=round(float(rise[faces].max()), 3),
        edges=len(edges),
    )
