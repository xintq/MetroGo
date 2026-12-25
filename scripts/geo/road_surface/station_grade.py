"""把站心调坡延伸至全部可见道路和窄车道。坡面按实绘投影取样，楼脚、车站和桥头保持原位。"""

from argparse import ArgumentParser
from pathlib import Path

import clarabel as cl
import numpy as np
from scipy import sparse
from scipy.ndimage import maximum_filter
from scipy.spatial import cKDTree

from bake import pack
from station_build import emit
from station_furniture import level_tiles
from station_grid import Grid, neighbors, protected, supports, symmetric
from station_lift import resolve_border
from station_verify import paths
from station_layers import separate, restore_rows, evaluate
from station_traces import wheel_traces, derivatives
from streets import norm
from survey import read, save


def measurements(site, plans, group, layer=0, *, wheels=False):
    """每段取 9 个中点和 18 个路肩点。裁切边之外的部分取最近地图边缘的高程。"""
    road = np.array([v[2] for v in group], float)
    a, b = road[:, [1, 3]], road[:, [4, 6]]
    length = norm(b - a)
    if np.any(length < 0.1):
        raise ValueError("道路含退化线段")
    unit = (b - a)[:, [1, 0]] * [-1.0, 1.0] * (0.5 * road[:, 0] / length)[:, None]
    center = a[:, None, :] + (b - a)[:, None, :] * np.linspace(0, 1, 9)[None, :, None]
    points = np.stack((center, center - unit[:, None, :], center + unit[:, None, :]), axis=1)
    view = level_tiles(site, plans[layer]) if plans else site["tiles"]
    grid = Grid(view)
    xy = points.reshape(-1, 2).copy()
    ordinary = len(xy)
    if wheels:
        cuts = wheel_traces(grid, a, b, road[:, 0])
        xy = np.vstack([xy, cuts[:, :2]])
    try:
        h, basis = grid.observe(xy)
    except ValueError as exc:
        if "站区测点在地图外" not in str(exc):
            raise
        h, basis = resolve_border(grid, xy)
    indices = np.arange(ordinary).reshape(-1, 3, 9)
    i = np.column_stack([indices[:, 0, :-1], indices[:, 1]]).ravel()
    j = np.column_stack([indices[:, 0, 1:], indices[:, 2]]).ravel()
    block = basis[j] - basis[i]
    block.eliminate_zeros()
    change = h[j] - h[i]
    span = np.where(np.arange(17) < 8, length[:, None] * 0.125, road[:, 0, None]).ravel()
    centers = np.repeat((a + b) * 0.5, 17, axis=0)
    # 末段中心可能已经越过渐隐半径，但其一侧仍在画面内。对完整地图
    # 统一调坡，不能沿半径切一刀后留下突起的最后半个路口。
    angles = len(span)
    if wheels:
        gradients, slope, positions = derivatives(grid, basis[ordinary:], cuts)
        block = sparse.vstack([block, gradients], format="csr")
        change = np.r_[change, slope]
        span = np.r_[span, np.ones(len(positions))]
        centers = np.vstack([centers, positions])
    return grid, block, change, span, centers, angles


def clearance(grid, land, bed, ground):
    # 斜向路口会切过网格中间。若相邻顶点原本低于坡面，单独收掉剩余顶点的填高
    # 就会让整条切边陷入地形。该单元四角一起降低，保留原有插值余量。
    available = np.maximum(0.0, bed - ground)
    for key, idx, x, z in grid.local:
        lower = grid.delta[key] < land.delta[key]
        if lower.any():
            mixed = maximum_filter(lower, size=3)
            available[idx[mixed[z, x]]] = 0.0
    return available


