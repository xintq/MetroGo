"""从页面同款几何重建站区净空。核查单精度上传后的路面、桥板、护栏和洞口。"""

from argparse import ArgumentParser
from collections import defaultdict
from pathlib import Path

import numpy as np
import shapely as sh

from station_build import stations, emit
from station_clearance import independent
from station_finish import get_mesh
from station_furniture import level_tiles
from station_railcheck import tram_lines
from survey import elevations, read
from streets import norm
from surfaces import compare, oriented
from continuity import clips, sweep, continuous
from obstacles import clear_fronts, roadsides
from solids import vertical_range
from wall_checks import check_walls


def triangles(data):
    v = np.asarray(data["coords"]).reshape(-1, 3)
    f = np.asarray(data["triangles"], int).reshape(-1, 3)
    return v[f]


def motor_faces(site, mesh):
    """机动车铺装包括独立桥和洞口引道，去掉纯步行道。"""
    road = [triangles(g)[np.asarray(g["classes"]) >= 0] for g in mesh["groups"]]
    road.extend(independent(site, mesh))
    road.extend(triangles(g) for g in mesh["ramps"])
    return np.vstack(road)


class Drawing:
    def __init__(self, triangles):
        self.faces = triangles.astype(np.float32).astype(float)
        self.faces = self.faces[oriented(self.faces) > 1.0e-8]
        self.lo = self.faces.min(axis=1)
        self.hi = self.faces.max(axis=1)
        self.index = sh.STRtree(sh.box(self.lo[:, 0], self.lo[:, 2], self.hi[:, 0], self.hi[:, 2]))

    def extent(self):
        return self.index


def scenery(api, no, site, mesh):
    # 楼间的通道可以穿进建筑，不能拿它来切除住宅。只对机动车铺装和实物桥面退让。
    pavement = [motor_faces(site, mesh)]
    base = mesh["groups"][0]
    pavement.append(triangles(base)[np.asarray(base["classes"]) == -3])
    # 车行道和地面轨槽共面。另把升起的站台、路堤和电车桥面交给沿街楼脚及树干避让。
    pavement.extend(triangles(g) for g in mesh["tramPlates"] if "classes" in g)
    traffic = Drawing(np.vstack(pavement))
    details = {}
    buildings = clear_fronts(mesh["footprints"], str(no), traffic, traffic.index, details)
    trees = roadsides(api, str(no), site["tiles"], traffic, traffic.index, details)
    return details, dict(lots=buildings, trees=trees)


def paths(site, plans):
    assigned = {
        (key, i): level
        for level, p in enumerate(plans)
        for key, rows in p.get("rows", {}).items()
        for i in rows
    }
    lines = defaultdict(list)
    for k, tile in site["tiles"].items():
        skip = set(tile.get("stationDeckLinks", ()))
        for road in tile.get("stationDecks", []):
            if (k, road["rows"][0]) not in assigned:
                skip.update(road["rows"])
        for j, r in enumerate(tile["r"]):
            if j in skip or not r[7]:
                continue
            length = np.hypot(r[1] - r[4], r[3] - r[6])
            if length < 0.1:
                continue
            layer = assigned.get((k, j), 0)
            row = r[:8]
            if plans:
                widths = plans[layer].get("widths", {}).get(k, {})
                row[0] = widths.get(str(j), widths.get(j, row[0]))
            lines[layer].append((k, j, row))
    return lines


def crop(view, route):
    n = len(route)
    levels = elevations(view, route.reshape(-1, 2)).reshape(n, 2) + 0.12
    clipped = np.zeros(n)
    if np.isfinite(levels).all():
        return levels, clipped
    bounds = sh.union_all(
        [sh.Polygon(np.asarray(t["c"]).reshape(4, 2)[[0, 1, 3, 2]]) for t in view.values()]
    )
    # 只裁掉站区外边界以外的里程。内部地块缺口、近景缺图都属于错误。
    for j in np.flatnonzero(~np.isfinite(levels).all(axis=1)):
        line = sh.LineString(route[j])
        segment = sh.intersection(line, bounds)
        if segment.geom_type != "LineString" or line.distance(sh.Point(0, 0)) < 570:
            raise ValueError(f"路面越过站区内部 {route[j].tolist()}")
        clipped[j] = line.length - segment.length
        if segment.is_empty:
            levels[j] = np.nan
            continue
        route[j] = sh.get_coordinates(segment)[[0, -1]]
        a, b = route[j].copy()
        route[j, 0] += (b - a) * 0.000001
        route[j, 1] -= (b - a) * 0.000001
        levels[j] = elevations(view, route[j]) + 0.12
        if not np.isfinite(levels[j]).all():
            raise ValueError("边界测点仍在站区外")
    return levels, clipped


