"""把停车区和球场裁到实际地形网格，留出车道、轨道、绿岛和楼脚。"""

from collections import defaultdict

import numpy as np
import shapely as sh
from shapely.affinity import translate
from shapely.ops import nearest_points
from scipy.optimize import linprog

from end_sites import XUEYUAN_PARKING
from obstacles import plants
from parking_bays import parking_layout
from surfaces import heights_at, oriented
from walk_levels import join_walk


def terrain_faces(filename, keys, bounds):
    """行车采用开挖后的公路地形，站图采用地基沉降后的地表。"""
    low, high = np.array(bounds).reshape(2, 2)
    result = []
    with filename.open("rb") as stream:
        for _ in keys:
            n, m = map(int, np.fromfile(stream, "<u4", 2))
            xyz = np.fromfile(stream, "<f4", n * 3).reshape(-1, 3)
            idx = np.fromfile(stream, "<u4", m * 3).reshape(-1, 3)
            faces = xyz[idx]
            points = faces[:, :, [0, 2]]
            relevant = ((points.max(axis=1) >= low) & (points.min(axis=1) <= high)).all(axis=1)
            if np.any(relevant):
                result.append(faces[relevant])
        if stream.read(1):
            raise ValueError("地形面与地块总数不符")
    faces = np.vstack(result).astype(float)
    return faces[oriented(faces) > 1e-8]


class Surface:
    def __init__(self, faces):
        self.faces = faces
        self.index = sh.STRtree(sh.polygons(faces[:, :, [0, 2]]))

    def level(self, points):
        heights = np.full(len(points), np.nan)
        i, j = self.index.query(sh.points(points), predicate="intersects")
        if len(i):
            heights[i] = heights_at(self.faces[j], points[i])
        return heights

    def patch(self, outline, kind, landing=None, *, terrace=False):
        """先把边界和地表格网合成一张共边图，再裁面。X/Z 的 1/256 米格可精确上传为单精度。"""
        step = 1.0 / 256.0
        region = sh.set_precision(outline, step)
        if region.is_empty:
            return
        ref = self.index.query(region, predicate="intersects")
        if not len(ref):
            return
        # 每块地面独立裁切会在同一边留下几乎相同的两个交点，尤其是距原点二十公里的停车区。
        # 将全部交点一次吸附到与主路相同的格网上，保留真实地形三角形的边。
        lines = sh.boundary(self.index.geometries[ref]).tolist()
        lines.append(region.boundary)
        sections = sh.get_parts(sh.union_all(lines, grid_size=step))
        cells = sh.get_parts(sh.polygonize(sections))
        use = cells[sh.covers(region, sh.point_on_surface(cells))]
        pieces = sh.get_parts(sh.constrained_delaunay_triangles(use))
        # 交线吸附后，外边界也包含新的共边点。按这些实际小格验面积，
        # 再单独核对未吸附的轮廓，不能让一块缺面被另一块多出的面积抵消。
        if not len(pieces) or abs(sh.area(pieces).sum() - sh.area(use).sum()) > 1.0e-6:
            return
        covered = sh.union_all(use)
        original = sh.set_precision(region, 0)
        if not covered.covers(original.buffer(-step)) or not original.buffer(step).covers(covered):
            return
        xy = sh.get_coordinates(pieces).reshape(-1, 4, 2)[:, :3].reshape(-1, 2)
        xz, indices = np.unique(np.rint(xy / step).astype(np.int32), axis=0, return_inverse=True)
        indices = indices.reshape(-1, 3)
        # 位置先量化，再在真实渲染面上取高，不对两块地形之间的缝做外插。
        local = xz * step
        floor = self.level(local)
        if not np.all(np.isfinite(floor)):
            return
        points = np.column_stack([xz[:, 0], np.rint(floor * 1000), xz[:, 1]]).astype(np.int32)
        world = points * [step, 0.001, step]
        centroid = world[indices].mean(axis=1)
        support = self.level(centroid[:, [0, 2]])
        if not np.all(np.isfinite(support)) or np.max(abs(centroid[:, 1] - support)) > 0.007:
            return
        normals = np.cross(
            world[indices[:, 1]] - world[indices[:, 0]], world[indices[:, 2]] - world[indices[:, 0]]
        )
        if np.any(np.abs(normals[:, 1]) < 1.0e-8):
            return
        reverse = normals[:, 1] < 0
        indices[reverse] = indices[reverse, ::-1]
        patch = dict(faces=indices.ravel().tolist())
        if kind == "parking" and not terrace:
            planes = self.faces[ref]
            normals = np.cross(planes[:, 1] - planes[:, 0], planes[:, 2] - planes[:, 0])
            grade = (np.linalg.norm(normals[:, [0, 2]], axis=1) / np.abs(normals[:, 1])).max()
            if grade > 0.18:
                return
        else:
            result = fit_surface(world, landing)
            if result is None:
                return
            plane, grade = result
            patch["plane"] = plane.tolist()
            level = np.rint(height_on(plane, local) * 1000).astype(np.int32)
            # 只沿最外侧画矮挡墙，三角网的内边不画，避免一排横梁穿过场地。
            edges = indices[:, [0, 1, 1, 2, 2, 0]].reshape(-1, 2)
            unique, times = np.unique(np.sort(edges, axis=1), return_counts=True, axis=0)
            boundary = unique[times == 1]
            centers = sh.points(local[boundary].mean(axis=1))
            if np.any(times > 2) or np.any(sh.distance(centers, region.boundary) > 0.003):
                return
            patch["rim"] = np.column_stack((boundary, points[boundary, 1])).ravel().tolist()
            patch["fill"] = int(np.max(level - points[:, 1]))
            points[:, 1] = level
        patch.update(vertices=points.ravel().tolist(), grade=round(float(grade), 5))
        return patch