def solve(no, ordinary, site, grid, pos, base, field, change, span, distance, radius, wheel_limit):
    fixed = []
    landings = np.zeros(len(pos), dtype=bool)
    staged = [p for t in site["tiles"].values() for p in t.get("stationPaving", [])]
    for key, tile in site["tiles"].items():
        for deck in tile.get("stationDecks", []):
            # 合并后整幅引桥已有独立路床，分流口由 install 同步调坡。
            if any(deck["rows"][0] in p.get("rows", {}).get(key, []) for p in staged):
                continue
            ends = np.array(deck["points"]).reshape(-1, 5)[[0, -1]][:, [0, 2]] * 0.01
            # 桥端横断面的最外侧路缘也与地面接坡。留出周围一格对角线的插值范围。
            landings |= cKDTree(ends).query(pos)[0] < deck["width"] * 0.5 + 5.9
    # 独立桥头和跨地块延伸的合建桥端面保留原来的共边高程。
    groups = separate(site, no)
    for k in range(1, len(groups) + 1):
        _, anchors = evaluate(site, groups, k)
        fixed.extend(anchors[norm(anchors) > 520.0])
    restore_rows(site, groups)
    rail = []
    for arm in [site["rail"], *site.get("connections", [])]:
        rail.extend(np.asarray(arm["rows"])[:, :3])
    # 有足够净高的高架下方允许道路调坡，但不改变桥梁位置和支座标高。
    survey = np.asarray(rail)
    near, k = cKDTree(survey[:, [0, 2]]).query(pos)
    room = np.maximum(survey[k, 1] - base - 8.4, 0.0)
    if site["rail"]["line"] in ("dl201", "dl202"):
        room[:] = 0.0
    active = (distance < radius) & ~landings
    if fixed:
        active &= cKDTree(np.asarray(fixed)).query(pos)[0] >= 6.3
    # 不切穿站口、地铁、台地、原桥墩、水岸或任何实际承托楼脚的三角形。
    land = Grid(site["tiles"])
    land.ids = grid.ids
    _, earth = land.coordinates()
    locked = protected(site, land, pos, earth, False)
    supports_at, _ = supports(land, active)
    locked[np.flatnonzero(active)[np.unique(supports_at.indices)]] = True
    incoming = cKDTree(pos[locked]).query(pos)[0] if locked.any() else np.full(len(pos), 999.0)
    fill = clearance(grid, land, base, earth)
    lower = fill + np.minimum(incoming * 0.62, 14.4)
    close = (near < 7.38) & (room < 0.1)
    if site["rail"]["line"] in ("dl201", "dl202"):
        lower[close] = 0.0
    else:
        # 轨道保护带内只收回已有填方。若完全固定无法解开短坡，允许路面
        # 在面层厚度内局部起伏，最后用轨道、柱梁和路面三角形复查实际净空。
        lower[close] = fill[close]
        if wheel_limit >= 0.195:
            room[close] = 0.084
    n = int(active.sum())
    if not n:
        return None
    local = field[:, active]
    rows = local.getnnz(axis=1) > 0
    grade = local[rows]
    delta = change[rows]
    run = span[rows]
    limit = np.where(abs(delta) < run * 0.196, np.maximum(run * 0.184, abs(delta)), run * 0.186)
    extra = np.flatnonzero(rows) >= ordinary
    limit[extra] = np.maximum(limit[extra], wheel_limit)
    identity = sparse.eye(n, format="csr")
    adjacent, _ = neighbors(grid, pos, active)
    penalty = adjacent.T @ adjacent
    cost = sparse.triu(identity * 0.19 + penalty * 0.82 + penalty @ penalty * 0.13, format="csc")
    upper = np.clip((radius - distance[active]) / 18, 0, 1) * 44.0
    upper = np.where(near[active] < 7.38, np.minimum(room[active], upper), upper)
    target = np.r_[upper, lower[active]]
    # 只把还未满足的约束加入求解器，每轮结束后重新核查本区域的所有纵横断面。
    used = abs(delta) > limit + 1.0e-7
    settings = cl.DefaultSettings()
    settings.verbose = False
    settings.max_threads = 1
    for _ in range(25):
        hard, cap = symmetric(grade[used], delta[used], limit[used])
        matrix = sparse.vstack([identity, -identity, hard], format="csc")
        rhs = np.r_[target, cap]
        answer = cl.DefaultSolver(
            cost, np.zeros(n), matrix, rhs, [cl.NonnegativeConeT(len(rhs))], settings
        ).solve()
        if str(answer.status) not in ("Solved", "AlmostSolved"):
            return None
        values = np.asarray(answer.x)
        fresh = (abs(grade @ values + delta) > limit + 0.00001) & ~used
        if not fresh.any():
            break
        used |= fresh
    else:
        return None
    offset = np.zeros(len(active), np.int16)
    offset[active] = np.rint(values * 100).astype(np.int16)
    return offset


