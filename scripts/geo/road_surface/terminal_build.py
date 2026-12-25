"""导出电车终点外的接线路面、路肩和两股车流。输出始终写入独立候选目录。"""

from argparse import ArgumentParser
from pathlib import Path
import numpy as np
import orjson
import shapely as sh
from scipy.spatial import cKDTree

from end_grounds import Surface
from obstacles import plants
from streets import StreetMap
from surfaces import compare, oriented
from survey import read, save
from terminal_mesh import outline, fit
from terminal_profiles import environment, MOTOR


def mm(values):
    return np.rint(values * 1000).astype(np.int32).ravel().tolist()


def road_level(pavement, link, points):
    return np.fmax(pavement.level(points), link.level(points))


def driving_lane(terminal, pavement, link, local):
    """以实绘路面抬升四轮。取左右轮迹的横坡，使转弯时车身随横断面侧倾。"""
    xy = terminal.xy(local)
    tangent = np.gradient(xy, axis=0)
    right = tangent[:, [1, 0]] * [-1.0, 1.0]
    right /= np.linalg.norm(right, axis=1)[:, None]
    probes = xy[:, None] + right[:, None] * np.array([-0.88, 0.0, 0.88])[None, :, None]
    height = road_level(pavement, link, probes.reshape(-1, 2)).reshape(len(xy), -1)
    height[0] = terminal.y
    if not np.all(np.isfinite(height)):
        raise ArithmeticError(f"{terminal.key} 接线与车道之间缺面")
    bank = np.arctan2(height[:, 2] - height[:, 0], 1.76)
    center = (height[:, 0] + height[:, 2]) * 0.5
    output = np.column_stack([xy[:, 0], center, xy[:, 1], bank])
    return mm(output), output


def lane_coordinates(terminal, points, layouts):
    """顶点到左右车道的有向距离。标线在同一片沥青上着色，不再叠放白色薄片。"""
    cross = []
    along = []
    for side in (-1, 1):
        samples = terminal.xy(layouts[side])
        curve = sh.LineString(samples)
        station = sh.line_locate_point(curve, sh.points(points))
        along.append(station)
        location = sh.get_coordinates(sh.line_interpolate_point(curve, station))
        before = sh.get_coordinates(sh.line_interpolate_point(curve, np.maximum(0, station - 0.3)))
        after = sh.get_coordinates(sh.line_interpolate_point(curve, station + 0.3))
        right = (after - before)[:, [1, 0]] * [-1.0, 1.0]
        right /= np.linalg.norm(right, axis=1)[:, None]
        cross.append(np.sum((points - location) * right, axis=1))
    # 分岔后以距离较近的车道为准。先收标线，留出和原路交会的无标线区域。
    station = np.where(np.abs(cross[0]) < np.abs(cross[1]), along[0], along[1])
    fade = np.clip((terminal.length - station - 4.0) / 8.0, 0.0, 1.0)
    return mm(np.column_stack((*cross, fade)))


