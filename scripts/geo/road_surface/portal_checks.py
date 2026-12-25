"""独立验收逐街区下发的洞口地形。按显卡单精度检验路面、驾驶空间、拱壳和外墙。"""

from argparse import ArgumentParser
from pathlib import Path

import numpy as np
import orjson
import shapely as sh

from bore_checks import fixtures
from bank_contacts import check_feet
from bank_profiles import mesh as bank_surface
from obstacles import polygons
from portal_mesh import MONORAILS
from portal_pack import plots_in_use
from site_banks import check_site_fill
from portal_supports import transforms
from rendered import FaceIndex, Rendered, intersect, rails
from riprap_checks import rock_mesh
from solids import vertical_range, unit_shape
from sources import read
from surfaces import compare, heights_at, oriented


def unpack(plan):
    """坐标为毫米，纵向纹理和相对高度为厘米。每个地块有独立的面索引。"""
    meshes = {name: [] for name in ("soil", "walls", "casing")}
    plants, boxes = [], []
    total = 0
    for tile, site in plan.get("sites", {}).items():
        layer = site.get("portalGround")
        if not layer:
            continue
        total += 1
        verges = layer.get("verges", [])
        for strip in verges:
            vertices, faces, trees = bank_surface(strip)
            triangles = vertices[faces]
            a, b, c = triangles.transpose(1, 0, 2)
            if np.any(np.cross(b - a, c - a)[:, 1] <= 1.0e-7):
                raise ValueError(f"{tile} 路堤面反向或退化")
            meshes["soil"].append(triangles)
            plants.extend(vertices[trees])
        data = np.asarray(layer["xyz"]).reshape(-1, 6)
        if (
            (not len(data) and not verges)
            or not np.isfinite(data).all()
            or np.any((data[:, 4] < 0) | (data[:, 4] > 100))
        ):
            raise ValueError(f"{tile} 洞口顶点无效")
        xyz = (data[:, :3] * 0.001).astype(np.float32).astype(float)
        for key in (*meshes, "plants"):
            indices = np.asarray(layer[key])
            if not len(indices):
                continue
            if indices.dtype.kind not in "ui" or indices.min() < 0 or indices.max() >= len(xyz):
                raise ValueError(f"{tile} {key} 的顶点索引无效")
            if key == "plants":
                plants.extend(xyz[indices])
            else:
                meshes[key].append(xyz[indices.reshape(-1, 3)])
        boxes.extend(layer.get("supports", []))
    groups = {
        name: np.vstack(rows) if rows else np.empty((0, 3, 3)) for name, rows in meshes.items()
    }
    supports = np.asarray(boxes).reshape(-1, 8)
    if (
        not np.isfinite(supports).all()
        or np.any(supports[:, 4:7] <= 0)
        or not np.isin(supports[:, 7], (0, 1, 2)).all()
    ):
        raise ValueError("跨路支座尺寸或样式无效")
    return total, groups, np.asarray(plants).reshape(-1, 3), supports


def arch_faces(tube, *, invert=None):
    """从双向断面重采样拱肩至拱顶。仰拱和拱顶共用投影，不能跨越相邻洞门。"""
    gap = np.diff(tube[:, 3])
    start = np.flatnonzero((tube[1:, 5] == tube[:-1, 5]) & (gap > 0) & (gap < 3))
    end = start + 1
    angle = np.arange(-11, 12) * np.pi / 22.0
    lateral = 3.08 * np.sin(angle)
    points = np.repeat(tube[:, None, :3], len(angle), axis=1)
    points[:, :, 1] += 2.86 + 3.076 * np.cos(angle) if invert is None else invert
    points[:, :, 0] += tube[:, 6:7] * lateral
    points[:, :, 2] += tube[:, 7:8] * lateral
    faces = np.stack(
        [
            points[start, :-1],
            points[end, :-1],
            points[start, 1:],
            points[start, 1:],
            points[end, :-1],
            points[end, 1:],
        ],
        axis=2,
    ).reshape(-1, 3, 3)
    return faces[oriented(faces) > 1.0e-8]


def street_in_tunnel(tube, paving, monorail, *, objects=None):
    """对同一段实际拱壳，分别检查路面以上 4.2 米的车行空间和道路构件。"""
    report = dict(tunnelTests=0, tunnel=0, fixtureTests=0, fixtures=0, fixtureSamples=[])
    # TrackClearance 按 268 米滑动窗口分上下行。范围多留 14 米用于离散采样和弯道。
    near = tube[tube[:, 4] <= 282]
    top = arch_faces(near)
    if not len(top):
        return report
    floor = arch_faces(near, invert=-1.84 if monorail else -0.52)
    if objects is not None:
        count, failed, samples = fixtures(objects, top, floor)
        report.update(fixtureTests=count, fixtures=failed, fixtureSamples=samples)
    i, j, area, below_roof, _ = intersect(top, paving)
    _, _, above_floor = compare(paving.faces, floor, j, i)
    conflicts = (area > 1.0e-5) & (below_roof < -0.008) & (above_floor > -4.2)
    report.update(tunnelTests=len(i), tunnel=int(conflicts.sum()))
    return report


