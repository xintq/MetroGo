"""只在有穿站道路的高架站重新布置底层。站台、轨道和原始出口坐标保持不变。"""

import numpy as np
import shapely as sh

from station_verify import triangles, motor_faces
from station_furniture import millimeters
from survey import elevations
from surfaces import heights_at, oriented


class HallClearance:
    def __init__(self, site, frame, road):
        self.site = site
        self.level = frame["altitude"]
        self.origin = np.array([frame["x"], frame["z"]])
        self.midpoint = np.array([-frame["gap"] * 0.5, 0.0])
        c, s = np.cos(frame["heading"]), np.sin(frame["heading"])
        self.axes = np.array([[c, -s], [s, c]])
        near = np.linalg.norm(road[:, :, [0, 2]] - self.origin, axis=2).min(axis=1) < 124.0
        self.tri = road[near].copy()
        self.tri[:, :, [0, 2]] = self.local(self.tri[:, :, [0, 2]])
        self.tri[:, :, 1] -= self.level
        live = (oriented(self.tri) > 1.0e-8) & (self.tri[:, :, 1].min(axis=1) < 7.8)
        self.tri = self.tri[live]
        self.tree = sh.STRtree(sh.polygons(self.tri[:, :, [0, 2]]))
        self.feet = []

    def local(self, positions):
        return (positions - self.origin) @ self.axes.T - self.midpoint

    def world(self, positions):
        return self.origin + (positions + self.midpoint) @ self.axes

    def clear_height(self, footprint):
        ids = self.tree.query(footprint, predicate="intersects")
        if not len(ids):
            return -np.inf
        pieces = sh.intersection(self.tree.geometries[ids], footprint)
        coords, which = sh.get_coordinates(pieces, return_index=True)
        return float(heights_at(self.tri[ids[which]], coords).max(initial=-np.inf))

    def protect(self, mesh):
        # 车道、步道、既有桥柱和站口都不能用于承载新站厅。
        obstacles = []
        for group in mesh["groups"]:
            faces = triangles(group)
            near = np.linalg.norm(faces[:, :, [0, 2]] - self.origin, axis=2).min(axis=1) < 98.0
            groups = faces[near]
            obstacles.extend(sh.polygons(self.local(groups[:, :, [0, 2]])))
        for tile in self.site["tiles"].values():
            for block in tile["b"]:
                q = self.local(np.asarray(block[2:]).reshape(-1, 2))
                if np.min(np.linalg.norm(q, axis=1)) < 120.0:
                    outline = sh.Polygon(q)
                    obstacles.append(outline if outline.is_valid else sh.make_valid(outline))
            for plan in tile.get("stationPaving", ()):
                for key, columns in (("columns", 4), ("frames", 7)):
                    for row in np.asarray(plan.get(key, ())).reshape(-1, columns):
                        for pair in (row[:2], row[3:5]) if columns == 7 else (row[:2],):
                            obstacles.append(sh.Point(self.local(pair * 0.001)).buffer(1.64))
        for _, x, y, z in self.site.get("exits", []):
            obstacles.append(sh.Point(self.local([x, z])).buffer(4.65))
        self.obstructions = sh.STRtree(obstacles)

    def foundation(self, x, z, w, d, bottom):
        shape = sh.box(x - w * 0.5, z - d * 0.5, x + w * 0.5, z + d * 0.5)
        if len(self.obstructions.query(shape, predicate="dwithin", distance=0.22)):
            return
        if len(self.tree.query(shape, predicate="dwithin", distance=0.22)):
            return
        if any(shape.distance(placed) < 1.86 for placed in self.feet):
            return
        corners = sh.get_coordinates(shape)[:-1]
        sample = np.vstack((corners, (corners + np.roll(corners, 1, axis=0)) * 0.5, [x, z]))
        ground = elevations(self.site["tiles"], self.world(sample)) - self.level
        if not np.all(np.isfinite(ground)) or np.max(ground) > bottom - 1.11:
            return
        return float(ground.min() - 0.53), shape

    def frame(self, span, z, bottom):
        """站厅正下方全是车道时，用成对门架。横梁下缘也必须满足车道净高。"""
        supports = []
        for side in (-1, 1):
            for delta in np.arange(0.16, 26.0, 0.48):
                x = (span + delta) * side
                result = self.foundation(x, z, 1.98, 2.1, bottom)
                if result:
                    supports.append((x, *result))
                    break
        if len(supports) != 2:
            return
        left, right = supports[0][0] - 0.97, supports[1][0] + 0.97
        depth = np.clip((right - left) / 21.0, 0.94, 2.33)
        floor = self.clear_height(sh.box(left - 0.19, z - 1.08, right + 0.19, z + 1.08))
        if bottom - depth - floor < 4.4:
            return
        return supports, [left, right, z, depth]