def profile_mesh(terminal, pavement, shape, gates):
    vertices, indices = fit(terminal, pavement, shape, gates)
    # 接缝两侧都转成浏览器实际使用的单精度。正常观察方向必须看到正面。
    vertices = (np.rint(vertices * 1000) * 0.001).astype(np.float32).astype(float)
    geometry = vertices[indices]
    normals = np.cross(geometry[:, 1] - geometry[:, 0], geometry[:, 2] - geometry[:, 0])
    if np.min(np.abs(normals[:, 1])) < 1.0e-7:
        raise ArithmeticError(f"{terminal.key} 有退化三角形")
    grades = np.linalg.norm(normals[:, [0, 2]], axis=1) / np.abs(normals[:, 1])
    if np.max(grades) > 0.16:
        raise ArithmeticError(f"{terminal.key} 接线局部坡度过大")
    invert = normals[:, 1] < 0
    indices[invert] = indices[invert, ::-1]
    oriented(geometry)
    link = Surface(geometry)
    ring = sh.union_all(link.index.geometries)
    if not ring.is_valid or ring.geom_type != "Polygon" or len(ring.interiors):
        raise ArithmeticError(f"{terminal.key} 接线存在缺口")
    if len(terminal.houses.query(ring, predicate="dwithin", distance=0.24)):
        raise ArithmeticError(f"{terminal.key} 接线压入楼脚")
    clearances = {}
    for name, base, limit in (("asphalt", pavement, 0.007), ("terrain", terminal.ground, 0.051)):
        i, j = base.index.query(link.index.geometries)
        area, low, high = compare(geometry, base.faces, i, j)
        active = area > 1e-7
        minimum = low[active].min()
        if minimum < limit:
            raise ArithmeticError(f"{terminal.key} 与 {name} 的最小高差 {minimum}")
        clearances[name] = round(float(minimum), 5)
    # 只有外轮廓需要封边，三角网的内侧和电车街入口共边不再画墙。
    segments = indices[:, [0, 1, 1, 2, 2, 0]].reshape(-1, 2)
    _, first, counts = np.unique(
        np.sort(segments, axis=1), axis=0, return_index=True, return_counts=True
    )
    boundary = segments[first[counts == 1]]
    local = terminal.uv(vertices[:, [0, 2]])
    join = abs(local[:, 0] - terminal.start) < 0.003
    sides = boundary[~join[boundary].all(axis=1)]
    ground = terminal.ground.level(vertices[:, [0, 2]])
    depth = np.maximum(0.19, vertices[:, 1] - ground + 0.16)
    if not np.all(np.isfinite(depth)):
        raise ArithmeticError(f"{terminal.key} 缺少路基")
    skirt = np.column_stack((sides, np.rint(depth[sides] * 1000))).astype(int)
    # 只有向绿地、土坡的一侧立起路缘。靠原车道、人行道的开口维持齐平。
    edges = sh.linestrings(vertices[sides][:, :, [0, 2]])
    clear = np.ones(len(edges), bool)
    near, _ = pavement.index.query(edges, predicate="dwithin", distance=0.28)
    clear[near] = False
    clear &= np.min(local[sides, 0], axis=1) > terminal.start + 1.0
    curbs = sides[clear]
    edge_dist = sh.distance(sh.points(local), shape.boundary)
    data = dict(
        vertices=mm(vertices),
        faces=indices.ravel().tolist(),
        sides=skirt.ravel().tolist(),
        edge=mm(edge_dist),
        curbs=curbs.ravel().tolist(),
        step=0.5,
    )
    stats = dict(
        area=round(ring.area, 2),
        faces=len(indices),
        grade=round(float(grades.max()), 6),
        clearance=clearances,
        curbs=len(curbs),
    )
    return data, link, ring, stats


def profile(terminal, pavement):
    shape, gates, layouts = outline(terminal)
    data, surface, road, stats = profile_mesh(terminal, pavement, shape, gates)
    points = np.asarray(data["vertices"]).reshape(-1, 3)[:, [0, 2]] * 0.001
    data["guides"] = lane_coordinates(terminal, points, layouts)
    checks = []
    lanes = []
    lines = []
    for side in (-1, 1):
        packed, actual = driving_lane(terminal, pavement, surface, layouts[side])
        lanes.append(packed)
        coords = actual[:, [0, 2]]
        checks.append(coords)
        lines.append(sh.LineString(coords))
        if (
            np.linalg.norm(
                actual[0, [0, 2]] - terminal.xy(np.array([terminal.start, side * MOTOR]))
            )
            > 0.002
        ):
            raise ArithmeticError(f"{terminal.key} 起始车道与站前路面不齐")
    closest = float(cKDTree(checks[0]).query(checks[1])[0].min())
    if closest < 3.0:
        raise ArithmeticError(f"{terminal.key} 上下行车道间距不足")
    stats["laneSpacing"] = round(closest, 3)
    data["lanes"] = lanes
    return data, stats, road, lines