def buildings(bank, plots, limits):
    """独立从楼基检索相交坡面，按交集上的高差判定，避免把邻近的坡峰计作埋墙。"""
    if not len(plots):
        return 0
    i, j = bank.tree.query(plots)
    test = (limits[i, 0] + 0.69 < bank.hi[j, 1]) & (limits[i, 1] > 0.01 + bank.lo[j, 1])
    i, j = i[test], j[test]
    overlap = sh.intersection(plots[i], sh.polygons(bank.faces[j][:, :, [0, 2]]))
    use = np.flatnonzero(sh.area(overlap) > 0.00001)
    xy, local = sh.get_coordinates(overlap[use], return_index=True)
    heights = heights_at(bank.faces[j[use[local]]], xy)
    above = np.full(len(use), -np.inf)
    below = np.full(len(use), np.inf)
    np.maximum.at(above, local, heights)
    np.minimum.at(below, local, heights)
    return int(np.sum((above > limits[i[use], 0] + 0.69) & (below < limits[i[use], 1] - 0.01)))


def walls_over_road(faces, traffic):
    """侧墙的水平投影有时严格为线。按投影端点插值检查竖面，不能按零面积放过。"""
    if not len(faces):
        return 0
    # 垂直面的两个顶点共用 X/Z。将各边投影到同层的沥青上，取上下极值。
    projected = faces[:, :, [0, 2]]
    edges = np.stack((projected, np.roll(projected, -1, axis=1)), axis=2).reshape(-1, 2, 2)
    span = edges[:, 1] - edges[:, 0]
    sq = np.sum(span * span, axis=1)
    used = np.flatnonzero(sq > 1.0e-8)
    segments = sh.linestrings(edges[used])
    i, j = traffic.tree.query(segments)
    owner = used[i] // 3
    use = (traffic.lo[j, 1] < faces[owner, :, 1].max(axis=1) - 0.01) & (
        traffic.hi[j, 1] > faces[owner, :, 1].min(axis=1) - 4.2
    )
    i, j = i[use], j[use]
    if not len(i):
        return 0
    cuts = sh.intersection(segments[i], sh.polygons(traffic.faces[j][:, :, [0, 2]]))
    keep = np.flatnonzero(sh.length(cuts) > 0.001)
    xy, k = sh.get_coordinates(cuts[keep], return_index=True)
    ids = used[i[keep[k]]]
    ref = j[keep[k]]
    t = np.sum((xy - edges[ids, 0]) * span[ids], axis=1) / sq[ids]
    a, b = faces[ids // 3, ids % 3, 1], faces[ids // 3, (ids + 1) % 3, 1]
    diff = a + (b - a) * t - heights_at(traffic.faces[ref], xy)
    # 按同一墙面与同一铺装三角形合并。只比较同一投影交点范围内的极值。
    _, pair = np.unique(np.column_stack([ids // 3, ref]), axis=0, return_inverse=True)
    count = int(pair.max(initial=-1)) + 1
    low, high = np.full(count, np.inf), np.full(count, -np.inf)
    np.minimum.at(low, pair, diff)
    np.maximum.at(high, pair, diff)
    return int(np.sum((high > 0.01) & (low < 4.2)))


def check(line, source, drawn, plans):
    plan = read(plans / (line + ".gz"))
    total, groups, plants, boxes = unpack(plan)
    report = dict(
        id=line,
        tiles=total,
        soil=len(groups["soil"]),
        walls=len(groups["walls"]),
        casing=len(groups["casing"]),
        plants=len(plants),
        supports=len(boxes),
        piers=int(np.sum(boxes[:, 7] == 0)),
        roadTests=0,
        railTests=0,
        roofTests=0,
        tunnelTests=0,
        tunnel=0,
        fixtureTests=0,
        fixtures=0,
        fixtureSamples=[],
        road=0,
        rail=0,
        roof=0,
        columns=0,
        buildings=0,
        roots=0,
        failures=0,
    )
    if line == "cqloop":
        report["riprap"] = rock_mesh(plan)
    if line in ("dl201", "dl202"):
        if report["walls"] or report["casing"] or report["supports"]:
            raise ValueError(f"{line} 电车街出现了地铁隧道结构")
        tube = np.empty((0, 8))
    else:
        tube = np.fromfile(source / (line + ".tunnels"), "<f8").reshape(-1, 8)
    if not len(tube) and not total:
        return report
    objects = drawn / (line + ".rendered")
    traffic = Rendered(objects)
    report["vergeFeet"] = check_feet(plan, drawn / (line + ".ground"), traffic)
    report["siteFill"] = check_site_fill(plan, drawn / (line + ".ground"), traffic)
    report.update(street_in_tunnel(tube, traffic, line in MONORAILS, objects=objects))
    if not total:
        report["failures"] = report["tunnel"] + report["fixtures"]
        return report
    mesh = np.vstack(list(groups.values()))
    use = oriented(mesh) > 1.0e-7
    bank = FaceIndex(mesh[use])
    columns = transforms(boxes)
    _, _, area, low, high = intersect(bank.faces, traffic)
    road = (area > 1.0e-5) & (low < -0.01) & (high > -4.20)
    report["roadTests"] = len(area)
    report["road"] = int(road.sum()) + walls_over_road(mesh[~use], traffic)
    report["columns"] = sum(1 for _ in vertical_range(columns, 2, traffic, 4.2))
    roots = sh.points(plants[:, [0, 2]])
    blocked = np.zeros(len(roots), bool)
    i, j = traffic.tree.query(roots, predicate="dwithin", distance=4.0)
    hit = sh.dwithin(roots[i], sh.polygons(traffic.faces[j][:, :, [0, 2]]), 4.0)
    blocked[i[hit]] = True
    del traffic
    sweep, meta = rails(source / (line + ".corridor"))
    i, _, area, low, high = intersect(sweep, bank)
    threshold = np.where(meta[i, 0] == 1, -1.83, -0.51)
    bad = (area > 1.0e-6) & (low < 5.94) & (high > threshold)
    report["railTests"] = len(area)
    report["rail"] = int(bad.sum())
    if len(sweep):
        track = FaceIndex(sweep)
        i, j = track.tree.query(roots, predicate="dwithin", distance=2.38)
        hit = sh.dwithin(roots[i], sh.polygons(sweep[j][:, :, [0, 2]]), 2.38)
        blocked[i[hit]] = True
        report["rail"] += sum(1 for _ in vertical_range(columns, 2, track, 5.94))
    shell = arch_faces(tube)
    _, _, area, low, high = intersect(shell, bank)
    report["roofTests"] = len(area)
    report["roof"] = int(np.sum((area > 1.0e-5) & (low < -0.005) & (high > -2.9)))
    entries = plots_in_use(read(source / (line + ".sites.gz")), plan)
    if entries:
        plots = polygons(entries)
        limits = np.asarray([h[3:5] for h in entries])
        report["buildings"] = buildings(bank, plots, limits)
        estates = sh.STRtree(plots)
        blocked[estates.query(roots, predicate="dwithin", distance=4.0)[0]] = True
        unit, _ = unit_shape(2)
        feet = unit[:4] @ columns[:, :3, :3] + columns[:, 3:4, :3]
        report["buildings"] += int(
            len(estates.query(sh.polygons(feet[:, :, [0, 2]]), predicate="intersects")[0])
        )
    report["roots"] = int(blocked.sum())
    report["failures"] = sum(
        report[name]
        for name in ("road", "rail", "roof", "tunnel", "fixtures", "columns", "buildings", "roots")
    )
    report["failures"] += sum(report["vergeFeet"][key] for key in ("uncovered", "exposed", "loose"))
    report["failures"] += report["siteFill"]["conflicts"]
    return report


if __name__ == "__main__":
    parser = ArgumentParser()
    for arg in ("source", "drawn", "plans", "reports"):
        parser.add_argument(arg, type=Path)
    parser.add_argument("lines", nargs="+")
    args = parser.parse_args()
    args.reports.mkdir()
    failures = 0
    for line in args.lines:
        result = check(line, args.source, args.drawn, args.plans)
        failures += result["failures"]
        (args.reports / (line + ".json")).write_bytes(orjson.dumps(result))
        print(
            line,
            "坡面",
            result["soil"],
            "支柱",
            result["piers"],
            "植被",
            result["plants"],
            "异常",
            result["failures"],
            {
                k: result[k]
                for k in (
                    "road",
                    "rail",
                    "roof",
                    "tunnel",
                    "fixtures",
                    "columns",
                    "buildings",
                    "roots",
                )
                if result[k]
            },
            flush=True,
        )
    if failures:
        raise SystemExit(f"发现 {failures} 处洞口地形问题，详见 {args.reports}")
