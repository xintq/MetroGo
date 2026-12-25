"""独立复核路端用地与实际道路、地形的落脚点和边界，不需要原始 OSM 包。"""

from argparse import ArgumentParser
from collections import Counter
from pathlib import Path

import numpy as np
import shapely as sh

from end_grounds import Surface, terrain_faces
from end_sites import XUEYUAN_PARKING, XUEYUAN_SERVICE
from obstacles import plants
from rendered import models
from station_build import stations, emit
from station_clearance import independent
from station_finish import get_mesh
from station_verify import triangles
from surfaces import compare, oriented
from survey import read


def geometry(patch):
    xyz = np.asarray(patch["vertices"]).reshape(-1, 3) * [1 / 256, 0.001, 1 / 256]
    xyz[:, 1] += 0.032
    xyz = xyz.astype(np.float32).astype(float)
    indices = np.asarray(patch["faces"]).reshape(-1, 3)
    faces = xyz[indices]
    # 先按 WebGL 的顶点顺序核对朝向。oriented 为平面求交换序后无法再发现背面。
    normals = np.cross(faces[:, 1] - faces[:, 0], faces[:, 2] - faces[:, 0])
    if np.any(normals[:, 1] < 0):
        raise ArithmeticError("路端场地或步道存在翻面")
    if np.any(oriented(faces) < 1.0e-8) or len(np.unique(xyz[:, [0, 2]], axis=0)) != len(xyz):
        raise ArithmeticError("场地存在退化面或重复边界")
    return xyz, indices, faces


def check_piece(patch, kind, streets, earth):
    terrace = patch.get("terrace", False)
    if terrace and (
        kind != "parking"
        or patch["way"] != XUEYUAN_PARKING
        or patch["street"] != XUEYUAN_SERVICE
        or not patch.get("plane")
        or not patch.get("rim")
    ):
        raise ArithmeticError("停车台地缺少支承或来源")
    follows_ground = kind == "parking" and not terrace
    xyz, indices, faces = geometry(patch)
    polygons = sh.polygons(faces[:, :, [0, 2]])
    union = sh.union_all(polygons)
    if sh.area(polygons).sum() - union.area > 0.0001:
        raise ArithmeticError("场地内部三角面叠放")
    if len(streets.index.query(union, predicate="dwithin", distance=0.01)):
        raise ArithmeticError("路端场地或步道侵入车道")
    samples = np.vstack([xyz, faces.mean(axis=1)])
    floor = earth.level(samples[:, [0, 2]])
    clearance = samples[:, 1] - floor
    if not np.all(np.isfinite(clearance)) or clearance.min() < 0.023 or clearance.max() > 2.59:
        raise ArithmeticError(f"用地穿过地表或过高 {clearance.min()} {clearance.max()}")
    if follows_ground and clearance.max() > 0.043:
        raise ArithmeticError("停车区没有贴合地表")
    # 窄小的凸起可能穿进斜面内部，三个顶点和面心仍在地表上方。
    # 在两个三角网的每个交叠多边形上核对高差极值和铺装的实际支承面积。
    rows, cells = earth.index.query(polygons)
    areas, low, high = compare(faces, earth.faces, rows, cells)
    coverage = np.bincount(rows, weights=areas, minlength=len(faces))
    if np.any(sh.area(polygons) - coverage > 1e-8):
        # 下层地形分块上传，单精度细格与粗格相接时会有亚毫米细缝。
        # 按净宽查漏，避免一条很长的细缝掩盖另一处短而宽的真正缺口。
        missing = sh.difference(union, sh.union_all(earth.index.geometries[np.unique(cells)]))
        if not missing.buffer(-0.0005).is_empty:
            raise ArithmeticError("场地下方地形未铺满")
    if not np.any(areas) or low.min() < 0.023 or high.max() > (0.043 if follows_ground else 2.59):
        raise ArithmeticError("场地与地形的交叠区域高差异常")
    edges = indices[:, [0, 1, 1, 2, 2, 0]].reshape(-1, 2)
    if not follows_ground:
        closed, counts = np.unique(np.sort(edges, axis=1), axis=0, return_counts=True)
        rim = np.array(patch["rim"]).reshape(-1, 4)
        if not np.array_equal(closed[counts == 1], rim[:, :2]) or counts.max() > 2:
            raise ArithmeticError("存在重复墙或未封口的场地")
        edge_heights = floor[rim[:, :2]]
        if np.max(abs(edge_heights - rim[:, 2:] * 0.001)) > 0.009:
            raise ArithmeticError("侧墙没有落在地面上")
    delta = xyz[edges[:, 1]] - xyz[edges[:, 0]]
    run = np.linalg.norm(delta[:, [0, 2]], axis=1)
    take = run > 0.11
    peak = float(np.max(abs(delta[take, 1]) / run[take]))
    limit = 0.035 if terrace else {"parking": 0.195, "walk": 0.158}.get(kind, 0.035)
    if peak > limit:
        raise ArithmeticError(f"{kind} 边坡超限 {peak}")
    return union, Surface(faces), peak


