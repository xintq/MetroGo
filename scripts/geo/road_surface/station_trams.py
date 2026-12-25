"""为站外电车生成嵌轨铺装和上下桥接坡。两股钢轨沿道路现有的地形三角网排布。"""

import clarabel as cl
import numpy as np
from scipy import sparse
from scipy.spatial import cKDTree
import shapely as sh

from station_grid import Grid, motor_sections, neighbors, protected, supports, symmetric
from station_furniture import level_tiles
from station_finish import get_mesh
from streets import norm


def axes(arm):
    first = np.asarray(arm["rows"])[:, [0, 2]]
    second = np.asarray(arm["other"])[:, [0, 2]]
    length = np.minimum(norm(np.diff(first, axis=0)), norm(np.diff(second, axis=0)))
    delta = first - second
    if np.max(abs(norm(delta) - 4.5)) > 0.001 or np.min(length) <= 0.1:
        raise ValueError(f"{arm['line']} 电车双线断面异常")
    return (first + second) / 2, delta / 4.5, length


def smooth_rails(site, tracks):
    """地面线路随街道起伏。在急坡处连同路缘一起调坡，保持建筑基础和水岸。"""
    grid = Grid(site["tiles"])
    pts = []
    steps = []
    verges = []
    # 轨距按 1.436 米建模。六米一个原始测段，每段再按四条轨头和中线细分。
    widths = np.array([-2.968, -1.532, 0.0, 1.532, 2.968])
    count = len(widths)
    splits = 24
    t = np.arange(splits)[None, :] / splits
    for arm in tracks:
        center, right, length = axes(arm)
        axis = center[:, None, :] + right[:, None, :] * widths[None, :, None]
        rows = axis[:-1, None] + np.diff(axis, axis=0)[:, None] * t[:, :, None, None]
        pts.append(np.concatenate([rows.reshape(-1, count, 2), axis[-1:]]))
        steps.append(np.repeat(length / splits, splits))
        shoulders = (
            center[:, None, :] + right[:, None, :] * np.arange(-22.0, 22.1, 2.0)[None, :, None]
        )
        verges.append(
            (
                shoulders[:-1, None] + np.diff(shoulders, axis=0)[:, None] * t[:, ::8, None, None]
            ).reshape(-1, 2)
        )
    road, _ = motor_sections(site["tiles"])
    a, b = road[:, [1, 3]], road[:, [4, 6]]
    length = norm(b - a)
    lateral = (b - a)[:, [1, 0]] * [-1.0, 1.0] * (0.5 * road[:, 0] / length)[:, None]
    line = a[:, None, :] + (b - a)[:, None, :] * np.linspace(0, 1, 9)[None, :, None]
    samples = np.stack([line, line - lateral[:, None, :], line + lateral[:, None, :]], axis=1)
    xy = np.concatenate([q.reshape(-1, 2) for q in [*pts, samples, *verges]])
    level, basis = grid.observe(xy)
    cursor = 0
    limits = []
    first = []
    last = []
    for p, step in zip(pts, steps, strict=True):
        ids = np.arange(cursor, cursor + len(p) * count).reshape(-1, count)
        cursor += len(p) * count
        first.extend(ids[:-1].ravel())
        last.extend(ids[1:].ravel())
        limits.extend(np.repeat(0.052 * step, count))
    first = np.asarray(first)
    last = np.asarray(last)
    delta = level[last] - level[first]
    limits = np.asarray(limits)
    bad = abs(delta) > limits
    if not bad.any():
        return 0
    if any(t.get("stationPaving") for t in grid.tiles.values()):
        raise ArithmeticError("需先处理电车沿街地面，再求架空街道")
    points, terrain = grid.coordinates()
    frozen = protected({**site, "rail": None, "connections": []}, grid, points, terrain, False)
    distance = cKDTree(xy[first[bad]]).query(points)[0]
    active = (distance < 60) & ~frozen
    n = int(active.sum())
    # 同时限制原街道纵坡、横坡。道路两边和轨面使用同一份可变网格。
    ids = np.arange(cursor, cursor + len(road) * 27).reshape(-1, 3, 9)
    i = np.column_stack([ids[:, 0, :-1], ids[:, 1]]).ravel()
    j = np.column_stack([ids[:, 0, 1:], ids[:, 2]]).ravel()
    run = np.where(np.arange(17) < 8, length[:, None] * 0.125, road[:, 0, None]).ravel()
    changes = level[j] - level[i]
    block = (basis[j] - basis[i])[:, active]
    block.eliminate_zeros()
    rows = block.getnnz(axis=1) > 0
    roads, caps = symmetric(
        block[rows], changes[rows], np.maximum(abs(changes[rows]), 0.179 * run[rows])
    )
    constraints = (basis[last] - basis[first])[:, active]
    constraints.eliminate_zeros()
    variable = constraints.getnnz(axis=1) > 0
    if np.any(~variable & bad):
        raise ArithmeticError("受保护的电车坡面")
    rails, goals = symmetric(constraints[variable], delta[variable], limits[variable])
    houses, bands = supports(grid, active)
    edge, _ = neighbors(grid, points, active)
    smoothing = edge.T @ edge
    Q = sparse.triu(sparse.eye(n) + smoothing * 3.4 + smoothing @ smoothing * 1.6, format="csc")
    matrix = sparse.vstack([roads, rails, houses], format="csc")
    target = np.r_[caps, goals, bands]
    settings = cl.DefaultSettings()
    settings.verbose = False
    settings.max_threads = 1
    answer = cl.DefaultSolver(
        Q, np.zeros(n), matrix, target, [cl.NonnegativeConeT(len(target))], settings
    ).solve()
    if (
        str(answer.status) not in ("Solved", "AlmostSolved")
        or np.max(matrix @ answer.x - target) > 0.0001
    ):
        raise ArithmeticError(f"电车街道调坡失败 {answer.status}")
    offset = np.zeros(len(active), np.int16)
    offset[active] = np.rint(np.array(answer.x) * 100).astype(np.int16)
    grid.write(offset)
    return int(np.max(abs(offset)))