def height_on(plane, points):
    return plane[2] + (points - plane[:2]) @ plane[3:5]


def fit_surface(vertices, landing):
    """小场地按排水坡找平。步行坡道同时约束路缘和场地两端，留出台阶高度余量。"""
    xy = vertices[:, [0, 2]]
    floor = vertices[:, 1]
    if landing is not None:
        start, end, road, entrance = landing
        length = np.linalg.norm(end - start)
        axis = (end - start) / length
        along = (xy - start) @ axis / length
        basis = np.column_stack((1 - along, along))
        slope = np.array([[1.0, -1.0], [-1.0, 1.0]])
        available = np.vstack((-basis, basis, slope))
        bounds = np.r_[-floor, floor + 1.12, [length * 0.147] * 2]
        solution = linprog(
            [1.0, 1.0],
            A_ub=available,
            b_ub=bounds,
            bounds=[(road - 0.052, road + 0.085), (entrance - 0.078, entrance + 0.094)],
        )
        if not solution.success:
            return
        a, b = solution.x
        incline = (b - a) / length
        return np.r_[start, a, axis * incline], abs(incline)
    center = xy.mean(axis=0)
    basis = np.column_stack((np.ones(len(xy)), xy - center))
    # 约束任意坡向的排水坡度，最小化平均和最大填方，不在现有地面下藏一部分球场。
    angle = np.linspace(0, 2 * np.pi, 24, endpoint=False)
    slopes = np.column_stack(
        (np.zeros(len(angle)), np.cos(angle), np.sin(angle), np.zeros(len(angle)))
    )
    limits = np.vstack(
        [
            np.column_stack((-basis, np.zeros(len(xy)))),
            np.column_stack((basis, -np.ones(len(xy)))),
            slopes,
        ]
    )
    target = np.r_[-floor, floor, np.full(len(angle), 0.023)]
    solution = linprog(
        [1.0, 0.0, 0.0, 4.0], A_ub=limits, b_ub=target, bounds=[(None, None)] * 3 + [(0.0, 2.55)]
    )
    if not solution.success:
        return
    return np.r_[center, solution.x[:3]], np.linalg.norm(solution.x[1:3])