def inspect_lines(site, plans, pavement):
    faults = []
    count = 0
    peak = np.zeros(3)
    partial = []
    steep_samples = []
    steep_count = 0
    contacts = []
    intervals = 0
    for layer, group in paths(site, plans).items():
        road = np.array([r[2] for r in group])
        display = level_tiles(site, plans[layer]) if plans else site["tiles"]
        a, b = road[:, [1, 3]], road[:, [4, 6]]
        offset = (b - a)[:, [1, 0]] * [-1.0, 1.0] * (road[:, 0] / norm(b - a))[:, None]
        for lateral in [0, 0.28, -0.28]:
            xz = np.stack([a + offset * lateral, b + offset * lateral], axis=1)
            y, beyond = crop(display, xz)
            present = np.isfinite(y).all(axis=1)
            for k in np.flatnonzero(beyond > 1.0e-6):
                partial.append(
                    [*group[k][:2], lateral, round(float(beyond[k]), 6), bool(present[k])]
                )
            rows = np.flatnonzero(present)
            if not len(rows):
                continue
            xz, y = xz[rows], y[rows]
            length = norm(xz[:, 1] - xz[:, 0])
            xyz = np.stack([xz[:, :, 0], y, xz[:, :, 1]], axis=2)
            i, j = pavement.index.query(sh.linestrings(xz))
            pieces = clips(xyz, pavement.faces, i, j)
            keep = np.flatnonzero(pieces[:, 0] <= 1.0)
            order = keep[np.lexsort((pieces[keep, 0], i[keep]))]
            result = sweep(pieces[order], i[order], length)
            intervals += len(order)
            count += len(result)
            peak = np.maximum(peak, np.max(result[:, 2:], axis=0))
            if lateral == 0:
                # 在三岔口、连续匝道和分层桥头，各路段内没有台阶仍可能在端点掉一级。
                # 使用原始公共点的水平坐标和单精度路面实际进入、离开该点时的高度。
                contacts.append(np.column_stack([xz.reshape(-1, 2), result[:, :2].ravel()]))
            steep = np.flatnonzero(result[:, 4] > 0.20)
            steep_count += len(steep)
            for k in steep[np.argsort(-result[steep, 4])[:3]]:
                steep_samples.append(
                    [round(float(result[k, 4]), 6), layer, *group[rows[k]][:2], lateral]
                )
            for k in np.flatnonzero((result[:, 2] > 0.006) | (result[:, 3] > 0.016)):
                faults.append(
                    [
                        layer,
                        *group[rows[k]][:2],
                        lateral,
                        *result[k, 2:4].round(6).tolist(),
                        *xz[k].ravel().round(2).tolist(),
                    ]
                )
    joined = 0
    max_joint_step = 0.0
    if contacts:
        measured = np.vstack(contacts)
        measured = measured[np.isfinite(measured[:, 2])]
        nodes, idx, degree = np.unique(
            measured[:, :2], axis=0, return_inverse=True, return_counts=True
        )
        high, low = np.full(len(nodes), -np.inf), np.full(len(nodes), np.inf)
        np.maximum.at(high, idx, measured[:, 2])
        np.minimum.at(low, idx, measured[:, 2])
        joined = int((degree > 1).sum())
        max_joint_step = float((high - low).max(initial=0.0))
        for i in np.flatnonzero(high - low > 0.016):
            faults.append(["公共路口", *nodes[i].tolist(), round(float(high[i] - low[i]), 6)])
    return dict(
        lines=count,
        intervals=intervals,
        roadJoints=joined,
        maximumJointStep=round(max_joint_step, 6),
        maximumGap=round(float(peak[0]), 6),
        maximumStep=round(float(peak[1]), 6),
        surfacePeak=round(float(peak[2]), 6),
        steepSections=steep_count,
        steepSamples=sorted(steep_samples, reverse=True)[:6],
        endsAtMapBorder=partial,
        interruptions=len(faults),
        samples=faults[:15],
    )


