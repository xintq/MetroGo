"""为已核实的支路尽端和车站入口寻找安全的人行接道，不增加机动车道或改变原路口。"""

from collections import Counter
import math

import numpy as np
import shapely as sh

from obstacles import plants
from station_clearance import independent
from station_furniture import level_tiles
from station_verify import triangles
from streets import norm
from survey import elevations


def obstructions(api, number, site, mesh):
    """实体柱脚、护栏、车站和低矮构件在地面的投影。高于行人通行空间的部分不占地。"""
    tiles = site["tiles"]
    objects = []
    members = [*mesh["railwork"], *mesh["members"], *mesh["streetside"]]
    if members:
        forms = np.asarray(members)[:, 1:].reshape(-1, 4, 4)
        center = forms[:, 3, :3]
        half = np.abs(forms[:, :3, :3]).sum(axis=1) * 0.5
        level = elevations(tiles, center[:, [0, 2]])
        # 允许连接站房的入口，但不穿过任何落地柱或路边设施。
        low = (center[:, 1] - half[:, 1] < level + 3.08) & (center[:, 1] + half[:, 1] > level)
        corners = np.array(
            [[x, y, z] for x in (-0.5, 0.5) for y in (-0.5, 0.5) for z in (-0.5, 0.5)]
        )
        outline = corners @ forms[low, :3, :3] + center[low, None]
        objects.extend(sh.convex_hull(sh.multipoints(outline[:, :, [0, 2]])))
    for _, _, _, data in plants(api, str(number), tiles):
        close = norm(data[:, [0, 2]]) < 745.0
        points = data[close][:, [0, 2]]
        radius = np.clip(data[close, 3] * 0.042, 0.24, 0.67)
        objects.extend(sh.box(*(points - radius[:, None]).T, *(points + radius[:, None]).T))
    for arm in mesh["tracks"]:
        for name in ("rows", "other"):
            route = np.asarray(arm[name])
            if len(route) < 2:
                continue
            xy = route[:, [0, 2]]
            grade = elevations(tiles, xy)
            active = route[:, 1] + arm["lift"] - grade < 6.4
            rows = np.flatnonzero(active[1:] | active[:-1])
            for i in rows:
                objects.append(sh.LineString(xy[i : i + 2]).buffer(3.35, quad_segs=3))
    for entry in site.get("streetEntries", []):
        if entry:
            objects.append(sh.Point(entry["x"], entry["z"]).buffer(entry["length"] * 0.56))
    return sh.STRtree(objects)


def pavement_groups(site, mesh):
    # 路口已经做过共面合并，一律以最后绘制的三角形收边，不按中心线猜测半幅宽度。
    surface = mesh["groups"][0]
    pavement = triangles(surface)
    regular = np.asarray(surface["classes"])
    others = [triangles(t) for t in mesh["groups"][1:]]
    others.extend(independent(site, mesh))
    others.extend(triangles(t) for t in [*mesh["tramPlates"], *mesh["ramps"], *mesh["boundaries"]])
    for part in mesh["sides"]:
        # 挡墙与桥下边界同样会阻止地面接道。
        others.append(triangles(part))
    limits = sh.STRtree(sh.polygons(np.vstack(others)[:, :, [0, 2]])) if others else sh.STRtree([])
    return sh.STRtree(sh.polygons(pavement[:, :, [0, 2]])), regular, limits


def target_point(origin, shape):
    return sh.get_coordinates(sh.shortest_line(sh.Point(origin), shape))[1]