def axes(shape):
    ring = sh.get_coordinates(shape.minimum_rotated_rectangle)
    vectors = np.diff(ring, axis=0)
    lengths = np.linalg.norm(vectors, axis=1)
    axis = vectors[lengths.argmax()] / lengths.max()
    center = ring[:4].mean(axis=0)
    return center, axis, float(lengths.max()), float(lengths.min())


def clear_avenue(shape, sections):
    """电车专用大道的宽度包含两侧人行道。为运动场整体退让，保留完整边线和球门。"""
    if sections is None or not len(sections):
        return shape, 0.0
    bounds = np.asarray(shape.bounds).reshape(2, 2)
    centers = sections[:, [0, 2]]
    limit = sections[:, 3] + 0.42
    distance = np.maximum(bounds[0] - centers, centers - bounds[1])
    nearby = np.max(distance, axis=1) < limit + 8.0
    if not np.any(nearby):
        return shape, 0.0
    points = sh.points(centers[nearby])
    limit = limit[nearby]
    margin = sh.distance(points, shape) - limit
    if margin.min() >= 0:
        return shape, 0.0
    center, axis, _, width = axes(shape)
    normal = np.array([-axis[1], axis[0]])
    if (centers[nearby][margin.argmin()] - center) @ normal > 0:
        normal *= -1
    # 只有小幅横移能让出道路时才采用。更大的偏差留待复核，不能把运动场搬到另一个地块。
    for offset in np.arange(0.1, min(8.0, width * 0.3) + 0.001, 0.1):
        moved = translate(shape, *(normal * offset))
        if np.all(sh.distance(points, moved) >= limit):
            return moved, round(float(offset), 2)
    return None, 0.0


def nearest_obstacles(index, shape, margin):
    ids = index.query(shape, predicate="dwithin", distance=margin)
    return (
        sh.union_all(index.geometries[ids], grid_size=0.001)
        if len(ids)
        else sh.GeometryCollection()
    )


def site_outline(kind, original, roads, fixed, tree, reserved):
    if kind == "parking":
        clear = original.buffer(-0.15)
        # 只在原范围内画出车场，按车道和楼房逐一挖空。树池仍留在原处。
        for obstacle, gap in ((roads, 0.26), (fixed, 0.32), (tree, 0.58), (reserved, 0.18)):
            if not obstacle.is_empty:
                clear = sh.difference(clear, obstacle.buffer(gap, quad_segs=3), grid_size=0.001)
        pieces = []
        for shape in sh.get_parts(clear):
            if shape.area < 24 or shape.buffer(-1.36).is_empty:
                continue
            pieces.append(shape)
        if not pieces:
            return
        use = sh.union_all(pieces)
        if use.area < 0.29 * original.area:
            return
        return use
    # 球场的边线和球门必须成套出现，不裁出半个球场。
    if original.area < 180 or original.area < 0.90 * original.minimum_rotated_rectangle.area:
        return
    if not fixed.is_empty and original.distance(fixed) < 0.38:
        return
    if not roads.is_empty and original.distance(roads) < 0.35:
        return
    if not reserved.is_empty and original.distance(reserved) < 0.24:
        return
    return original