def hits(left, right, low, high):
    i, j = right.index.query(left.index.geometries)
    area, first, last = compare(left.faces, right.faces, i, j)
    close = np.flatnonzero((area > 0.00008) & (first < high) & (last > low))
    points = []
    for k in close[np.argsort(-area[close])[:3]]:
        xyz = left.faces[i[k]].mean(axis=0)
        points.append(np.r_[xyz, area[k], first[k], last[k]].round(6).tolist())
    return len(close), points


def obstructions(parts, street, clearance=4.2):
    """以实际实例的变换矩阵量工作净空。同一构件压到多个三角面只计一处。"""
    blocked = []
    members = np.asarray(parts)
    if not len(members):
        return []
    for kind in (2, 3, 4):
        forms = members[members[:, 0] == kind, 1:].reshape(-1, 4, 4)
        if not len(forms):
            continue
        retired = set()
        for i, j, below, above, area in vertical_range(forms, kind, street, clearance):
            if i in retired:
                continue
            retired.add(i)
            dimensions = np.linalg.norm(forms[i, :3, :3], axis=1)
            center = street.faces[j].mean(axis=0)
            blocked.append(
                np.r_[kind, forms[i, 3, :3], dimensions, below, above, area, center]
                .round(5)
                .tolist()
            )
    return blocked


def walk_checks(site, mesh, plans):
    """单独查新接道，不能用前面的机动车道路面填补中间缺段。"""
    paths = [link for t in site["tiles"].values() for link in t.get("walkAccess", [])]
    if not paths:
        return {}
    base = mesh["groups"][0]
    vertices = triangles(base)
    added = np.asarray(base["classes"]) == -3
    walk = Drawing(vertices[added])
    count, samples = hits(walk, Drawing(vertices[~added]), -0.02, 0.02)
    obstacles = obstructions(mesh["railwork"] + mesh["streetside"], walk, 2.45)
    road = level_tiles(site, plans[0]) if plans else site["tiles"]
    segments, owners, local = [], [], []
    for k, link in enumerate(paths):
        centers = np.asarray(link["center"]).reshape(-1, 2)
        for a, b in zip(centers, centers[1:]):
            stops = np.linspace(a, b, 2 + int(np.linalg.norm(b - a) / 8.0))
            segments.extend(zip(stops, stops[1:]))
        local.extend(range(len(segments) - len(owners)))
        owners.extend([k] * (len(segments) - len(owners)))
    xy = np.asarray(segments)
    h = elevations(road, xy.reshape(-1, 2)).reshape(-1, 2)
    lines = np.stack([xy[:, :, 0], h + 0.12, xy[:, :, 1]], axis=2)
    report = continuous(
        lines, np.asarray(owners), np.asarray(local), walk, walk.index, max_grade=0.20
    )
    return dict(
        **report,
        surfaceFaces=len(walk.faces),
        overlap=count,
        conflicts=samples,
        objects=len(obstacles),
        details=obstacles[:3],
    )


def tram_clearance(site, mesh, motor):
    grooves = []
    conflicts = 0
    issues = []
    faces = 0
    for group in [*mesh["groups"], *mesh["tramPlates"]]:
        if "classes" in group:
            grooves.append(triangles(group)[np.asarray(group["classes"]) == 9])
    for part in mesh["tramPlates"]:
        deck = triangles(part)
        faces += len(deck)
        count, example = hits(Drawing(deck), motor, 0.045, 4.2)
        conflicts += count
        if count:
            issues.append([part["name"], example])
    test = tram_lines(site, mesh, Drawing(np.vstack(grooves)))
    return dict(**test, deckFaces=faces, hits=conflicts, collisions=issues)


