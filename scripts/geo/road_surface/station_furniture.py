"""只沿可见路缘封边。离线把桥墩布置在下层铺装、建筑、轨道及站口的保护范围之外。"""

import numpy as np
from scipy.spatial import cKDTree
import shapely as sh

from station_finish import get_mesh
from survey import elevations
from streets import norm
from surfaces import compare, heights_at, oriented


def level_tiles(site, plan):
    view = dict(site["tiles"])
    for key, layer in plan["surfaces"].items():
        tile = site["tiles"][key]
        cells = {**tile.get("slopes", {}).get("cells", {}), **layer["cells"]}
        view[key] = dict(tile, slopes={"divisions": layer["divisions"], "cells": cells})
    return view


def millimeters(values):
    return np.rint(np.asarray(values) * 1000.0).astype(int).ravel().tolist()


class Surface:
    def __init__(self, data):
        self.vertices = np.asarray(data["coords"]).reshape(-1, 3)
        self.land = np.asarray(data.get("ground", ()))
        ids = np.asarray(data["triangles"]).reshape(-1, 3)
        xz = self.vertices[ids][:, :, [0, 2]]
        u, v, w = xz.transpose(1, 0, 2)
        sign = (v[:, 0] - u[:, 0]) * (w[:, 1] - u[:, 1]) - (v[:, 1] - u[:, 1]) * (w[:, 0] - u[:, 0])
        ids[sign < 0] = ids[sign < 0, ::-1]
        self.ids = ids[np.abs(sign) > 1.0e-8]
        self.faces = self.vertices[self.ids]
        self.tree = sh.STRtree(sh.polygons(self.faces[:, :, [0, 2]]))

    def covers(self, positions, heights):
        rows, faces = self.tree.query(sh.points(positions), predicate="intersects")
        blocked = np.zeros(len(positions), bool)
        if len(rows):
            gap = heights_at(self.faces[faces], positions[rows]) - heights[rows]
            blocked[rows[(gap > -0.83) & (gap < 1.38)]] = True
        return blocked

    def margins(self, others, bridge):
        """三角形共边互相抵消。T 形接缝再用实际道路查询，不能仅凭端点数判定。"""
        margin = self.vertices[:, 1] - self.land
        active = self.ids[margin[self.ids].max(axis=1) > 0.142]
        if not len(active):
            return []
        start = active.ravel()
        end = active[:, [1, 2, 0]].ravel()
        _, keys = np.unique(
            np.rint(self.vertices[:, [0, 2]] * 1.0e5).astype(int), axis=0, return_inverse=True
        )
        pairs = np.sort(np.column_stack((keys[start], keys[end])), axis=1)
        _, idx, count = np.unique(pairs, axis=0, return_index=True, return_counts=True)
        idx = idx[count == 1]
        i, j = start[idx], end[idx]
        start3, end3 = self.vertices[i], self.vertices[j]
        dxz = (end3 - start3)[:, [0, 2]]
        length = norm(dxz)
        normal = dxz[:, [1, 0]] * [1.0, -1.0] / np.maximum(0.00001, length[:, None])
        keep = (length > 0.013) & (np.maximum(margin[i], margin[j]) > 0.144)
        guard = np.minimum(margin[i], margin[j]) > (0.41 if bridge else 1.65)
        # 不能把同层合流口或离开高架的坡道截断。只有护栏实际占据的宽度也为空才可外挑。
        for t in (0.055, 0.33, 0.67, 0.945):
            xyz = start3 * (1.0 - t) + end3 * t
            foot = xyz[:, [0, 2]] + normal * 0.006
            trim = xyz[:, [0, 2]] + normal * 0.156
            for other in others:
                keep &= ~other.covers(foot, xyz[:, 1])
                guard &= ~other.covers(trim, xyz[:, 1])

        # 在斜交街角，四次抽样之间仍可能夹着一小片相邻车道。用护栏的
        # 完整外挑范围和实际三角面求交，有冲突的地方改为贴边封底。
        active = np.flatnonzero(keep & guard)
        if len(active):
            inner = np.stack((start3[active], end3[active]), axis=1)
            outer = inner.copy()
            outer[:, :, [0, 2]] += normal[active, None, :] * 0.151
            quad = np.concatenate((inner, outer[:, ::-1]), axis=1)
            projected = sh.polygons(quad[:, :, [0, 2]])
            faces = quad[:, [0, 1, 2, 2, 3, 0]].reshape(-1, 3, 3)
            oriented(faces)
            for other in others:
                row, patch = other.tree.query(projected)
                area, low, high = compare(
                    faces,
                    other.faces,
                    np.repeat(row * 2, 2) + np.tile([0, 1], len(row)),
                    np.repeat(patch, 2),
                )
                crossed = (area > 1.0e-8) & (low < 4.21) & (high > -0.72)
                guard[active[row[np.flatnonzero(crossed) // 2]]] = False

        def depth(indices):
            amount = margin[indices] + 0.081
            if bridge:
                amount = np.minimum(amount, 0.91)
            return amount

        result = np.column_stack(
            (i, np.rint(depth(i) * 1000), j, np.rint(depth(j) * 1000), guard)
        ).astype(int)
        return result[keep].ravel().tolist()


def adjust_beams(site, panels):
    """原桥的桥位和墩底不变。把箱梁和墩帽接到同层合并后的底板上。"""
    report = []
    for number, plan in enumerate(panels):
        if not number:
            continue
        raised = level_tiles(site, plan)
        for key, segments in plan["rows"].items():
            for bridge in site["tiles"][key].get("stationDecks", []):
                if not set(bridge["rows"]).issubset(segments):
                    continue
                points = np.asarray(bridge["points"]).reshape(-1, 5)
                coords = points[:, [0, 2]] * 0.01
                height = elevations(raised, coords) + 0.12
                proposed = np.rint(height * 100).astype(int)
                ceiling = proposed.copy()
                # 一段箱梁的仰角不大于 8.5 度。取厘米下限后两端分别向中间接坡。
                limit = np.floor(np.diff(points[:, 3]) * 0.148).astype(int)
                for direction in (1, -1):
                    for step in (
                        range(1, len(height)) if direction > 0 else range(len(height) - 2, -1, -1)
                    ):
                        last = step - direction
                        proposed[step] = max(
                            proposed[step], proposed[last] - limit[min(step, last)]
                        )
                        ceiling[step] = min(ceiling[step], ceiling[last] + limit[min(step, last)])
                # 桥头要接地，其余位置尽量贴合桥板中心，同时避免把箱梁顶到沥青上面。
                cover = np.rint(elevations(site["tiles"], coords) * 100).astype(int) + 10
                balanced = np.maximum(cover, (proposed + ceiling) // 2)
                for direction in (1, -1):
                    for step in (
                        range(1, len(height)) if direction > 0 else range(len(height) - 2, -1, -1)
                    ):
                        last = step - direction
                        balanced[step] = max(
                            balanced[step], balanced[last] - limit[min(step, last)]
                        )
                points[:, 1] = balanced
                bridge["points"] = points.ravel().tolist()
                report.append(
                    {
                        "name": bridge["name"],
                        "segments": len(height) - 1,
                        "offset": round(float(np.max(abs(height - balanced * 0.01))), 4),
                    }
                )
    return report


def obstructions(site, mesh):
    protected = []
    for arm in mesh["tracks"]:
        for side in ["rows", "other"]:
            p = np.asarray(arm[side])
            protected.append(sh.buffer(sh.LineString(p[:, [0, 2]]), 4.6))
            platform = p[abs(p[:, 3]) < 81.0]
            if len(platform) > 1:
                protected.append(sh.buffer(sh.LineString(platform[:, [0, 2]]), 8.65))
    for tile in site["tiles"].values():
        for portal in tile.get("stationPassages", []):
            if portal["mode"] == "guide":
                continue
            floor = np.asarray(portal["floor"]).reshape(-1, 6) * 0.001
            end = np.asarray(portal["inner"]) * 0.001
            axis = np.vstack((floor[:, [0, 2]], end[[0, 2]]))
            protected.append(sh.LineString(axis).buffer(norm(floor[:, 3:5]).max() + 0.54))
            if "bank" in portal:
                start, stop, reach, half, left, right, _ = np.asarray(portal["bank"]) * 0.001
                d = axis[-1] - axis[-2]
                d /= np.linalg.norm(d)
                cross = np.array([-d[1], d[0]])
                a, b = axis[-2] + d * start, axis[-2] + d * (stop + reach)
                protected.append(
                    sh.Polygon(
                        [
                            a - cross * (half + left),
                            a + cross * (half + right),
                            b + cross * (half + right),
                            b - cross * (half + left),
                        ]
                    )
                )
        for row in tile["b"]:
            polygon = sh.Polygon(np.asarray(row[2:]).reshape(-1, 2))
            if not polygon.is_valid:
                polygon = sh.make_valid(polygon)
            protected.append(polygon)
        for road in tile.get("stationDecks", []):
            p = np.asarray(road["points"]).reshape(-1, 5) * 0.01
            protected.append(sh.buffer(sh.LineString(p[:, [0, 2]]), road["width"] * 0.5 + 0.32))
    protected.extend(sh.Point(x, z).buffer(4.5) for _, x, y, z in site.get("exits", []))
    return protected


def supports(site, panels, mesh, surfaces):
    # 桥柱按整条曲线排布。先选普通柱，同一位置若挡住轨道则跨过去做双柱门架。
    protected = obstructions(site, mesh)
    all_feet = []
    reports = []
    for number, plan in enumerate(panels):
        if not number:
            continue
        routes = []
        for key, rows in plan["rows"].items():
            tile = site["tiles"][key]
            fixed = set(i for span in tile.get("stationDecks", []) for i in span["rows"])
            routes.extend(tile["r"][i][:8] for i in sorted(rows) if i not in fixed)
        if not routes:
            continue
        roads = np.asarray(routes)
        a, b = roads[:, [1, 3]], roads[:, [4, 6]]
        axis = (b - a) / norm(b - a)[:, None]
        # 沿中线每段三个备选。越靠近自然站位越优先。
        positions = (
            a[:, None] + (b - a)[:, None] * np.array([0.5, 0.18, 0.82])[None, :, None]
        ).reshape(-1, 2)
        right = np.repeat(axis[:, [1, 0]] * [-1.0, 1.0], 3, axis=0)
        half = np.repeat(roads[:, 0] * 0.5, 3)
        tile_view = level_tiles(site, plan)
        h = elevations(tile_view, positions) + 0.12
        level = elevations(site["tiles"], positions)
        high = np.isfinite(h) & (h - level >= 3.85)
        if not np.any(high):
            continue
        tree = sh.STRtree(protected)
        obstacles = [surface.tree for i, surface in enumerate(surfaces) if i != number] + [tree]

        def free(centers):
            points = sh.points(centers)
            keep = np.ones(len(points), bool)
            for block in obstacles:
                idx, _ = block.query(points, predicate="dwithin", distance=1.38)
                keep[idx] = False
            return keep

        origin = positions[high]
        offsets = right[high]
        widths = half[high]
        tops = h[high]
        floor = level[high]
        spaced = np.full(len(origin), np.inf)
        chosen = []
        start = np.zeros(len(origin))
        finish = np.zeros(len(origin))
        for shift in (0.0, -1.04, 1.04, -1.96, 1.96):
            ok = (
                (abs(shift) + 0.98 <= widths)
                & free(origin + offsets * shift)
                & ~np.isfinite(spaced)
            )
            start[ok] = finish[ok] = shift
            spaced[ok] = 0.0
        for left in (4.0, 6.0, 8.5, 11.0, 14.0, 17.0):
            for right_offset in (4.0, 6.0, 8.5, 11.0, 14.0, 17.0):
                if left + right_offset > 29.0:
                    continue
                ids = np.flatnonzero(~np.isfinite(spaced))
                if not len(ids):
                    break
                ok = free(origin[ids] - offsets[ids] * left) & free(
                    origin[ids] + offsets[ids] * right_offset
                )
                use = ids[ok]
                start[use] = -left
                finish[use] = right_offset
                spaced[use] = 0.0
        available = np.isfinite(spaced)
        # 按两端开始、优先最长未托跨。两幅并列道路各自取其同侧的支点。
        near = cKDTree(origin)
        pad = np.array([[np.cos(a), np.sin(a)] for a in np.arange(12) * np.pi / 6]) * 0.97
        feet = list(all_feet)
        centers = []
        frames = []
        separation = np.full(len(origin), 200.0)
        iterations = 0
        while available.any():
            candidates = np.flatnonzero(available)
            priority = separation[candidates] - 0.28 * (finish[candidates] - start[candidates])
            i = candidates[np.argmax(priority)]
            iterations += 1
            available[i] = False
            pair = start[i] != finish[i]
            offset = np.array([start[i], finish[i]]) if pair else np.array([start[i]])
            bases = origin[i] + offset[:, None] * offsets[i]
            if feet and np.min(np.linalg.norm(bases[:, None] - np.asarray(feet), axis=2)) < 4.4:
                continue
            under = elevations(site["tiles"], (bases[:, None] + pad).reshape(-1, 2)).reshape(
                len(bases), -1
            )
            if not np.isfinite(under).all():
                continue
            bottom = under.min(axis=1) - 0.55
            crown = tops[i] - 0.63
            if np.max(under) > crown - 1.32:
                continue
            if pair:
                beam = sh.LineString(bases)
                clash = False
                for other, surface in enumerate(surfaces):
                    ids = surface.tree.query(beam, predicate="dwithin", distance=1.08)
                    if len(ids) == 0:
                        continue
                    span = surface.faces[ids]
                    if other == number:
                        if span[:, :, 1].min() < crown - 0.57:
                            clash = True
                    elif np.any(
                        (span[:, :, 1].max(axis=1) > crown - 5.22)
                        & (span[:, :, 1].min(axis=1) < crown + 0.2)
                    ):
                        clash = True
                if clash:
                    continue
                frames.extend(millimeters([*bases[0], bottom[0], *bases[1], bottom[1], crown]))
            else:
                centers.extend(millimeters([*bases[0], bottom[0], crown]))
            feet.extend(bases)
            chosen.append(i)
            around = np.array(near.query_ball_point(origin[i], 128.0), int)
            delta = origin[around] - origin[i]
            tangent = np.abs((right_axis := offsets[around]) @ offsets[i])
            gap = np.abs((delta * right_axis).sum(axis=1))
            same = (gap < np.maximum(5.0, widths[around] * 1.18)) & (tangent > 0.71)
            close = around[same]
            separation[close] = np.minimum(separation[close], norm(delta[same]))
            available[close[separation[close] < (34.0 if floor[i] < 171.0 else 22.0)]] = False
            if iterations > len(origin):
                raise ArithmeticError("柱位选择未收敛")
        all_feet = feet
        if centers:
            plan["columns"] = centers
        if frames:
            plan["frames"] = frames
        gap = cKDTree(np.vstack((origin[chosen], positions[~high]))).query(origin)[0]
        reports.append(
            dict(
                layer=plan["name"],
                piers=len(centers) // 4,
                frames=len(frames) // 7,
                maximum=round(float(gap.max()), 1),
            )
        )
    return reports


def furnish(site):
    panels = next(t["stationPaving"] for t in site["tiles"].values() if t.get("stationPaving"))
    for plan in panels:
        for key in ("sides", "frames", "columns"):
            plan.pop(key, None)
    beams = adjust_beams(site, panels)
    ramps = any(
        portal["mode"] == "ramp"
        for tile in site["tiles"].values()
        for portal in tile.get("stationPassages", [])
    )
    mesh = get_mesh(site, models=ramps)
    surfaces = [Surface(row) for row in mesh["groups"] + mesh["ramps"]]
    results = []
    for i, plan in enumerate(panels):
        sides = surfaces[i].margins(surfaces, i > 0)
        if sides:
            plan["sides"] = sides
        results.append(len(sides) // 5)
    columns = supports(site, panels, mesh, surfaces)
    return dict(beams=beams, sides=results, supports=columns)