def access_walk(
    point, footprint, roads, ground, street, fixed, trees, occupied, plane, *, gate=None
):
    """从真实路端接到场地边缘，不能跨越建筑、第二条街或另一处活动场地。"""
    if point.distance(footprint) < 2.8:
        return
    edge = nearest_points(point if gate is None else gate, footprint)[1]
    direct = sh.LineString([point, edge])
    if not 3.0 < direct.length <= 25.5:
        return
    start, end = sh.get_coordinates(direct)
    forward = (end - start) / direct.length
    side = forward[[1, 0]] * [-1.0, 1.0]
    for shift in (0.0, 1.6, -1.6, 3.4, -3.4, 5.2, -5.2, 7.6, -7.6):
        arrival = nearest_points(sh.Point(end + shift * side), footprint)[1]
        end_xy = sh.get_coordinates(arrival)[0]
        distance = np.linalg.norm(end_xy - start)
        if not 2.8 < distance <= 26.0:
            continue
        direction = (end_xy - start) / distance
        axis = sh.LineString([start, end_xy + direction * 0.8])
        cut = sh.difference(axis, sh.union_all([footprint, roads]))
        if cut.geom_type != "LineString" or cut.length < 1.1:
            continue
        p, q = sh.get_coordinates(cut)[[0, -1]]
        if np.linalg.norm(p - start) > 7.8 or np.linalg.norm(q - end_xy) > 0.05:
            continue
        road_y = street.level(np.array([p - direction * 0.054]))[0]
        field_y = height_on(plane, q) if plane is not None else ground.level(np.array([q]))[0]
        if not np.isfinite(road_y + field_y):
            continue
        outline = axis.buffer(0.93, cap_style="flat")
        outline = sh.difference(
            outline, sh.union_all([roads, footprint]).buffer(0.022), grid_size=0.001
        )
        if outline.geom_type != "Polygon" or outline.area < cut.length * 1.56:
            continue
        # 斜着擦过场地边线时，留出的伸缩缝在行进方向上会过长。
        # 移动步道的落点，保证两端中心线都完整跨接到铺装上。
        if not outline.covers(sh.LineString([p + direction * 0.052, q - direction * 0.052])):
            continue
        if not footprint.covers(sh.Point(q + direction * 0.052)):
            continue
        if not all(
            other.is_empty or other.distance(outline) > 0.26 for other in (fixed, trees, occupied)
        ):
            continue
        patch = ground.patch(outline, "walk", (p, q, road_y - 0.032, field_y))
        if patch:
            patch["ends"] = np.r_[p, q].round(3).tolist()
            return patch, outline