def check_parking(mark, outline):
    """单独在世界坐标下检查车位、前方通道和步道口，不复用生成时的局部面。"""
    bays = np.asarray(mark["bays"], dtype=int).reshape(-1, 3)
    cars = np.asarray(mark["parked"], dtype=int).reshape(-1, 4)
    if not len(bays) or not np.isin(abs(bays[:, 2]), [1, 2]).all():
        raise ArithmeticError("停车区缺少完整泊位或方向无效")
    if (
        len(set(cars[:, 0])) != len(cars)
        or np.any(cars[:, 0] < 0)
        or np.any(cars[:, 0] >= len(bays))
    ):
        raise ArithmeticError("车辆未对应唯一车位")
    ox, oz, u, v, *_ = mark["frame"]
    centers = bays[:, :2] * 0.001
    sign = np.sign(bays[:, 2])
    parallel = np.abs(bays[:, 2]) == 2
    half = np.where(parallel, 3.1, 1.3)
    depth = np.where(parallel, 1.3, 2.6)
    ahead = np.where(parallel, 3.0, 5.0)

    def rectangles(start, stop):
        xz = np.zeros((len(bays), 4, 2))
        xz[:, :, 0] = half[:, None] * [-1, 1, 1, -1]
        xz[:, :, 1] = np.stack([start, start, stop, stop], axis=1)
        return sh.polygons((centers[:, None] + xz) @ [[u, v], [-v, u]] + [ox, oz])

    stalls = rectangles(-depth, depth)
    passages = rectangles(depth * sign, (depth + ahead) * sign)
    sh.prepare(outline)
    if not sh.covers(outline, stalls).all() or not sh.covers(outline, passages).all():
        raise ArithmeticError("泊位或出入通道越过路缘、树池或场地外界")
    i, j = sh.STRtree(stalls).query(np.concatenate([stalls, passages]))
    different = (i % len(bays)) != j
    overlaps = sh.intersection(
        np.concatenate([stalls, passages])[i[different]], stalls[j[different]]
    )
    if np.any(sh.area(overlaps) > 0.00001):
        raise ArithmeticError("车位之间或车位与通道相互遮挡")
    for walk in mark.get("walks", []):
        if np.any(sh.dwithin(stalls, sh.Point(walk["ends"][-2:]), 1.44)):
            raise ArithmeticError("步行接道被车位封堵")
    return dict(bays=len(bays), parallel=int(parallel.sum()), parked=len(cars))


def check_link(patch, outline, field, road, walk):
    coords = np.asarray(patch["ends"]).reshape(-1, 2)
    a, b = coords[[0, -1]]
    line = sh.LineString(coords)
    left = sh.difference(line, outline.buffer(0.042))
    if left.length > 0.005:
        raise ArithmeticError(f"步道中心未铺通 {left.length}")
    checks = []
    for start, other, base in ((a, coords[1], road), (b, coords[-2], field)):
        direction = (other - start) / np.linalg.norm(other - start)
        approach = base.level(np.array([start - direction * 0.065]))[0]
        landing = walk.level(np.array([start + direction * 0.069]))[0]
        gap = abs(approach - landing)
        if not np.isfinite(gap) or gap > 0.163:
            raise ArithmeticError(f"步道端高差 {gap}")
        checks.append(float(gap))
    return max(checks)