def geometry(mesh, site):
    plans = next((t["stationPaving"] for t in site["tiles"].values() if "stationPaving" in t), [])
    groups = (
        [triangles(item) for item in mesh["groups"]]
        + independent(site, mesh)
        + [triangles(g) for g in mesh["ramps"]]
    )
    street = Drawing(np.vstack(groups))
    flow = inspect_lines(site, plans, street)
    walking = walk_checks(site, mesh, plans)
    if walking:
        flow["interruptions"] += sum(
            walking[k] for k in ("missing", "steps", "sharp", "overlap", "objects")
        )
    contacts = []
    conflicts = 0
    for level in range(1, len(groups)):
        count, out = hits(Drawing(groups[level]), Drawing(np.vstack(groups[:level])), -5.13, 5.13)
        conflicts += count
        if out:
            contacts.append([level, out])
    edge_count = 0
    edge_faults = 0
    edge_issues = []
    for k, g in enumerate(mesh["sides"]):
        face = triangles(g)
        count, out = hits(Drawing(face), street, 0.045, 4.2)
        edge_count += len(face)
        edge_faults += count
        if out:
            edge_issues.append([k, out])
    members = mesh["members"]
    blocked = obstructions(members, street)
    railway = mesh.get("railwork", [])
    surroundings = mesh.get("streetside", [])
    motor = Drawing(motor_faces(site, mesh))
    overhead = obstructions(railway, motor) if railway else []
    sidewalk = obstructions(surroundings, motor) if surroundings else []
    plates = 0
    for boundary in mesh.get("boundaries", []):
        triangles_3d = triangles(boundary)
        plates += len(triangles_3d)
        count, example = hits(Drawing(triangles_3d), motor, 0.045, 4.2)
        edge_faults += count
        if count:
            edge_issues.append([boundary["name"], example])
    trams = {}
    # Drawing 会跳过投影为线的三角形。对每一片原始侧墙和桥板再按三维车道单独裁切。
    wall_pairs = 0
    wall_faces = 0
    wall_faults = 0
    for collection in ("sides", "boundaries", "tramPlates"):
        for index, part in enumerate(mesh.get(collection, [])):
            walls = triangles(part).astype(np.float32).astype(float)
            tests, source, target, limits = check_walls(walls, motor)
            wall_pairs += tests
            wall_faces += len(walls)
            wall_faults += len(source)
            if len(source):
                edge_issues.append(
                    [collection, index, int(source[0]), int(target[0]), limits[0].tolist()]
                )
    edge_faults += wall_faults
    if railway and any(t.get("stationTrams") for t in site["tiles"].values()):
        trams = tram_clearance(site, mesh, motor)
        conflicts += trams["hits"]
        flow["interruptions"] += trams["steps"] + trams["missing"] + trams["sharp"]
    return dict(
        **flow,
        walking=walking,
        roadFaces=sum(len(f) for f in groups),
        layers=len(groups),
        crossings=conflicts,
        layerIssues=contacts,
        edgeFaces=edge_count,
        wallFaces=wall_faces,
        wallPairs=wall_pairs,
        wallConflicts=wall_faults,
        edgeConflicts=edge_faults,
        edges=edge_issues[:5],
        objects=len(members),
        intrusions=len(blocked),
        members=blocked[:10],
        railObjects=len(railway),
        railConflicts=len(overhead),
        railway=overhead[:12],
        outsideSurfaces=plates,
        streetObjects=len(surroundings),
        streetConflicts=len(sidewalk),
        streetIssues=sidewalk[:12],
        trams=trams,
    )


def main():
    parser = ArgumentParser()
    parser.add_argument("api", type=Path)
    parser.add_argument("plans", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("only", type=int, nargs="*")
    parser.add_argument("--railwork", action="store_true", help="另测双线轨道、站台和站房")
    parser.add_argument("--scenery", action="store_true", help="按实际铺装复核临街楼脚、树干及站口")
    args = parser.parse_args()
    codes = stations(args.api)
    args.output.mkdir(parents=True, exist_ok=False)
    problems = []
    results = {}
    for no in args.only or sorted(codes):
        site = read(args.plans / f"{no}.gz")
        mesh = get_mesh(
            site, models=True, railwork=args.railwork or args.scenery, plots=args.scenery
        )
        report = geometry(mesh, site)
        if args.scenery:
            if len(site.get("exits", [])) != len(site.get("streetEntries", [])):
                raise ValueError(f"{no} 出入口模型未检测")
            if site["rail"]["line"] in ("dl201", "dl202") and not report["trams"]:
                raise ValueError(f"{no} 未生成电车嵌轨路面")
            changes, plots = scenery(args.api, no, site, mesh)
            report["scenery"] = plots
            report["sceneryConflicts"] = len(changes)
        results[no] = dict(station=codes[no], **report)
        emit(args.output, str(no), results[no])
        flags = [
            report[k]
            for k in [
                "interruptions",
                "steepSections",
                "crossings",
                "edgeConflicts",
                "intrusions",
                "railConflicts",
                "streetConflicts",
            ]
        ]
        if args.scenery:
            flags.append(report["sceneryConflicts"])
        print(no, codes[no], report["lines"], report["roadFaces"], "问题", *flags, flush=True)
        if any(flags):
            problems.append(no)
    emit(args.output, "stations", results)
    if problems:
        raise AssertionError(f"站区道路需复查 {problems}")


if __name__ == "__main__":
    main()