def overlay(tiles, grid, offset):
    for key, idx, x, z in grid.local:
        grid.delta[key][z, x] += offset[idx]
    changed = {}
    for key, tile in tiles.items():
        overlay = dict(e=tile["e"])
        pack(overlay, grid.delta[key], grid.d)
        original = {int(i): v for i, v in tile.get("slopes", {}).get("cells", {}).items()}
        cells = overlay.get("slopes", {}).get("cells", {})
        diff = {i: v for i, v in cells.items() if original.get(i) != v}
        for i, v in original.items():
            if i not in cells:
                diff[i] = [0] * len(v)
        if diff:
            changed[key] = dict(divisions=grid.d, cells=diff)
    return changed


def install(site, no, plans, grid, offset):
    """负向位移先收回已有路堤，再向下开挖。填方仅改变路面，实绘侧壁沿路缘落到地表。"""
    tiles = site["tiles"]
    land = Grid(tiles)
    land.ids = grid.ids
    _, ground = land.coordinates()
    pos, bed = grid.coordinates()
    available = np.maximum(0, np.rint(clearance(grid, land, bed, ground) * 100).astype(np.int32))
    lower = np.minimum(0, available + offset).astype(np.int16)
    # 完全共面的分流口使用相同增量，离开重合区后在原有引桥上连续收坡。
    # 初始共边是整数厘米。仅约束中心点会漏掉斜向匝道两侧的切点。
    companions = []
    groups = separate(site, no)
    for k in range(1, len(groups) + 1):
        _, anchors = evaluate(site, groups, k)
        if not len(anchors):
            continue
        distance = cKDTree(anchors).query(pos)[0]
        weight = np.clip((30.0 - distance) / 16.0, 0.0, 1.0)
        delta = np.rint(offset * weight * weight * (3.0 - 2.0 * weight)).astype(np.int16)
        if not np.any(delta):
            continue
        layer = Grid(level_tiles(site, plans[k]))
        layer.ids = grid.ids
        _, top = layer.coordinates()
        # 真正分层处仍然使用本层原高程。只把接近同一标高的桥头与地面共同调整。
        delta[abs(top - bed) > 1.65] = 0
        if np.any(delta):
            companions.append((plans[k], layer, delta))
    restore_rows(site, groups)
    if np.any(lower):
        land.write(lower)
    for plan, layer, delta in companions:
        plan["surfaces"] = overlay(tiles, layer, delta)
    changed = overlay(tiles, grid, offset)
    if plans:
        plans[0]["surfaces"] = changed
    elif changed:
        next(iter(tiles.values()))["stationPaving"] = [dict(name="地面街道", surfaces=changed)]
    return dict(cutCm=-int(np.min(lower)), fillCm=int(np.max(offset)))