def check_walk_edges(marks, borders):
    """用收边后的实绘模型复核。直路与圆形路头的压顶都可能挡在人行接道入口。"""
    walks = []
    for mark in marks:
        if mark["kind"] == "walk":
            walks.append(mark)
        walks.extend(mark.get("walks", []))
    if not walks:
        return 0
    owners = []
    rows = []
    for walk in walks:
        faces = geometry(walk)[2]
        rows.append(faces)
        owners.extend([walk["way"]] * len(faces))
    surface = np.vstack(rows)
    index = sh.STRtree(sh.polygons(surface[:, :, [0, 2]]))
    for batch in borders:
        if not len(batch):
            continue
        xz = batch[:, :, [0, 2]]
        lo, hi = xz.min(axis=1), xz.max(axis=1)
        if not len(index.query(sh.box(*lo.min(axis=0), *hi.max(axis=0)))):
            continue
        row, target = index.query(sh.box(*lo.T, *hi.T))
        if not len(row):
            continue
        walls = batch[row].astype(float)
        oriented(walls)
        area, low, high = compare(walls, surface, np.arange(len(row)), target)
        hits = np.flatnonzero((area > 0.000025) & (low < 2.15) & (high > 0.024))
        if len(hits):
            k = hits[np.argmax(high[hits])]
            raise ArithmeticError(f"步道 {owners[target[k]]} 与路缘重叠，局部高差 {high[k]:.4f} 米")
    return len(walks)


def check_corridor(marks, filename):
    """电车正反向的专用路面、支路开口及人行道不在普通公路图层中，必须单独求交。"""
    sections = np.fromfile(filename, "<f8").reshape(-1, 12)
    faces = sections[:, 3:].reshape(-1, 3, 3).astype(np.float32).astype(float)
    keep = oriented(faces) > 1e-8
    faces = faces[keep]
    index = sh.STRtree(sh.polygons(faces[:, :, [0, 2]]))
    count = 0
    for mark in marks:
        for item in [mark, *mark.get("walks", [])]:
            pavement = geometry(item)[2]
            row, target = index.query(sh.polygons(pavement[:, :, [0, 2]]))
            area, low, high = compare(pavement, faces, row, target)
            hit = np.flatnonzero((area > 0.000001) & (low < 4.65) & (high > -1.35))
            if len(hit):
                meter = sections[keep][target[hit[0]], 2]
                raise ArithmeticError(f"地物 {item['way']} 侵入 {meter:.1f} 米处的轨道或电车街")
            count += len(pavement)
    return count