def setbacks(api, root, line, regions, lanes, plan):
    """普通公路已在原地照常绘制。只收回伸入接线的路缘压顶和挡在轮迹前的树木。"""
    net = StreetMap(api, root / "source", line)
    for label, site in plan.get("sites", {}).items():
        net.tiles[label]["streetSites"] = site
    roads = sh.union_all(regions)
    safe = sh.union_all([curve.buffer(1.27) for curve in lanes])
    space = sh.union_all([roads, safe])
    trees = 0
    for label, kind, ids, arr in plants(api, line, net.tiles):
        near = sh.dwithin(sh.points(arr[:, [0, 2]]), space, 0.42)
        if not near.any():
            continue
        targets = plan.setdefault("sites", {}).setdefault(label, {}).setdefault("trees", {})
        targets[kind] = sorted(set(targets.get(kind, [])).union(ids[near].tolist()))
        trees += int(near.sum())
    sh.prepare(space)
    count = 0
    for sheet in plan["tiles"].values():
        sides = np.asarray(sheet["sides"], int).reshape(-1, 5)
        ids = np.flatnonzero((sides[:, 4] & 3) == 0)
        if not len(ids):
            continue
        points = np.asarray(sheet["points"]).reshape(-1, 7)[:, [0, 2]] / 256
        margins = sh.linestrings(points[sides[ids, :2]])
        cuts = ids[sh.dwithin(space, margins, 0.21)]
        for i in cuts:
            # 华乐广场的坡口接到有挡墙的高路堤。保留承重立面，把护栏端帽移至下一段。
            sides[i, 4] = 2
            count += 1
        if len(cuts):
            endpoints = np.unique(sides[cuts, :2])
            raised = np.flatnonzero((sides[:, 4] & 5) != 0)
            for side, cap in ((0, 8), (1, 16)):
                hits = np.isin(sides[raised, side], endpoints)
                sides[raised[hits], 4] |= cap
            sheet["sides"] = sides.ravel().tolist()
    flags = np.asarray(plan["flags"])
    for side, bit, bank in [(0, 2, 64), (1, 4, 128)]:
        use = ((flags[net.start] & (1 | bit | bank | 16)) == 0) & ~net.bridge[net.start]
        starts = net.start[use]
        edges = sh.linestrings(net.rim[np.column_stack((starts, starts + 1)), side])
        for node in starts[sh.dwithin(space, edges, 0.31)]:
            plan["flags"][node] |= bit
            count += 1
    return dict(trees=trees, curbs=count)


def main():
    parser = ArgumentParser()
    for name in ("api", "root", "input", "output"):
        parser.add_argument(name, type=Path)
    parser.add_argument("lines", nargs="*")
    args = parser.parse_args()
    args.output.mkdir(exist_ok=False)
    (args.output / "paving").mkdir()
    source = read(args.root / "source/tram-sections.json")
    results = {}
    report = {}
    for line in args.lines or ["dl201", "dl202"]:
        entries = []
        curves = []
        for terminal, paving in environment(args.api, args.root, source, line):
            data, stats, shape, lanes = profile(terminal, paving)
            entries.append(shape)
            curves.extend(lanes)
            results[terminal.key] = data
            report[terminal.key] = stats
            print(terminal.key, stats, flush=True)
        plan = read(args.input / (line + ".gz"))
        adjusted = setbacks(args.api, args.root, line, entries, curves, plan)
        report[line] = adjusted
        print(line, adjusted, flush=True)
        save(args.output / "paving" / (line + ".gz"), plan)
    (args.output / "tram-terminals.json").write_bytes(orjson.dumps(results) + b"\n")
    (args.output / "terminal-joins.json").write_bytes(
        orjson.dumps(report, option=orjson.OPT_INDENT_2) + b"\n"
    )


if __name__ == "__main__":
    main()