def paving(site):
    control = next(
        (t["stationPaving"][0] for t in site["tiles"].values() if t.get("stationPaving")), None
    )
    return level_tiles(site, control) if control else site["tiles"]


def motor_paving(mesh):
    ground = mesh["groups"][0]
    v = np.asarray(ground["coords"]).reshape(-1, 3)
    triangles = np.asarray(ground["triangles"]).reshape(-1, 3)
    motor = v[triangles[np.asarray(ground["classes"]) >= 0]]
    return sh.STRtree(sh.polygons(motor[:, :, [0, 2]]))


def profile(tiles, traffic, arm):
    mid, right, length = axes(arm)
    xy = mid[:, None, :] + right[:, None, :] * np.linspace(-3.78, 3.78, 11)[None, :, None]
    ground = Grid(tiles).observe(xy)[0] + 0.12
    grade = ground[:, 5]
    half = 3.575 if arm["line"] == "dl201" else 3.692
    left = mid - right * (half + 0.08)
    outer = mid + right * (half + 0.08)
    footprint = sh.polygons(np.stack([left[:-1], outer[:-1], outer[1:], left[1:]], axis=1))
    i, _ = traffic.query(footprint, predicate="intersects")
    cross = np.unique(i)
    length_at = np.r_[0, np.cumsum(length)]
    elevated = np.flatnonzero(arm["bridges"])
    high = np.unique(np.r_[elevated, elevated + 1])
    target = grade.copy()
    # 沿较短的内轨限坡。接坡下方若有横街，净空从该横街的外缘开始计算。
    for _ in range(len(mid)):
        if not len(high):
            break
        lower = ground[high].max(axis=1) + 5.72
        required = lower[None, :] - np.abs(length_at[:, None] - length_at[None, high]) * 0.0553
        target = np.maximum(grade, required.max(axis=1))
        raised = target - grade > 0.0001
        bridge = raised[:-1] | raised[1:]
        extra = np.setdiff1d(cross[bridge[cross]], high[:-1][np.diff(high) == 1])
        if not len(extra):
            break
        high = np.unique(np.r_[high, extra, extra + 1])
    elevated = target - grade > 0.0001
    return mid, right, half, grade, target, elevated, cross


def protected_sites(site, traffic):
    blocks = []
    for tile in site["tiles"].values():
        for building in tile["b"]:
            ring = sh.Polygon(np.asarray(building[2:]).reshape(-1, 2))
            blocks.append(ring if ring.is_valid else sh.make_valid(ring))
    blocks.extend(sh.Point(x, z).buffer(4.8) for _, x, y, z in site.get("exits", []))
    return sh.STRtree([*blocks, *traffic.geometries])


