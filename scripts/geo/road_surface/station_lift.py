"""站区上跨街道的纵横坡及分层净空，从 OSM 桥跨投影到游戏路网。

先对桥面、相交的道路和双向轨道解一个混合整数规划，选择共面接坡或留出整层净空。
再对所有桥面同时最小化坡度、横坡及弯折，最后将稀疏高程网格保存到独立目录。
"""

from argparse import ArgumentParser
from collections import defaultdict
from pathlib import Path

import clarabel as cl
import numpy as np
from scipy.optimize import milp, Bounds, LinearConstraint
from scipy.sparse import hstack, vstack, eye, csr_matrix, coo_matrix, triu, block_diag
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
import shapely as sh
from shapely import STRtree

from station_spans import Ways, StationWays
from station_ends import EndSurvey
from station_traces import derivatives, wheel_traces
from station_build import normalized, emit
from station_finish import get_mesh
from station_furniture import Surface, level_tiles
from station_grid import Grid, neighbors, symmetric
from station_clearance import independent
from surfaces import compare, oriented
from survey import read, save, tile_points, tile_uv, origin, zone
from streets import norm


class Plate:
    def __init__(self, triangles, code):
        self.faces = triangles
        self.faces = self.faces[oriented(self.faces) > 1.0e-9]
        self.tree = sh.STRtree(sh.polygons(self.faces[:, :, [0, 2]]))
        self.code = code


def match_grade(code):
    try:
        return int(code)
    except (TypeError, ValueError):
        return 1


def extend(network, group, limit):
    if not limit:
        return group
    assigned = set(group)
    for vertex in network.junctions(group):
        at = vertex
        dist = 0.0
        while dist < limit and len(network.incident[at]) == 2:
            rest = [j for j in network.incident[at] if j not in assigned]
            if len(rest) != 1:
                break
            j = rest[0]
            if network.bridge[j] or network.locked[j]:
                break
            a, b = network.ends[j]
            if len(network.incident[a]) > 2 and len(network.incident[b]) > 2:
                break
            weight = network.length[j]
            if weight > 22.0:
                break
            assigned.add(j)
            dist += weight
            at = b if at == a else a
    return np.array(sorted(assigned))


def plan_for(network, c):
    keys = defaultdict(list)
    for i in c["rows"]:
        key, j = network.pairs[i]
        keys[key].append(j)
    return dict(name=c["name"], rows=keys, surfaces={}, sources=c["ways"])


def area_overlay(ground, grid, delta):
    data = grid.overlay(delta)
    overlays = dict(ground["surfaces"])
    for key, layer in data.items():
        before = overlays.get(key, {}).get("cells", {})
        cells = {**before, **{str(k): v for k, v in layer["cells"].items()}}
        overlays[key] = dict(cells=cells, divisions=grid.d)
    return overlays


def pick(network, extra):
    """以真实桥跨为种子，沿没有分叉的连接线向相邻地面道路接坡。"""
    candidates = []
    for group in network.parts():
        m = network.length[group].sum()
        if m < 3.0:
            continue
        _, b = network.crossings(group)
        kinds = [network.osm.tags[network.way[k]] for k in group]
        level = int(np.median([match_grade(tag.get("layer", 1)) for tag in kinds]))
        names = list(dict.fromkeys(t.get("name") for t in kinds if t.get("name")))
        use = extend(network, group, extra)
        candidates.append(
            dict(
                name="／".join(names[:2]) or "道路桥梁",
                base=group,
                rows=use,
                level=level,
                ways=network.labels(group),
                rank=group[0],
                meters=m,
                cross=len(np.unique(b)),
                near=int(network.distance[group].min()),
            )
        )
    candidates.sort(key=lambda c: (c["level"], -c["meters"], c["rank"]))
    held = set()
    for c in candidates:
        c["rows"] = np.array(sorted(set(c["rows"]) - held))
        held.update(c["rows"])
    return candidates