class Frontage:
    def __init__(self, api, no, site, mesh):
        self.tiles = site["tiles"]
        plans = next(
            (t["stationPaving"] for t in self.tiles.values() if t.get("stationPaving")), []
        )
        self.bed = level_tiles(site, plans[0]) if plans else self.tiles
        self.houses = sh.STRtree(
            [
                sh.make_valid(sh.Polygon(np.asarray(ring).reshape(-1, 2)))
                for _, _, _, _, _, ring in mesh["footprints"]
            ]
        )
        self.blocks = obstructions(api, no, site, mesh)
        self.paving, self.ranks, self.upper = pavement_groups(site, mesh)
        plants = np.asarray(mesh.get("canopies", []), float).reshape(-1, 3)
        self.canopies = sh.STRtree(sh.points(plants[:, :2]))
        self.radius = plants[:, 2]
        self.reach = self.radius.max(initial=0.0) + 0.06
        self.occupied = []
        self.links = []
        self.signs = []

    def clear(self, area):
        for tree in (self.upper, self.blocks):
            if len(tree.query(area, predicate="dwithin", distance=0.1)):
                return False
        return not self.branches(area) and not any(
            area.distance(other) < 0.27 for other in self.occupied
        )

    def branches(self, area):
        if not len(self.radius):
            return False
        idx = self.canopies.query(area, predicate="dwithin", distance=self.reach)
        return bool(
            np.any(sh.distance(area, self.canopies.geometries[idx]) < self.radius[idx] + 0.06)
        )

    def smooth(self, points):
        floor = elevations(self.bed, points.reshape(-1, 2)).reshape(points.shape[:-1])
        ground = elevations(self.tiles, points.reshape(-1, 2)).reshape(floor.shape)
        if not np.all(np.isfinite(floor)) or np.max(abs(floor - ground)) > 0.045:
            return False
        for direction in (0, 1):
            delta = abs(np.diff(floor, axis=direction))
            run = np.linalg.norm(np.diff(points, axis=direction), axis=-1)
            if np.any(delta > run * 0.158):
                return False
        return True

    def walk(self, start, end, width, target, turns=()):
        if self.pave(start, end, width, target, turns):
            return True
        if turns or not self.branches(sh.buffer(sh.LineString([start, end]), width * 0.5)):
            return False
        # 直路与树冠相交时，沿原有两个接地点之间的空地轻微绕行。
        # 不移动树木，也不以缩小树冠或改变净空要求来换取通过。
        direction = end - start
        length = np.linalg.norm(direction)
        if length < 4.0:
            return False
        side = direction[[1, 0]] * [-1.0, 1.0] / length
        for size in (width, 1.84 if target == "station" else 1.32):
            if size < width and self.pave(start, end, size, target, ()):
                return True
            for gap in (0.58, 1.18, 1.87, 2.64, 3.6, 4.8, 6.05, 7.8):
                if gap > length * 0.47:
                    break
                for sign in (-1, 1):
                    for near, far in ((0.34, 0.68), (0.43, 0.81), (0.21, 0.58)):
                        offset = start + side * gap * sign
                        bends = [offset + direction * near, offset + direction * far]
                        if self.pave(start, end, size, target, bends):
                            return True
        if target == "building":
            return self.along_front(start, end)
        return False

    def along_front(self, start, end):
        """最近的楼角被树冠挡住时，沿原外墙搜索可接入的地点。"""
        point = sh.Point(end)
        plot = self.houses.geometries[self.houses.nearest(point)]
        if plot.geom_type != "Polygon" or plot.distance(point) > 0.4:
            return False
        boundary = plot.exterior
        foot = boundary.project(point)
        for offset in (1.2, 2.4, 4.0, 5.6, 7.2, 9.0):
            for sign in (-1, 1):
                position = (foot + sign * offset) % boundary.length
                p = np.array(boundary.interpolate(position).coords[0])
                if np.linalg.norm(p - start) > 27.0:
                    continue
                q = np.array(boundary.interpolate((position + 0.16) % boundary.length).coords[0])
                side = (q - p)[[1, 0]] * [-1.0, 1.0]
                if np.linalg.norm(side) < 0.15:
                    continue
                side /= np.linalg.norm(side)
                if (start - p) @ side < 0:
                    side = -side
                door = p + side * 0.29
                for bends in ((), (p + side * 2.32,)):
                    if self.pave(start, door, 1.56, "building", bends):
                        return True
        return False

    def pave(self, start, end, width, target, turns):
        axis = sh.LineString([start, *turns, end])
        if axis.length < 2.0 or not axis.is_simple:
            return False
        area = sh.buffer(axis, width * 0.5, cap_style="flat", quad_segs=4)
        # 扣掉所有已存在的路面。只有一段完整连通的余地时才铺设人行道。
        ids = self.paving.query(area)
        if not len(ids) or np.any(self.ranks[ids] >= 9):
            return False
        covered = sh.union_all(self.paving.geometries[ids], grid_size=1.0e-7)
        open_space = sh.difference(area, covered, grid_size=1.0e-7)
        pieces = [p for p in sh.get_parts(open_space) if p.area > 0.05]
        if len(pieces) != 1:
            return False
        patch = pieces[0]
        between = sh.intersection(axis, patch)
        if between.geom_type != "LineString" or between.length < 1.42:
            return False
        axis_points = sh.get_coordinates(between)
        a, b = axis_points[[0, -1]]
        # 另一头接楼门或人行道。被车道、花坛截短的残片不作为连接。
        if np.linalg.norm(end - b) > (0.03 if target == "building" else 0.35):
            return False
        if np.linalg.norm(start - a) > 8.0 or patch.area < width * between.length * 0.75:
            return False
        if not self.clear(patch) or len(self.houses.query(patch, predicate="intersects")):
            return False
        for u, v in zip(axis_points, axis_points[1:]):
            length = np.linalg.norm(v - u)
            if length < 0.075:
                return False
            side = (v - u)[[1, 0]] * [-1.0, 1.0] / length
            centers = np.linspace(u, v, 2 + math.ceil(length / 0.45))
            points = centers[:, None] + side * np.linspace(-width / 2, width / 2, 5)[None, :, None]
            if not self.smooth(points):
                return False
        pieces = sh.get_parts(sh.constrained_delaunay_triangles(patch))
        vertices = [sh.get_coordinates(g)[:3] for g in pieces if g.area > 1.0e-7]
        if not vertices:
            return False
        self.links.append(
            dict(
                target=target,
                center=axis_points.ravel().tolist(),
                faces=np.vstack(vertices).ravel().tolist(),
            )
        )
        self.occupied.append(patch)
        return True

    def nearby(self, point, heading):
        base = sh.Point(point)
        options = []
        for i in self.houses.query(base, predicate="dwithin", distance=25.0):
            q = target_point(point, self.houses.geometries[i])
            distance = np.linalg.norm(q - point)
            if distance < 4.25:
                return True
            forward = (q - point) @ heading / distance
            if forward < -0.22:
                continue
            q -= (q - point) * (0.29 / distance)
            options.append((distance + (1.0 - forward) * 4.1, q, "building"))
        ids = self.paving.query(base, predicate="dwithin", distance=23.0)
        walks = ids[self.ranks[ids] < 0]
        if len(walks):
            prior = sh.union_all(self.paving.geometries[walks], grid_size=1.0e-7)
            for region in sh.get_parts(prior):
                q = target_point(point, region)
                distance = np.linalg.norm(q - point)
                if distance < 3.15:
                    return True
                forward = (q - point) @ heading / distance
                if forward >= 0.25:
                    options.append((distance - 2.3 + (1 - forward) * 3.2, q, "footway"))
        for _, end, target in sorted(options, key=lambda x: x[0])[:5]:
            if self.walk(point, end, 1.74, target):
                return True
        return False

    def sign(self, point, direction, width):
        shoulder = direction[[1, 0]] * [-1.0, 1.0]
        # 靠来路右侧优先。两侧都受限时保留圆形路缘，禁止把立柱移到路中。
        for lateral in [1, -1]:
            for setback in (1.55, 0.4, 2.66, 4.22):
                q = point + shoulder * lateral * (width * 0.5 + 0.94) - direction * setback
                plot = sh.Point(q).buffer(0.61, quad_segs=4)
                if not self.clear(plot) or len(self.houses.query(plot, predicate="intersects")):
                    continue
                if len(self.paving.query(plot, predicate="intersects")):
                    continue
                if any(np.linalg.norm(q - previous) < 9.0 for previous in self.signs):
                    continue
                points = np.vstack([q, sh.get_coordinates(plot), point])
                heights = elevations(self.tiles, points)
                if not np.all(np.isfinite(heights)) or np.ptp(heights[:-1]) > 0.41:
                    continue
                if abs(heights[0] - elevations(self.bed, point[None])[0]) > 1.0:
                    continue
                self.signs.append(q)
                self.occupied.append(plot)
                return [
                    round(float(q[0]), 3),
                    round(float(heights[0]), 3),
                    round(float(q[1]), 3),
                    round(math.atan2(-direction[0], -direction[1]), 6),
                ]

    def forecourt(self, site, mesh):
        """普通高架站的两侧入口，在雨棚下进入。跨街站房则直接接落地的楼梯间。"""
        rail = site["rail"]
        track = mesh["tracks"][0]
        hall = track["hall"]
        if not hall["deck"] or hall["tram"] or hall["transfer"] or site.get("exits"):
            return
        heading = hall["heading"]
        matrix = np.array(
            [[math.cos(heading), -math.sin(heading)], [math.sin(heading), math.cos(heading)]]
        )
        zero = np.array([hall["x"], hall["z"]]) - matrix[0] * hall["gap"] * 0.5
        if rail.get("streetHall"):
            cores = np.asarray(rail["streetHall"]["cores"]).reshape(-1, 5) * 0.001
        else:
            cores = [[0.0, 0.0, 0.0, hall["width"] - 2.2, hall["len"] * 0.7]]
        for x, z, _, width, _ in cores:
            center = zero + np.array([x, z]) @ matrix
            for sign in (-1, 1):
                normal = matrix[0] * sign
                # 普通站的玻璃门较首层主体外伸 0.63 米，楼梯间的金属框外伸约 0.23 米。
                apron = 0.47 if rail.get("streetHall") else 0.96
                door = center + normal * (width * 0.5 + apron)
                ids = self.paving.query(sh.Point(door), predicate="dwithin", distance=43.0)
                options = []
                for i in ids:
                    rank = self.ranks[i]
                    if rank in (6, 9, 10) or rank > 10:
                        continue
                    q = target_point(door, self.paving.geometries[i])
                    d = np.linalg.norm(q - door)
                    if d < 1.4 or (q - door) @ normal < 0.7 * d:
                        continue
                    options.append((d - (3.0 if rank < 0 else 0.0), q))
                for _, q in sorted(options, key=lambda v: v[0])[:10]:
                    if self.walk(
                        q + (q - door) * 0.22 / np.linalg.norm(q - door), door, 2.88, "station"
                    ):
                        break
                else:
                    if not rail.get("streetHall") and not options:
                        self.around_hall(door, normal, matrix[1], hall)

    def around_hall(self, door, normal, longitudinal, hall):
        # 站房背面没有平行街道时，沿侧墙绕到站房端头，接至正面的路缘。
        # 不能在轨道下另开一条穿过站厅的直路。
        depth = hall["len"] * 0.35
        options = []
        for heading in (longitudinal, -longitudinal):
            for gap in (3.4, 5.3, 7.4):
                corner = door + heading * (depth + gap)
                stops = self.paving.query(sh.Point(corner), predicate="dwithin", distance=44.0)
                for i in stops:
                    if self.ranks[i] >= 6:
                        continue
                    q = target_point(corner, self.paving.geometries[i])
                    dist = np.linalg.norm(q - corner)
                    if dist < 2.0 or (corner - q) @ normal < 0.94 * dist:
                        continue
                    if (q - door) @ heading < depth + 1.65:
                        continue
                    turns = [
                        corner,
                        corner + normal * 3.6 - heading * 2.3,
                        door + normal * 3.6 + heading * 1.8,
                        door + normal * 2.0,
                    ]
                    options.append((gap + dist, q, turns))
        for _, q, turns in sorted(options, key=lambda v: v[0])[:36]:
            start = q + (q - turns[0]) * 0.25 / np.linalg.norm(q - turns[0])
            if self.walk(start, door, 2.15, "station", turns):
                break


def add_access(api, no, site, mesh):
    street = Frontage(api, no, site, mesh)
    street.forecourt(site, mesh)
    counts = Counter()
    for tile in site["tiles"].values():
        for end in tile.get("stationEnds", []):
            edge = tile["r"][end["row"]]
            axis = np.asarray(edge)[[1, 3, 4, 6]].reshape(2, 2)
            loc = axis[end["end"]]
            direction = loc - axis[1 - end["end"]]
            direction /= np.linalg.norm(direction)
            parking = end["kind"] == "parking_aisle"
            if not parking and not end.get("works") and street.nearby(loc, direction):
                continue
            sign = street.sign(loc, direction, edge[0])
            if sign:
                end["sign"] = sign
                label = "construction" if end.get("works") else "noThrough"
                counts["parking" if parking else label] += 1
    if street.links:
        next(iter(site["tiles"].values()))["walkAccess"] = street.links
        counts.update(w["target"] for w in street.links)
    return dict(counts)