def stops(space, arm, mid, right, half, interval):
    # 普通站台占地不足时保留同层候车线，雨棚退向人行道，绝不在行车道中央插柱。
    distances = np.asarray(arm["rows"])[:, 3]
    zero = int(np.flatnonzero(distances == 0)[0])
    plans = []
    for side in (-1, 1):
        widths = (4.22, 3.54, 2.88, 2.16, 1.58)
        bank = None
        for width in widths:
            for delta in [0, -1, 1]:
                start = zero - interval + delta
                end = zero + interval + delta
                inner = mid[start : end + 1] + right[start : end + 1] * (side * half)
                outer = inner + right[start : end + 1] * (side * width)
                shape = sh.Polygon(np.vstack([inner, outer[::-1]]))
                if not shape.is_valid or len(
                    space.query(shape, predicate="dwithin", distance=0.09)
                ):
                    continue
                bank = dict(first=start, last=end, width=width)
                break
            if bank:
                break
        plan = bank or dict(first=zero - interval, last=zero + interval, width=1.36, mark=True)
        plan["side"] = side
        plans.append(plan)
        # 依次尝试站台内、近侧路缘和对街人行道，最后保留一个窄站牌。
        along = [zero, zero - 1, zero + 1]
        for width, depth in [(2.25, 8.2), (1.54, 6.45), (0.62, 2.4)]:
            if bank and width + 0.17 > bank["width"]:
                continue
            candidates = (
                [half + bank["width"] - width * 0.5 - 0.09]
                if bank
                else np.arange(half + plan["width"] + width * 0.5 + 0.38, 19.5, 0.4)
            )
            for across in candidates:
                for i in along:
                    orient = right[i]
                    center = mid[i] + orient * (side * across)
                    axis = orient[[1, 0]] * [-1.0, 1.0]
                    shape = sh.Polygon(
                        [
                            center + u * orient * width * 0.5 + v * axis * depth * 0.5
                            for u, v in [(1, 1), (-1, 1), (-1, -1), (1, -1)]
                        ]
                    )
                    if len(space.query(shape, predicate="dwithin", distance=0.125)):
                        continue
                    plan["shelter"] = [i, round(float(across), 3), width, depth]
                    break
                if "shelter" in plan:
                    break
            if "shelter" in plan:
                break
    return plans


def add_trams(site):
    mesh = get_mesh(site)
    change = smooth_rails(site, mesh["tracks"])
    tiles = paving(site)
    traffic = motor_paving(mesh)
    space = protected_sites(site, traffic)
    plans = []
    facts = []
    for arm in mesh["tracks"]:
        mid, right, half, grade, target, raised, cross = profile(tiles, traffic, arm)
        distances = np.asarray(arm["rows"])[:, 3]
        interval = 2 if arm["line"] == "dl201" else 3
        platforms = stops(space, arm, mid, right, half, interval)
        sections = []
        # 黑石礁站坪在两端引道之间。优先做平，若路堤会向后侵入车道则留微坡。
        station = abs(distances) <= interval * 6
        if np.all(raised[station]):
            inside = station[1:] & station[:-1]
            for slope in (0.0, 0.005, 0.01, 0.015, 0.02):
                run = axes(arm)[2] * np.where(inside, slope, 0.0553)
                rise = np.r_[0, np.cumsum(run)]
                reach = abs(rise[:, None] - rise[None, station])
                trial = np.maximum(target, (target[None, station] - reach).max(axis=1))
                extra = (trial > grade + 0.0001) & ~raised
                if not np.any((extra[:-1] | extra[1:])[cross]):
                    target = trial
                    raised = target - grade > 0.0001
                    break
            else:
                raise ArithmeticError(f"{arm['line']} 站台两端没有足够的接坡距离")
        for i, (p, u, d) in enumerate(zip(mid, right, distances, strict=True)):
            h = round(float(target[i]), 4) if raised[i] else None
            sections.append([*np.round(p, 5), *np.round(u, 8), d, h])
        # 跨过横街的部分必须留空。其余高架引道在净空允许处才由路堤过渡成箱梁。
        level = target - grade
        open_bridge = (level[:-1] > 4.85) & (level[1:] > 4.85)
        if not np.all(open_bridge[arm["bridges"]]):
            raise ArithmeticError(f"{arm['line']} 电车桥面未能满足净空")
        if np.any(((raised[:-1] | raised[1:]) & ~open_bridge)[cross]):
            raise ArithmeticError(f"{arm['line']} 轨道路堤侵入街道")
        grade_peak = float(np.max(abs(np.diff(target)) / axes(arm)[2]))
        if grade_peak > 0.0559:
            raise ArithmeticError(f"{arm['line']} 站外坡度异常 {grade_peak}")
        plans.append(
            dict(
                line=arm["line"],
                half=half,
                rows=sections,
                platforms=platforms,
                open=np.flatnonzero(open_bridge).tolist(),
            )
        )
        facts.append(
            dict(
                line=arm["line"],
                ground=int((~(raised[:-1] | raised[1:])).sum()),
                bridge=int(open_bridge.sum()),
                approach=int(((raised[:-1] | raised[1:]) & ~open_bridge).sum()),
                maxGrade=round(grade_peak, 6),
                shared=int((~(raised[:-1] | raised[1:]))[cross].sum()),
                platforms=sum("mark" not in p for p in platforms),
                shelters=sum("shelter" in p for p in platforms),
            )
        )
    next(iter(site["tiles"].values()))["stationTrams"] = plans
    return dict(deltaCm=change, tracks=facts)
