"""用站区道路实际的三角网选取洞门位置。桥下和同层道路分别量净空。"""

import shapely as sh
import numpy as np

from station_furniture import Surface
from station_grid import Grid
from surfaces import heights_at, oriented


def band(a, b, low, high, before=0.0, after=0.0):
    axis = b - a
    axis /= np.linalg.norm(axis)
    normal = np.array([-axis[1], axis[0]])
    first = a - axis * before
    last = b + axis * after
    return sh.Polygon(
        [first + normal * low, first + normal * high, last + normal * high, last + normal * low]
    )


def deck_faces(deck):
    p = np.array(deck["points"]).reshape(-1, 2, 3)
    corners = np.stack((p[:-1], p[1:]), axis=1).reshape(-1, 4, 3)
    return corners[:, [0, 1, 2, 2, 1, 3]].reshape(-1, 3, 3)


def independent(site, mesh):
    panels = next(
        (t["stationPaving"] for t in site["tiles"].values() if t.get("stationPaving")), []
    )
    skip = set()
    for key, tile in site["tiles"].items():
        for road in tile.get("stationDecks", []):
            if any(road["rows"][0] in p.get("rows", {}).get(key, []) for p in panels[1:]):
                skip.add(road["overpass"]["way"])
    return [deck_faces(deck) for deck in mesh["decks"] if deck["way"] not in skip]


class EntranceSpace:
    def __init__(self, site, mesh, views):
        self.grids = [Grid(tiles) for tiles in views]
        self.land = Grid(site["tiles"])
        self.surface = [Surface(group) for group in mesh["groups"]]
        triangles = [s.faces for s in self.surface] + independent(site, mesh)
        self.faces = np.vstack(triangles).astype(np.float32).astype(float)
        self.faces = self.faces[oriented(self.faces) > 1.0e-8]
        self.tree = sh.STRtree(sh.polygons(self.faces[:, :, [0, 2]]))
        self.occupied = []
        roofs = []
        for tile in site["tiles"].values():
            for block in tile["b"]:
                outline = sh.Polygon(np.asarray(block[2:]).reshape(-1, 2))
                roofs.append(outline if outline.is_valid else sh.make_valid(outline))
        roofs.extend(sh.Point(x, z).buffer(4.9) for _, x, y, z in site.get("exits", []))
        self.buildings = sh.STRtree(roofs)
        self.tracks = []
        for arm in mesh["tracks"]:
            for name in ("rows", "other"):
                coords = np.asarray(arm[name])
                if len(coords) < 2:
                    continue
                points = coords[:, [0, 2]]
                strips = sh.linestrings(np.stack((points[:-1], points[1:]), axis=1))
                self.tracks.append((sh.STRtree(strips), coords[:, 1]))

    def boundary(self, layer, point, direction, half):
        """取出路面原有的全部共边分点，包含地形三角形和道路拐角的切点。"""
        normal = np.array([-direction[1], direction[0]])
        section = sh.LineString([point - normal * half, point + normal * half])
        surface = self.surface[layer]
        faces = surface.tree.query(section, predicate="dwithin", distance=0.00002)
        delta = surface.faces[faces].reshape(-1, 3)[:, [0, 2]] - point
        edge = delta[np.abs(delta @ direction) < 0.00001] @ normal
        use = np.unique(np.clip(np.r_[-half, edge, half], -half, half))
        use = use[np.r_[True, np.diff(use) > 0.000007]]
        use[-1] = half
        xy = point + normal * use[:, None]
        h = self.grids[layer].observe(xy)[0] + 0.12
        return np.column_stack(((use + half) / (2.0 * half), h))

    def hits(self, footprint, floor, below, above):
        ids = self.tree.query(footprint, predicate="intersects")
        if not len(ids):
            return False
        plots = sh.intersection(self.tree.geometries[ids], footprint)
        points, indices = sh.get_coordinates(plots, return_index=True)
        if not len(points):
            return False
        z = heights_at(self.faces[ids[indices]], points) - floor(points)
        lower = np.full(len(ids), np.inf)
        upper = np.full(len(ids), -np.inf)
        np.minimum.at(lower, indices, z)
        np.maximum.at(upper, indices, z)
        return bool(np.any((lower < above) & (upper > below)))

    def through(self, envelope, low, high, covered):
        if any(
            other.intersects(envelope) and low < end and start < high
            for other, start, end in self.occupied
        ):
            return False
        # 真实的楼下通道可在楼的投影内。普通公路洞门不能截断地铁出入口或占住宅楼基。
        if not covered and len(self.buildings.query(envelope, predicate="intersects")):
            return False
        for tree, y in self.tracks:
            indices = tree.query(envelope, predicate="dwithin", distance=3.78)
            if np.any(
                (np.minimum(y[indices], y[indices + 1]) < high + 1.9)
                & (np.maximum(y[indices], y[indices + 1]) > low - 6.2)
            ):
                return False
        return True

    def shelter(self, open_point, inner, half, height, compact, covered, inset):
        a, b = open_point[[0, 2]], inner[[0, 2]]
        length = np.linalg.norm(b - a)
        if length < 0.78:
            return
        axis = (b - a) / length
        grade = (inner[1] - open_point[1]) / length
        if abs(grade) > 0.19:
            return
        lip = max(0.25, 0.23 + grade * (height + 0.55))
        back = max(0.15, 0.16 - grade * (height + 0.55))
        edge = half + (0.164 if compact else 0.23 if covered else 0.36) + 0.088
        body = band(a, b, -edge, edge, lip, back)
        low = min(open_point[1], inner[1]) - 0.7
        high = max(open_point[1], inner[1]) + height + 0.63

        def deck(xy):
            return open_point[1] + ((xy - a) @ axis) * grade

        if not self.through(body, low, high, covered):
            return
        if not inset:
            if self.hits(body, deck, -5.24, height + 0.78):
                return
        else:
            # 先核查左右墙和灯带所占的净宽，再单独测量过梁与路面高差。
            for side in (-1, 1):
                wall = band(a, b, side * (half - 0.103), side * edge, lip, back)
                if self.hits(wall, deck, -5.24, height + 0.78):
                    return
            if self.hits(body, deck, -5.24, -0.91) or self.hits(
                body, deck, height - 4.39, height + 0.78
            ):
                return
            rear = band(a, b, -edge, edge, 0.0, back)
            # 洞内远景在最后一个横断面后方。后方横街也不能被挡住。
            rear = sh.intersection(
                rear, band(b + axis * 0.008, b + axis * (back + 0.11), -edge, edge)
            )
            if self.hits(rear, deck, -5.24, height + 0.78):
                return
        return body, low, high

    def ramp(self, points):
        for i, (p, q) in enumerate(zip(points, points[1:])):
            a, b = p[[0, 2]], q[[0, 2]]
            direction = b - a
            direction /= np.linalg.norm(direction)
            start = a
            if not i:
                # 接线端与街道共边。只向前退让两毫米，不能豁免整个首段。
                start = a + direction * 0.002
            corners = np.array([start - p[3:5], start + p[3:5], b + q[3:5], b - q[3:5]])
            road = sh.Polygon(corners)
            if not road.is_valid or not self.through(
                road, min(p[1], q[1]) - 1, max(p[1], q[1]) + 4.4, False
            ):
                return False
            if self.hits(road, lambda xy: np.full(len(xy), (p[1] + q[1]) * 0.5), -5.65, 5.55):
                return False
        return True
