"""以原图节点复查站区尽端。在铺装支路的末端补齐原始地图里相接的乡道。"""

from collections import defaultdict

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
import shapely as sh

from survey import elevations, origin, zone, tile_uv
from streets import norm
from sources import terminal_use


def area_bounds(tiles):
    return sh.union_all(
        [sh.Polygon(np.asarray(t["c"]).reshape(4, 2)[[0, 1, 3, 2]]) for t in tiles.values()]
    )


class EndSurvey:
    def __init__(self, ways):
        self.ways = ways
        branches = defaultdict(list)
        for k, geom in enumerate(ways.index.geometries):
            coords = sh.get_coordinates(geom)
            for i, v in enumerate(coords):
                branches[tuple(v)].append((k, 0 < i < len(coords) - 1))
        self.legs = branches
        self.nodes = cKDTree(np.array(list(branches)))
        self.incident = list(branches.values())

    def rural(self, k):
        tags = self.ways.tags[k]
        return (
            tags["highway"] == "track"
            and tags.get("tunnel", "no") in ("no", "0")
            and tags.get("bridge", "no") in ("no", "0")
            and tags.get("indoor") != "yes"
            and tags.get("location") != "underground"
        )

    def underground(self, k):
        tags = self.ways.tags[k]
        return tags.get("tunnel", "no") not in ("no", "0") or tags.get("location") == "underground"

    def destinations(self, site):
        """只保留原图确为尽端的近景路口。车道中间、桥头和被地图裁掉的路不设标记。"""
        tiles = site["tiles"]
        offset = origin(tiles, zone(site["rail"]["line"]))
        arms = defaultdict(list)
        for key, block in tiles.items():
            for idx, row in enumerate(block["r"]):
                if not row[7] or np.hypot(row[4] - row[1], row[6] - row[3]) < 0.1:
                    continue
                arms[(row[1], row[3])].append((key, idx, 0))
                arms[(row[4], row[6])].append((key, idx, 1))
        ends = [xy for xy, rows in arms.items() if len(rows) == 1 and np.hypot(*xy) < 695]
        if not ends:
            return 0
        distance, source = self.nodes.query(np.asarray(ends) + offset)
        edge = sh.distance(area_bounds(tiles).boundary, sh.points(ends))
        count = 0
        for xy, d, node, margin in zip(ends, distance, source, edge, strict=True):
            branches = self.incident[node]
            if d >= 0.16 or margin <= 58 or len(branches) != 1:
                continue
            k, interior = branches[0]
            if interior or self.underground(k):
                continue
            tags = self.ways.tags[k]
            key, row, end = arms[xy][0]
            coords = sh.get_coordinates(self.ways.index.geometries[k])
            last = np.array_equal(self.nodes.data[node], coords[-1])
            tiles[key].setdefault("stationEnds", []).append(
                dict(row=row, end=end, way=int(self.ways.ids[k]), **terminal_use(tags, last))
            )
            count += 1
        return count

    def survey(self, site):
        tiles = site["tiles"]
        offset = origin(tiles, zone(site["rail"]["line"]))
        roads = np.array([r[:8] for t in tiles.values() for r in t["r"] if r[7]])
        paths = roads[:, [1, 3, 4, 6]].reshape(-1, 2, 2)
        length = norm(paths[:, 1] - paths[:, 0])
        keep = length >= 0.1
        nodes, arcs = np.unique(paths[keep].reshape(-1, 2), axis=0, return_inverse=True)
        arcs = arcs.reshape(-1, 2)
        graph = coo_matrix((np.ones(len(arcs)), arcs.T), shape=(len(nodes), len(nodes)))
        count, label = connected_components(graph, directed=False)
        runs = np.bincount(label[arcs[:, 0]], weights=length[keep])
        widths = np.zeros(count)
        np.maximum.at(widths, label[arcs[:, 0]], roads[keep, 0])
        candidates = np.flatnonzero((np.bincount(arcs.ravel()) == 1) & (norm(nodes) < 888.0))
        border = area_bounds(tiles).boundary
        distance, ids = self.nodes.query(nodes[candidates] + offset)
        margins = sh.distance(border, sh.points(nodes[candidates]))
        totals = dict(local=0, tunnels=0, border=0, access=0)
        short = set()
        found = set()
        unresolved = []
        for i, d, j, margin in zip(candidates, distance, ids, margins, strict=True):
            group = label[i]
            if runs[group] < max(15.0, 2 * widths[group]):
                short.add(group)
            source = self.incident[j] if d < 0.16 else []
            access = [k for k, _ in source if self.rural(k)]
            if margin < 58:
                totals["border"] += 1
                continue
            if any(self.underground(k) for k, _ in source):
                totals["tunnels"] += 1
                continue
            if len(source) == 1 and not source[0][1]:
                totals["local"] += 1
            elif access:
                totals["access"] += 1
                found.update(access)
            else:
                unresolved.append(nodes[i].tolist())
        if unresolved:
            raise ArithmeticError(f"可视区内有未核实的路端 {unresolved[:5]}")
        totals["short"] = len(short)
        return totals, found, nodes, offset

    def connect(self, site):
        totals, links, nodes, offset = self.survey(site)
        if not links:
            return dict(**totals, sources=[], segments=0, meters=0)
        tiles = site["tiles"]
        boundary = area_bounds(tiles).buffer(-2.0).intersection(sh.Point(0.0, 0.0).buffer(895.0))
        snap = cKDTree(nodes)
        # 顺着同一组源节点找到下一段，不能只补一条碎片又留下新的中断。
        selected = set()
        todo = set(links)
        while todo:
            k = todo.pop()
            selected.add(k)
            for v in sh.get_coordinates(self.ways.index.geometries[k]):
                if not boundary.covers(sh.Point(v - offset)):
                    continue
                on_map = snap.query(v - offset)[0] < 0.16
                for other, _ in self.legs[tuple(v)]:
                    # 余良东侧的乡道路口还通向另一条支路及其小桥，不能在两路交点截短。
                    adjacent = self.ways.tags[other]["highway"] == "unclassified"
                    if other not in selected and (
                        self.rural(other)
                        or (adjacent and not on_map and not self.underground(other))
                    ):
                        todo.add(other)
        sections = []
        for k in sorted(selected):
            p = sh.get_coordinates(self.ways.index.geometries[k]) - offset
            d, j = snap.query(p)
            p[d < 0.16] = nodes[j[d < 0.16]]
            line = sh.LineString(p).intersection(boundary)
            for part in sh.get_parts(line):
                pts = sh.get_coordinates(part)
                for a, b in zip(pts, pts[1:]):
                    length = np.linalg.norm(a - b)
                    if length < 0.16:
                        continue
                    v = np.round(np.linspace(a, b, 1 + int(np.ceil(length / 12.5))), 2)
                    sections.extend((x, z, k) for x, z in zip(v, v[1:]))
        paths = np.asarray([[a, b] for a, b, _ in sections])
        h = elevations(tiles, paths.reshape(-1, 2)).reshape(-1, 2) + 0.39
        if not np.all(np.isfinite(h)):
            raise ValueError("新增支路离开地图")
        free = np.ones(len(paths), bool)
        for tile in tiles.values():
            uv = tile_uv(tile["c"], paths.mean(axis=1))
            for n in np.flatnonzero(((uv >= 0.0) & (uv <= 1.0)).all(axis=1) & free):
                a, b, source = sections[n]
                width = 5.4
                if self.rural(source):
                    tile.setdefault("stationAccess", {})[len(tile["r"])] = int(
                        self.ways.ids[source]
                    )
                    width = 3.05
                tile["r"].append(
                    [width, a[0], round(h[n, 0], 2), a[1], b[0], round(h[n, 1], 2), b[1], -1]
                )
                free[n] = False
        if free.any():
            raise ValueError("新增支路找不到所属地块")
        after, missing, _, _ = self.survey(site)
        if missing:
            raise ArithmeticError(f"仍有未接上的乡道 {self.ways.ids[sorted(missing)]}")
        return dict(
            **totals,
            connected=after,
            sources=sorted(int(self.ways.ids[k]) for k in selected),
            segments=len(sections),
            meters=round(float(norm(paths[:, 1] - paths[:, 0]).sum()), 2),
        )