def inspect(api, key, plans, terrain, drawn):
    data = read(plans / (str(key) + ".gz"))
    if drawn:
        marks = [g for t in data.get("sites", {}).values() for g in t.get("grounds", [])]
    else:
        marks = [
            g for t in data["tiles"].values() for g in t.get("streetSites", {}).get("grounds", [])
        ]
    if not marks:
        if key in (462, 463, "dl202"):
            raise ValueError("北河口服务路周边球场缺失")
        return {}
    if drawn:
        tiles = read(api / "scenes" / (key + ".gz"))["tiles"]
        for label, entry in data["sites"].items():
            tiles[label]["streetSites"] = entry
        road = np.vstack([f for _, _, f in models(drawn / (key + ".rendered"))]).astype(float)
        borders = (f for _, _, f in models(drawn / (key + ".rendered"), (1,)))
    else:
        tiles = data["tiles"]
        mesh = get_mesh(data, models=True, railwork=True, terrain=terrain)
        groups = [triangles(p) for p in mesh["groups"] + mesh["ramps"]] + independent(data, mesh)
        groups.extend(triangles(t) for t in mesh["tramPlates"])
        road = np.vstack(groups)
        borders = (triangles(obj) for obj in mesh["sides"] + mesh["boundaries"])
    zones = np.vstack(
        [np.asarray(item["vertices"]).reshape(-1, 3)[:, [0, 2]] / 256 for item in marks]
    )
    limits = sh.box(*(zones.min(axis=0) - 42), *(zones.max(axis=0) + 42))
    earth = Surface(terrain_faces(terrain, tiles, limits.bounds))
    if not drawn:
        terrain.unlink()
    streets = Surface(road[oriented(road) > 1.0e-8])
    roots = [points[:, [0, 2]] for _, _, _, points in plants(api, str(key), tiles)]
    vegetation = sh.STRtree(sh.points(np.vstack(roots))) if roots else sh.STRtree([])
    buildings = sh.STRtree(
        [
            sh.Polygon(np.asarray(t[2:]).reshape(-1, 2)).buffer(0.0)
            for block in tiles.values()
            for t in block["b"]
        ]
    )
    visited = []
    totals = Counter()
    totals["walkClearance"] = check_walk_edges(marks, borders)
    if drawn:
        totals["corridorFaces"] = check_corridor(
            marks, drawn.parent / "source" / (key + ".corridor")
        )
    access = {}
    links = []
    peaks = Counter()
    for mark in marks:
        kind = mark["kind"]
        count = len(mark["faces"]) // 3
        try:
            outline, field, grade = check_piece(mark, kind, streets, earth)
            visited.append(outline)
            for probes, margin in ((buildings, 0.08), (vegetation, 0.12)):
                if len(probes.query(outline, predicate="dwithin", distance=margin)):
                    raise ArithmeticError("树干或建筑进入路端场地")
            if kind == "walk":
                gap = check_link(mark, outline, streets, streets, field)
                links.append(
                    dict(
                        way=mark["way"],
                        kind="street",
                        endpoints=mark["ends"][:2] + mark["ends"][-2:],
                        meters=round(gap, 6),
                        peak=round(grade, 6),
                    )
                )
                peaks["curbMeters"] = max(peaks["curbMeters"], gap)
                peaks["walk"] = max(peaks["walk"], grade)
                totals.update(streetPaths=1, streetPathFaces=count)
                continue
            totals.update(
                grounds=1,
                parking=int(kind == "parking"),
                sports=int(kind != "parking"),
                groundFaces=count,
            )
            peaks[kind] = max(peaks[kind], grade)
            if kind == "parking":
                totals.update(check_parking(mark, outline))
            if mark.get("goals"):
                anchors = np.asarray(mark["goals"]).reshape(-1, 3)
                base = field.level(anchors[:, [0, 2]])
                if len(anchors) != 4 or not np.all(abs(base - anchors[:, 1] - 0.032) < 0.0025):
                    raise ArithmeticError("球门未落在球场上")
                totals["goals"] += 2
            for addition in mark.get("walks", []):
                foot, walk, rise = check_piece(addition, "walk", streets, earth)
                if len(buildings.query(foot, predicate="intersects")) or len(
                    vegetation.query(foot, predicate="intersects")
                ):
                    raise ArithmeticError("步行接道穿过树干或房屋")
                gap = check_link(addition, foot, field, streets, walk)
                links.append(
                    dict(
                        way=addition["way"],
                        kind=kind,
                        destination=mark["way"],
                        endpoints=addition["ends"],
                        meters=round(gap, 6),
                        peak=round(rise, 6),
                    )
                )
                visited.append(foot)
                peaks["walk"] = max(peaks["walk"], rise)
                peaks["curbMeters"] = max(peaks["curbMeters"], gap)
                totals.update(access=1, accessFaces=len(addition["faces"]) // 3)
                access[mark["way"]] = addition["way"]
        except ArithmeticError as exc:
            raise ArithmeticError(f"{key} 地物 {mark['way']} {exc}") from exc
    if sum(t.area for t in visited) - sh.union_all(visited).area > 0.0002:
        raise ArithmeticError(f"{key} 场地彼此重叠")
    if key in (462, 463, "dl202") and (
        access.get(989299067) != 989299066 or access.get(989299063) != 989299062
    ):
        raise AssertionError(f"{key} 北河口两条服务路未接回相应球场")
    if key in (456, "dl202") and access.get(XUEYUAN_PARKING) != XUEYUAN_SERVICE:
        raise AssertionError(f"{key} 学苑广场路端步道未接回停车区")
    return dict(
        counts=dict(totals), maximum={k: round(v, 6) for k, v in peaks.items()}, links=links
    )


def main():
    parser = ArgumentParser()
    for key in ("api", "plans", "output"):
        parser.add_argument(key, type=Path)
    parser.add_argument("keys", nargs="*")
    parser.add_argument("--drawn", type=Path)
    args = parser.parse_args()
    args.output.mkdir(exist_ok=False)
    if args.drawn:
        keys = args.keys or sorted(f.stem for f in args.plans.glob("*.gz"))
    else:
        keys = list(map(int, args.keys)) or sorted(stations(args.api))
    totals, peaks = Counter(), Counter()
    reports = {}
    failed = []
    for key in keys:
        filename = (args.drawn or args.output) / (str(key) + ".ground")
        try:
            report = inspect(args.api, key, args.plans, filename, args.drawn)
        except (ArithmeticError, AssertionError) as exc:
            failed.append(str(exc))
            print("复核失败", exc, flush=True)
            continue
        if not report:
            continue
        reports[str(key)] = report
        totals.update(report["counts"])
        for name, value in report["maximum"].items():
            peaks[name] = max(peaks[name], value)
    print("路端用地复核", len(keys), dict(totals), dict(peaks), flush=True)
    if failed:
        raise AssertionError(f"{len(failed)} 处路端用地未通过复核")
    emit(
        args.output,
        "destinations",
        dict(scanned=len(keys), totals=dict(totals), maximum=dict(peaks), details=reports),
    )


if __name__ == "__main__":
    main()