def complete(network, c):
    # 匝道分流早于跨线点时要把分叉的两边都接完，不能把高差压缩在路口的最后几米。
    group = set(c["rows"])
    for node in network.junctions(c["rows"]):
        branch = [x for x in network.incident[node] if x not in group]
        if len(branch) > 2:
            continue
        for start in branch:
            at = node
            row = start
            reach = 0.0
            while row not in group and reach < 87.0:
                if network.bridge[row] or network.locked[row]:
                    break
                group.add(row)
                reach += network.length[row]
                left, right = network.ends[row]
                at = right if at == left else left
                if len(network.incident[at]) != 2:
                    break
                nxt = [x for x in network.incident[at] if x not in group]
                if len(nxt) != 1:
                    break
                row = nxt[0]
    c["rows"] = np.array(sorted(group))


def resolve_border(grid, coords):
    # 个别远景路段跨过地图外边缘数米。只在离站 570 米外，沿最后有数据的地面取高。
    inside = np.zeros(len(coords), bool)
    for tile in grid.tiles.values():
        uv = tile_uv(tile["c"], coords)
        inside |= np.all((uv >= -1.0e-7) & (uv <= 1.0 + 1.0e-7), axis=1)
    bad = np.flatnonzero(~inside)
    samples = coords[bad]
    assert np.all(norm(samples) > 570.0)
    projected = []
    for tile in grid.tiles.values():
        uv = np.clip(tile_uv(tile["c"], samples), 0.0, 1.0)
        projected.append(tile_points(tile["c"], uv[:, 0], uv[:, 1]))
    closest = np.stack(projected)
    which = np.argmin(np.linalg.norm(closest - samples, axis=2), axis=0)
    coords[bad] = closest[which, np.arange(len(samples))]
    return grid.observe(coords)


def yuanjiagang_crossing(network, entries):
    """原图标的是下穿匝道，横街本身没有单独的 bridge 标签。按洞口和上层共点接坡。"""
    osm = network.osm
    tunnels = np.flatnonzero(osm.ids == 176821537)
    if len(tunnels) != 1 or osm.tags[tunnels[0]].get("layer") != "-1":
        raise ValueError("袁家岗下穿通道的地图标注已改变")
    site = network.site
    start = sh.get_coordinates(osm.index.geometries[tunnels[0]])[0]
    target = start - origin(site["tiles"], zone(site["rail"]["line"]))
    source = np.where(network.way >= 0, osm.ids[network.way], -1)
    incoming = (source == 176821541) & (norm(network.pathways[:, 1] - target) < 0.16)
    if incoming.sum() != 1:
        raise ValueError("袁家岗下穿匝道与洞口不对应")
    tip = network.pathways[incoming, 1][0]
    # 三支道路在洞口上方合流，在下一处分岔前接回地面，不抬高整个街区。
    sources = [150328457, 1324232512, 1550708477]
    near = np.isin(source, sources) & network.road & (norm(network.mid - tip) < 86.0)
    assigned = np.concatenate([c["rows"] for c in entries])
    group = np.setdiff1d(np.flatnonzero(near), assigned)
    if network.labels(group) != sources:
        raise ValueError("袁家岗上层路口缺少接线")
    entries.append(
        dict(
            name="长江二路与奥体东路",
            base=group,
            rows=group,
            level=0,
            ways=sources,
            rank=group[0],
            meters=network.length[group].sum(),
            cross=1,
            near=int(network.distance[group].min()),
            overTunnel=tip,
        )
    )


def split_levels(network, entries):
    """同一片连通的高架也会绕回自身上方，必须按交叉处的层级继续拆分。"""
    projected = []
    for entry in entries:
        rows = entry["rows"]
        _, j = network.index.query(network.index.geometries[rows], predicate="crosses")
        cross = np.any(np.isin(j, rows))
        if not cross:
            projected.append(entry)
            continue

        def grade(row):
            if network.way[row] < 0:
                return 0
            return match_grade(
                network.osm.tags[network.way[row]].get("layer", 1 if network.bridge[row] else 0)
            )

        levels = np.array([grade(row) for row in rows])
        for h in np.unique(levels):
            group = rows[levels == h]
            projected.append(
                dict(
                    entry,
                    rows=group,
                    level=int(h),
                    rank=group[0],
                    meters=network.length[group].sum(),
                    ways=network.labels(group),
                )
            )
    return projected