def smooth_approaches(site, no):
    """对既有跨江桥的分流口再查轮迹。保持公共端面和下层地面不动。"""
    plans = next((t["stationPaving"] for t in site["tiles"].values() if t.get("stationPaving")), [])
    groups = separate(site, no)
    if not groups:
        return []
    anchors = {k: evaluate(site, groups, k)[1] for k in range(1, len(groups) + 1)}
    restore_rows(site, groups)
    lanes = paths(site, plans)
    changes = []
    for k, endpoints in anchors.items():
        grid, field, delta, span, centers, _ = measurements(site, plans, lanes[k], k, wheels=True)
        grade = abs(delta) / span
        steep = grade > 0.198
        if not steep.any():
            continue
        pos, base = grid.coordinates()
        ground = Grid(level_tiles(site, plans[0]))
        ground.ids = grid.ids
        _, low = ground.coordinates()
        active = (cKDTree(centers[steep]).query(pos)[0] < 24.0) & (base - low > 0.28)
        if len(endpoints):
            active &= cKDTree(endpoints).query(pos)[0] > 7.2
        n = int(active.sum())
        identity = sparse.eye(n, format="csr")
        adjacent, _ = neighbors(grid, pos, active)
        penalty = adjacent.T @ adjacent
        cost = sparse.triu(identity + penalty * 0.25 + penalty @ penalty * 0.055, format="csc")
        local = field[:, active]
        rows = local.getnnz(axis=1) > 0
        cap = np.clip(abs(delta[rows]), span[rows] * 0.187, span[rows] * 0.196)
        hard, b = symmetric(local[rows], delta[rows], cap)
        matrix = sparse.vstack([identity, -identity, hard], format="csc")
        rhs = np.r_[np.full(2 * n, 0.265), b]
        settings = cl.DefaultSettings()
        settings.verbose = False
        settings.max_threads = 1
        answer = cl.DefaultSolver(
            cost, np.zeros(n), matrix, rhs, [cl.NonnegativeConeT(len(rhs))], settings
        ).solve()
        if str(answer.status) not in ("Solved", "AlmostSolved"):
            raise ArithmeticError(f"{no} 第 {k} 层引桥调坡失败 {answer.status}")
        offset = np.zeros(len(active), np.int16)
        offset[active] = np.rint(np.asarray(answer.x) * 100).astype(np.int16)
        after = abs(field @ (offset * 0.01) + delta) / span
        if after.max() > 0.20:
            raise ArithmeticError(f"{no} 第 {k} 层引桥取整后轮迹过陡 {after.max()}")
        plans[k]["surfaces"] = overlay(site["tiles"], grid, offset)
        changes.append(dict(layer=k, before=float(grade.max()), after=float(after.max())))
    return changes


def smooth(site, no):
    plans = next((t["stationPaving"] for t in site["tiles"].values() if t.get("stationPaving")), [])
    group = paths(site, plans)[0]
    grid, field, change, span, centers, ordinary = measurements(site, plans, group, wheels=True)
    before = abs(change) / span
    high = before > 0.198
    if not high.any():
        return
    pos, base = grid.coordinates()
    distance = cKDTree(centers[high]).query(pos)[0]
    for radius, wheel_limit in ((212.0, 0.192), (245.0, 0.195), (330.0, 0.196)):
        offset = solve(
            no,
            ordinary,
            site,
            grid,
            pos,
            base,
            field,
            change,
            span,
            distance,
            radius,
            wheel_limit,
        )
        if offset is None:
            continue
        after = abs(field @ (offset * 0.01) + change) / span
        if after.max() <= 0.2:
            stats = install(site, no, plans, grid, offset)
            return dict(
                **stats,
                before=round(float(before.max()), 6),
                after=round(float(after.max()), 6),
                radius=radius,
                wheelGrade=wheel_limit,
            )
    raise ArithmeticError(f"{no} 车道未能满足纵横坡限制")


def main():
    parser = ArgumentParser()
    parser.add_argument("base", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("only", type=int, nargs="*")
    args = parser.parse_args()
    base = read(args.base / "base.json")
    dest = args.output / "places"
    dest.mkdir(parents=True, exist_ok=False)
    results = {}
    for no in args.only or sorted(map(int, base)):
        file_name = f"{no}.gz"
        site = read(args.base / "places" / file_name)
        stats = smooth(site, no)
        bridges = smooth_approaches(site, no)
        results[no] = dict(base[str(no)], extended=stats, approaches=bridges)
        if stats and stats["cutCm"]:
            results[no]["terrain"] = True
        save(dest / file_name, site)
        print(no, results[no]["station"], stats, flush=True)
    emit(args.output, "base", results)


if __name__ == "__main__":
    main()