def lobby(site, mesh, arm):
    frame = arm["hall"]
    if frame["tram"] or not frame["deck"] or frame["transfer"]:
        return
    if any(
        d["overpass"]["way"] == 907042296
        for t in site["tiles"].values()
        for d in t.get("stationDecks", [])
    ):
        return  # 曾家岩已有依照合建桥内层净空布置的架空站厅。
    road = motor_faces(site, mesh)
    deck = HallClearance(site, frame, road)
    nominal = frame["width"] - 2.2
    length = frame["len"] * 0.7
    if (
        deck.clear_height(
            sh.box(-nominal * 0.5 - 5, -length * 0.5, nominal * 0.5 + 5, length * 0.5)
        )
        == -np.inf
    ):
        return
    # 下方道路和人行通道保持开放。顶板控制在轨面以下，按最不利三角形的实际交点定高。
    for width in np.arange(nominal, 5.3, -0.4):
        highest = deck.clear_height(
            sh.box(-width * 0.5 - 0.4, -length * 0.5 - 0.4, width * 0.5 + 0.4, length * 0.5 + 0.4)
        )
        bottom = max(-6.43, highest + 4.68, frame["grade"] - deck.level + 1.93)
        if bottom < -0.99:
            break
    else:
        raise ArithmeticError(f"{arm['line']} 站房与道路净空不足 {highest:.2f}m")
    span = width * 0.5
    deck.protect(mesh)
    cores = []
    legs = []
    beams = []
    frames = []
    # 两端楼梯间尽可能放在站厅正下方。低侧按地面最小值埋入基础。
    for sign in (-1, 1):
        chosen = False
        for w, d in [(6.4, 11.3), (4.9, 8.5), (3.8, 6.6)]:
            if w > width - 0.65:
                continue
            for z in sign * np.array(
                [length * 0.32, length * 0.21, length * 0.397, length * 0.115]
            ):
                for x in (0.0, span - w * 0.5 - 0.43, -span + w * 0.5 + 0.43):
                    result = deck.foundation(x, z, w, d, bottom)
                    if result is None:
                        continue
                    y, shape = result
                    deck.feet.append(shape)
                    cores.extend(millimeters([x, z, y, w, d]))
                    chosen = True
                    break
                if chosen:
                    break
            if chosen:
                break
    # 逐跨试柱位。与地面道路相交时优先收窄柱距，再在路肩两侧改用门架。
    for goal in np.linspace(
        -length * 0.442, length * 0.442, 1 + max(3, round(length * 0.88 / 15.75))
    ):
        for offset in (0.0, 2.8, -2.8, 5.3, -5.3):
            z = float(goal + offset)
            if abs(z) > length * 0.5 - 1.1:
                continue
            selected = []
            for x in (
                -span * 0.68,
                span * 0.68,
                0.0,
                -span + 0.95,
                span - 0.95,
                -span * 0.39,
                span * 0.39,
            ):
                if selected and abs(selected[0][0] - x) < max(3.8, span * 0.72):
                    continue
                result = deck.foundation(x, z, 1.66, 1.72, bottom)
                if result is None:
                    continue
                selected.append((x, *result))
                if len(selected) == 2:
                    break
            if not selected:
                continue
            for x, y, shape in selected:
                deck.feet.append(shape)
                legs.extend(millimeters([x, z, y]))
            beams.extend(millimeters([-span + 0.16, span - 0.16, z]))
            break
        else:
            if any(abs(q.centroid.y - goal) < 7.2 for q in deck.feet):
                continue
            for offset in (0.0, -2.6, 2.6, -5.7, 5.7):
                if abs(goal + offset) > length * 0.5 - 1.1:
                    continue
                fit = deck.frame(span, float(goal + offset), bottom)
                if not fit:
                    continue
                supports, beam = fit
                for x, y, shape in supports:
                    deck.feet.append(shape)
                    legs.extend(millimeters([x, beam[2], y]))
                frames.extend(millimeters(beam))
                break
    if not legs and not cores:
        raise ArithmeticError(f"{arm['line']} 需专门布置跨街站房支点")
    return dict(
        span=round(width * 1000),
        length=round(length * 1000),
        bottom=round(bottom * 1000),
        cores=cores,
        legs=legs,
        beams=beams,
        frames=frames,
    )


def halls(site, mesh):
    results = []
    for track in mesh["tracks"]:
        arm = next(
            a for a in [site["rail"], *site.get("connections", [])] if a["line"] == track["line"]
        )
        plan = lobby(site, mesh, track)
        if plan:
            arm["streetHall"] = plan
            results.append(
                dict(
                    line=arm["line"],
                    cores=len(plan["cores"]) // 5,
                    posts=len(plan["legs"]) // 3,
                    frames=len(plan["frames"]) // 4,
                )
            )
    return results