class Contacts:
    def __init__(self, a, b, upper, lower):
        i, j = lower.tree.query(upper.tree.geometries)
        area, lo, hi = compare(upper.faces, lower.faces, i, j)
        active = np.flatnonzero(area > 1.0e-8)
        self.a = a
        self.b = b
        self.i, self.j = i[active], j[active]
        if not len(active):
            self.xy = None
            return
        clips = sh.intersection(upper.tree.geometries[self.i], lower.tree.geometries[self.j])
        xy = sh.get_coordinates(clips)
        self.xy = np.unique(
            np.vstack((xy, sh.get_coordinates(sh.centroid(clips)))).round(7), axis=0
        )


class Program:
    def __init__(self, n):
        self.n = n
        self.soft = []
        self.hard = []
        self.lo = np.zeros(n)
        self.hi = np.full(n, 42.0)
        self.dist = np.zeros(n)

    def prefer(self, M, start, price):
        weights = np.broadcast_to(price, (len(start),))
        self.soft.append((M, start, weights))

    def require(self, M, start, allowance):
        left, right = symmetric(M, start, allowance)
        self.hard.append((left, right))


class DeckFit(Program):
    def __init__(self, tiles, network, c, upper, contacts, number, tracks):
        self.rows = c["rows"]
        self.network = network
        self.upper = upper
        self.index = STRtree(network.index.geometries[self.rows])
        edges = network.rows[self.rows]
        a, b = edges[:, [1, 3]], edges[:, [4, 6]]
        length = norm(b - a)
        half = edges[:, 0] * 0.5
        normal = (b - a)[:, [1, 0]] * [-1.0, 1.0] * (half / length)[:, None]
        u = np.linspace(0, 1, 9)
        axis = a[:, None, :] + (b - a)[:, None, :] * u[None, :, None]
        xy = (
            axis[:, None]
            + normal[:, None, None, :]
            * np.array([0.0, -1.0, 1.0, -0.51, 0.51])[None, :, None, None]
        )
        grid = Grid(tiles)
        self.grid = grid
        self.nodes = np.unique(network.ends[self.rows])
        joins = network.nodes[np.intersect1d(self.nodes, network.locks)]
        samples = [xy.reshape(-1, 2), upper.vertices[:, [0, 2]]]
        terms = len(samples[0])
        offset = sum(map(len, samples))
        self.cuts = {}
        for contact in contacts:
            if number in (contact.a, contact.b):
                samples.append(contact.xy)
                end = offset + len(contact.xy)
                self.cuts[contact] = slice(offset, end)
                offset = end
        rails = []
        for arm in tracks:
            for name in ["rows", "other"]:
                p = np.asarray(arm[name])
                if len(p) < 2:
                    continue
                center = p[:, :3]
                vectors = np.gradient(p[:, [2, 0]], axis=0) * [1.0, -1.0]
                right = vectors / np.maximum(norm(vectors), 0.001)[:, None]
                spread = np.where(abs(p[:, 3]) < 86.0, 7.14, 3.54)
                strips = (
                    center[:, None, [0, 2]]
                    + right[:, None, :]
                    * spread[:, None, None]
                    * np.linspace(-1.0, 1.0, 7)[None, :, None]
                )
                test = np.column_stack(
                    (
                        strips.reshape(-1, 2),
                        np.repeat(center[:, 1] + arm.get("lift", 0), 7),
                        np.repeat(abs(p[:, 3]), 7),
                    )
                )
                i, j = upper.tree.query(sh.points(test[:, :2]), predicate="dwithin", distance=0.82)
                if len(i):
                    rail = test[np.unique(i)]
                    rails.append(rail)
                    samples.append(rail[:, :2])
        traces = wheel_traces(grid, a, b, edges[:, 0])
        samples.append(traces[:, :2])
        try:
            heights, matrix = grid.observe(np.vstack(samples))
        except ValueError as exc:
            if "站区测点在地图外" not in str(exc):
                raise
            heights, matrix = resolve_border(grid, np.vstack(samples))
        self.matrix = matrix
        self.h = heights
        positions, h = grid.coordinates()
        self.positions = positions
        n = len(h)
        super().__init__(n)
        self.identity = eye(n, format="csr")
        if len(joins):
            self.dist = cKDTree(joins).query(positions)[0]
            self.hi[self.dist < 7.85] = 0.0
        else:
            self.dist.fill(400.0)
        for R in rails:
            m = len(R)
            rr, cc = matrix[offset : offset + m].nonzero()
            diff = R[:, 2] - heights[offset : offset + m] - 0.12
            # 泊里站东侧贡北路沿高架轨道两侧平行延伸。接坡在梁下，
            # 已有约 9.5 米高差，不能把它反向抬上轨道。
            under = np.median(diff) > (6.18 if network.point in (6, 493) else 10.0)
            if network.point == 245 and 982396391 in c["ways"]:
                under = True
            if under:
                allowance = np.where(R[:, 3] < 86.0, 8.15, 7.58)
                np.minimum.at(self.hi, cc, np.maximum(0, R[rr, 2] - allowance[rr] - 0.12 - h[cc]))
            else:
                req = R[:, 2] + np.where(R[:, 3] < 88.0, 10.96, 8.05)
                np.maximum.at(self.lo, cc, req[rr] - h[cc])
            offset += m
        if "overTunnel" in c:
            # 车行净空之外还要留出门楣、底板和坡口的高差，单轨梁底仍受上界约束。
            close = norm(positions - c["overTunnel"]) < 15.0
            self.lo[close] = np.maximum(self.lo[close], 7.04)
        # 约束局部纵坡、横坡及曲率。相邻路段的中心线并不保证与地形网格同方向。
        ids = np.arange(terms).reshape(-1, 5, 9)
        for line in (0, 1, 2):
            first = ids[:, line, :-1].ravel()
            last = first + 1
            span = np.repeat(length / 8.0, 8)
            block = matrix[last] - matrix[first]
            change = heights[last] - heights[first]
            self.prefer(block, change, (1.6 if not line else 0.9) / np.maximum(0.3, span))
            if not line:
                self.require(block, change, np.maximum(span * 0.188, np.abs(change)))
        first = ids[:, 1, :].ravel()
        last = ids[:, 2, :].ravel()
        span = np.repeat(edges[:, 0], 9)
        block = matrix[last] - matrix[first]
        change = heights[last] - heights[first]
        self.prefer(block, change, 2.1 / np.maximum(1.0, span * 0.35))
        self.require(block, change, np.maximum(span * 0.164, np.abs(change)))
        # 斜上桥处即使九个断面都合格，轮迹切过的小三角形仍可能陡起。
        # 共用桥头沿用地面的限制，其余桥跨同时约束中心线和两侧轮迹。
        if len(traces):
            gradients, slope, _ = derivatives(grid, matrix[-len(traces) :], traces)
            self.require(gradients, slope, np.maximum(0.191, abs(slope)))
        diff, run = neighbors(grid, positions, np.ones(n, bool))
        layerFloor = diff @ h
        self.prefer(diff, layerFloor, 0.39)
        self.require(diff, layerFloor, np.maximum(run * 0.182, abs(layerFloor)))
        for index in (0, 1, 2):
            nodes = ids[:, index, :]
            d0 = matrix[nodes[:, 1:-1].ravel()]
            jerk = (matrix[nodes[:, :-2].ravel()] + matrix[nodes[:, 2:].ravel()]) - 2 * d0
            self.prefer(jerk, jerk @ h, (4.5 if index == 0 else 1.65))
        goal = np.minimum(6.76, np.maximum(0, (self.dist - 7.0) * 0.063))
        self.prefer(self.identity, -goal, 0.042)

    def controls(self, contact):
        block = self.matrix[self.cuts[contact]]
        return np.unique(block.indices[block.data > 1.0e-7])

    def height_order(self, p):
        idx = self.rows[self.index.nearest(sh.Point(p))]
        if self.network.way[idx] < 0:
            return 0
        tags = self.network.osm.tags[self.network.way[idx]]
        return match_grade(tags.get("layer", 1 if self.network.bridge[idx] else 0))