class Roadside:
    def __init__(self, api, key, tiles, context, filename, matches, paths=()):
        self.tiles = tiles
        self.avenue = context.get("avenue")
        self.map = [
            sh.Polygon(np.asarray(t["c"]).reshape(4, 2)[[0, 1, 3, 2]]) for t in tiles.values()
        ]
        self.keys = list(tiles)
        areas = [sh.box(*shape.bounds) for _, _, shape, _ in matches]
        areas.extend(axis for _, _, axis, _, _ in paths)
        area = sh.union_all(areas).buffer(30)
        self.ground = Surface(terrain_faces(filename, tiles, area.bounds))
        self.road = Surface(context["roads"])
        self.protected = sh.STRtree(context["fixed"])
        self.vegetation = []
        self.tree_refs = []
        low, high = np.array(area.bounds).reshape(2, 2)
        for label, kind, idx, data in plants(api, str(key), tiles):
            points = data[:, [0, 2]]
            near = ((points >= low) & (points <= high)).all(axis=1)
            self.vegetation.extend(sh.points(points[near]))
            self.tree_refs.extend((label, kind, int(i)) for i in idx[near])
        self.trees = sh.STRtree(self.vegetation)
        self.used = []
        self.connected = set()
        self.report = []
        self.omit = defaultdict(lambda: defaultdict(set))

    def place(self, number, kind, shape, ends):
        setback = 0.0
        if kind != "parking":
            shape, setback = clear_avenue(shape, self.avenue)
            if shape is None:
                return "电车大道"
        center, unit, length, width = axes(shape)
        block = next((i for i, tile in enumerate(self.map) if tile.covers(sh.Point(center))), None)
        if block is None or not self.map[block].buffer(42).covers(shape):
            return "边界"
        local = shape.envelope.buffer(27.5)
        streets = nearest_obstacles(self.road.index, local, 0.2)
        fixed = nearest_obstacles(self.protected, local, 0.6)
        woody = nearest_obstacles(self.trees, local, 0.85)
        used = sh.union_all(self.used)
        footprint = site_outline(kind, shape, streets, fixed, woody, used)
        if footprint is None:
            return "避让"
        trees = self.trees.query(footprint, predicate="dwithin", distance=0.22)
        if len(trees) > max(6, shape.area / 148) or (kind == "parking" and len(trees)):
            return "林地"
        terrace = number == XUEYUAN_PARKING
        patch = self.ground.patch(footprint, kind, terrace=terrace)
        if not patch:
            return "地形"
        nearby = [entry for entry in ends if sh.Point(entry[2]).distance(footprint) < 26]
        if not nearby:
            return "路端"
        way = nearby[0][1]
        walks = []
        positions = np.asarray(patch["vertices"]).reshape(-1, 3) * [1 / 256, 0.001, 1 / 256]
        positions[:, 1] += 0.032
        field = Surface(positions[np.asarray(patch["faces"]).reshape(-1, 3)])
        gate = None
        if terrace:
            # 步道接车场通道，避开泊位和圆角。两张地图分别使用自己的坡脚和路缘标高。
            along = unit if unit[0] > 0 else -unit
            entry = center - along * length * 0.5 + np.array([-along[1], along[0]]) * 2.45
            gate = sh.Point(entry)
        for gap, owner, point in nearby:
            ref = tuple(point)
            if ref in self.connected or len(walks) >= 2:
                continue
            if (not setback and gap < 2.8) or sh.Point(point).distance(footprint) < 2.8:
                self.connected.add(ref)
                continue
            access = access_walk(
                sh.Point(point),
                footprint,
                streets,
                self.ground,
                self.road,
                fixed,
                woody,
                sh.union_all(self.used),
                patch.get("plane"),
                gate=gate,
            )
            if access:
                piece, outline = access
                join_walk(piece, self.ground, self.road, field)
                walks.append(dict(way=owner, **piece))
                self.used.append(outline)
                self.connected.add(ref)
        # 停车场应由至少一个路端直接进入，或者确有一段步行连接。
        if (
            kind == "parking"
            and not walks
            and all(sh.Point(r[2]).distance(footprint) > 5.8 for r in nearby)
        ):
            return "不相连"
        frame = np.array([*center, *unit, length, width]).round(7).tolist()
        mark = dict(way=number, street=way, kind=kind, frame=frame, **patch)
        if terrace:
            mark["terrace"] = True
        if walks:
            mark["walks"] = walks
        if kind == "parking":
            mark.update(parking_layout(mark))
        if kind == "soccer":
            anchors = self.goals(footprint, center, unit, length, width, patch["plane"])
            if anchors:
                mark["goals"] = anchors
        for i in trees:
            label, category, idx = self.tree_refs[i]
            self.omit[label][category].add(idx)
        target = self.tiles[self.keys[block]].setdefault("streetSites", {})
        target.setdefault("grounds", []).append(mark)
        self.used.append(footprint)
        self.report.append(
            dict(
                way=number,
                street=way,
                kind=kind,
                squareMeters=round(footprint.area, 1),
                grade=patch["grade"],
                fill=patch.get("fill", 0),
                goals=len(mark.get("goals", [])) // 6,
                outlines=len(patch["faces"]) // 3,
                access=[
                    dict(way=a["way"], grade=a["grade"], ends=a["ends"], faces=len(a["faces"]) // 3)
                    for a in walks
                ],
                treeSetbacks=len(trees),
                **({"tramSetbackMeters": setback} if setback else {}),
            )
        )

    def goals(self, footprint, center, axis, length, width, plane):
        side = axis[[1, 0]] * [-1.0, 1.0]
        points = np.array(
            [
                center + axis * sign * length * 0.45 + side * offset * min(3.55, width * 0.11)
                for sign in (-1, 1)
                for offset in (-1, 1)
            ]
        )
        floor = height_on(plane, points)
        if not np.all(np.isfinite(floor)) or np.max(abs(floor[::2] - floor[1::2])) > 0.58:
            return
        if not sh.contains_xy(footprint.buffer(-0.85), points[:, 0], points[:, 1]).all():
            return
        return np.column_stack((points[:, 0], floor, points[:, 1])).round(4).ravel().tolist()

    def finish(self):
        for label, entries in self.omit.items():
            trees = self.tiles[label].setdefault("streetSites", {}).setdefault("trees", {})
            for kind, idx in entries.items():
                trees[kind] = sorted(set(trees.get(kind, [])).union(idx))