def clusters(points):
    if not len(points):
        return
    nearby = cKDTree(points).query_pairs(6.21, output_type="ndarray")
    adjacency = coo_matrix((np.ones(len(nearby)), nearby.T), shape=(len(points), len(points)))
    count, labels = connected_components(adjacency, directed=False)
    for i in range(count):
        yield np.flatnonzero(labels == i)


def solve(system, contacts):
    """交叉点需要完整净空；分流口、端面及同高路肩要共用每个控制点。"""
    starts = np.r_[0, np.cumsum([model.n for model in system])]
    n = starts[-1]
    lo = np.concatenate([m.lo for m in system])
    hi = np.concatenate([m.hi for m in system])
    if (hi < lo).any():
        return "track", None
    identity = eye(n, format="csr")
    ties = []
    gates = []
    partners = {}
    for i, first in enumerate(system):
        for j, second in enumerate(system[:i]):
            joint = np.intersect1d(first.nodes, second.nodes)
            if not len(joint):
                continue
            coords = first.network.nodes[joint]
            partners[i, j] = coords
            common, a, b = np.intersect1d(
                first.grid.ids, second.grid.ids, assume_unique=True, return_indices=True
            )
            take = cKDTree(coords).query(first.positions[a])[0] < 10.3
            if np.any(take):
                ties.append(identity[starts[i] + a[take]] - identity[starts[j] + b[take]])
    for link in contacts:
        topper = system[link.a]
        i = topper.controls(link)
        if link.b < 0:
            if link.b < -1:
                floor = link.prepared
                base = topper.h[topper.cuts[link]]
                gap = floor - base
                if np.max(abs(gap)) < 0.006:
                    hi[i + starts[link.a]] = 0.0
                    continue
                if np.min(gap) > 5.55:
                    block = topper.matrix[topper.cuts[link]]
                    rows, cols = block.nonzero()
                    np.minimum.at(hi, starts[link.a] + cols, gap[rows] - 5.47)
                    continue
                return "existing", None
            for ids in clusters(topper.positions[i]):
                I = i[ids] + starts[link.a]
                gates.append((identity[I], len(I) ** 0.5))
            continue
        lower = system[link.b]
        j = lower.controls(link)
        _, a, b = np.intersect1d(
            topper.grid.ids[i], lower.grid.ids[j], assume_unique=True, return_indices=True
        )
        if len(a) != len(i) or len(b) != len(j):
            raise ArithmeticError("分层地形网格不一致")
        for ids in clusters(topper.positions[i[a]]):
            I = i[a[ids]]
            J = j[b[ids]]
            xy = topper.positions[I].mean(axis=0)
            step = topper.height_order(xy) - lower.height_order(xy)
            if (link.a, link.b) in partners:
                if cKDTree(partners[link.a, link.b]).query(topper.positions[I])[0].min() < 10.5:
                    step = 0
            diff = identity[I + starts[link.a]] - identity[J + starts[link.b]]
            if step == 0:
                ties.append(diff)
            else:
                gates.append((diff if step > 0 else -diff, 2.1 * len(I) ** 0.5))
    hard = block_diag([vstack([m for m, b in model.hard]) for model in system], format="csr")
    rhs = np.concatenate([b for model in system for m, b in model.hard])
    if ties:
        equal = vstack(ties, format="csr")
        hard = vstack([hard, equal, -equal], format="csr")
        rhs = np.r_[rhs, np.zeros(equal.shape[0] * 2)]
    if gates:
        # 每个相交区域只有两种选择。共面就取相同标高，分层则至少相差 5.7 米。
        # 所有相交网格共享一个选择，防止只在中心线抬升、两侧还在穿插。
        count = len(gates)
        weights = np.asarray([cost for _, cost in gates])
        g = vstack([mat for mat, _ in gates], format="csr")
        columns = np.repeat(np.arange(count), [mat.shape[0] for mat, cost in gates])
        options = csr_matrix(
            (np.ones(len(columns)), (np.arange(len(columns)), columns)), shape=(len(columns), count)
        )
        f = vstack(
            [
                hstack((hard, csr_matrix((len(rhs), count)))),
                hstack((-g, options * 5.7)),
                hstack((g, -options * 42.0)),
            ],
            format="csr",
        )
        result = milp(
            np.r_[np.zeros(n), -weights],
            integrality=np.r_[np.zeros(n), np.ones(count)],
            bounds=Bounds(np.r_[lo, np.zeros(count)], np.r_[hi, np.ones(count)]),
            constraints=LinearConstraint(f, ub=np.r_[rhs, np.zeros(len(columns) * 2)]),
            options={"time_limit": 12.0},
        )
        if not result.success:
            raise ArithmeticError(result.message)
        enabled = result.x[n:][columns] > 0.5
        hard = vstack([hard, -g, g[~enabled]], format="csr")
        rhs = np.r_[rhs, -np.where(enabled, 5.7, 0.0), np.zeros(np.sum(~enabled))]
    # 锁定分层结果，再联合求各桥面高度。目标函数使用稀疏二次型，
    # 让相邻控制点的坡度连续，而非将坡差全都留在桥的两端。
    soft = block_diag([vstack([m for m, b, w in model.soft]) for model in system], format="csr")
    cost = np.concatenate([w for model in system for m, b, w in model.soft])
    targets = np.concatenate([b for model in system for m, b, w in model.soft])
    penalty = soft.multiply(cost[:, None])
    Q = triu(penalty.T @ soft, format="csc")
    q = penalty.T @ targets
    A = vstack([hard, identity, -identity], format="csc")
    b = np.r_[rhs, hi, -lo]
    settings = cl.DefaultSettings()
    settings.verbose = False
    settings.max_threads = 1
    settings.tol_gap_abs = 1.0e-7
    settings.tol_gap_rel = 1.0e-7
    settings.tol_feas = 1.0e-8
    sol = cl.DefaultSolver(Q, q, A, b, [cl.NonnegativeConeT(len(b))], settings).solve()
    x = np.asarray(sol.x)
    if np.max(A @ x - b) > 0.0001 or str(sol.status) not in ("Solved", "AlmostSolved"):
        return "numeric:" + str(sol.status), None
    return "ok", np.split(np.rint(x * 100).astype(np.int32), starts[1:-1])


def process(site, no, ways, extra=0):
    network = StationWays(site, ways)
    network.point = no
    # 牛角沱和大连火车站有专用站房及既有桥面，延长引道会重新侵入站体；
    # 通世泰在靠轨道的一端提前接地。
    entries = pick(network, {493: 0, 436: 0, 9: 23}.get(no, extra))
    if no == 496:
        yuanjiagang_crossing(network, entries)
    if no == 538:
        for c in entries:
            complete(network, c)
    candidates = split_levels(network, entries)
    if not candidates:
        return []
    network.locks = network.junctions(np.concatenate([c["rows"] for c in candidates]))
    plans = network.plans or [dict(name="地面街道", surfaces={})]
    tiles = level_tiles(site, plans[0])
    control = next(
        (t for t in site["tiles"].values() if "stationPaving" in t),
        next(iter(site["tiles"].values())),
    )
    existing = len(plans)
    control["stationPaving"] = plans + [plan_for(network, c) for c in candidates]
    # 七贤东路在海事大学和万达广场两站的同一段并行。受道路间距限制，
    # 单行匝道和双车道辅路分配 3.13、5.82 米净宽，原始中心线不动。
    if no in (457, 458):
        for j in np.flatnonzero(network.road):
            if network.way[j] < 0:
                continue
            way = network.osm.ids[network.way[j]]
            w = {1271228275: 3.13, 1271228277: 3.13, 1271228278: 3.13, 412955645: 5.82}.get(way)
            if w is None:
                continue
            k, m = network.pairs[j]
            n = next((k + existing for k, c in enumerate(candidates) if j in c["rows"]), 0)
            control["stationPaving"][n].setdefault("widths", {}).setdefault(k, {})[m] = w
    mesh = get_mesh(site, dense=True)
    ground = [Surface(raw) for raw in mesh["groups"][:existing]]
    ground.extend(Plate(deck, "deck") for deck in independent(site, mesh))
    upper = [Surface(raw) for raw in mesh["groups"][existing:]]
    contacts = []
    for i, top in enumerate(upper):
        for j, layer in [(-1 - k, g) for k, g in enumerate(ground)] + list(enumerate(upper[:i])):
            c = Contacts(i, j, top, layer)
            if c.xy is not None:
                if j < -1:
                    if -1 - j >= existing:
                        raise ArithmeticError(f"{no} 新桥和既有独立桥面相交")
                    target = Grid(level_tiles(site, plans[-1 - j]))
                    c.prepared = target.observe(c.xy)[0]
                contacts.append(c)
    system = [
        DeckFit(tiles, network, c, upper[j], contacts, j, mesh["tracks"])
        for j, c in enumerate(candidates)
    ]
    status, delta = solve(system, contacts)
    if status != "ok":
        raise ArithmeticError(f"{no} 桥面拟合失败 {status}")
    summary = []
    applied = []
    for j, candidate in enumerate(candidates):
        model = system[j]
        peak = float(np.max(delta[j])) * 0.01
        # 即使接坡只有几厘米，也必须保留其与相邻分流口一起求出的标高。
        # 完全没有高差的路段仍共用原地面，不对微小接坡额外架设支柱。
        if peak > 0:
            plan = control["stationPaving"][existing + j]
            plan["surfaces"] = area_overlay(plans[0], model.grid, delta[j])
            applied.append(normalized(plan))
        summary.append(
            dict(
                name=candidate["name"],
                rows=len(candidate["rows"]),
                sources=candidate["ways"],
                height=round(peak, 2),
                separate=peak > 0,
            )
        )
    control["stationPaving"] = plans + applied
    if len(plans) == 1 and not plans[0]["surfaces"] and not applied:
        del control["stationPaving"]
    return summary


def main():
    parser = ArgumentParser()
    parser.add_argument("base", type=Path)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("only", type=int, nargs="*")
    args = parser.parse_args()
    base = read(args.base / "base.json")
    groups = defaultdict(list)
    for no in args.only or sorted(map(int, base)):
        file_name = args.base / "places" / f"{no}.gz"
        line = read(file_name)["rail"]["line"]
        groups[line[:2]].append((no, file_name))
    dest = args.output / "places"
    dest.mkdir(parents=True, exist_ok=False)
    results = {}
    endpoints = {}
    for city, items in groups.items():
        ways = Ways(args.source, city)
        survey = EndSurvey(ways)
        for no, file_name in items:
            site = read(file_name)
            terminals = survey.connect(site)
            terminals["destinations"] = survey.destinations(site)
            endpoints[no] = terminals
            layers = process(site, no, ways, 65.0)
            if not layers and not terminals["segments"] and not terminals["destinations"]:
                continue
            results[no] = layers
            active = [row for row in layers if row["separate"]]
            if active or terminals["segments"] or terminals["destinations"]:
                save(dest / file_name.name, site)
            print(
                no,
                base[str(no)]["station"],
                len(active),
                sum(row["rows"] for row in active),
                flush=True,
            )
    emit(args.output, "spans", results)
    emit(args.output, "terminals", endpoints)


if __name__ == "__main__":
    main()
