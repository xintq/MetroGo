"""轨旁路堤两侧放坡。沿实绘道路外沿连续取样，在空地上贴回原地形。"""

from collections import Counter

import numpy as np
from scipy.spatial import cKDTree
import shapely as sh

from bank_contacts import seat_banks, seat_shoulders
from bank_profiles import RoadBank, cross_sections, shape
from end_banks import free_width, neighboring_surfaces, taper
from medians import street_rims
from obstacles import plants
from rendered import ground_levels, intersect, models
from streets import GRID, Ground, across, dot, norm, unit
from waterfront import water_areas
from water_checks import water_map


NEAR_TRACK = 160.0


def high_edges(scene, plan, rail, land):
    """统一按路面位于左侧的顺序排列。共边点按原来的水平坐标和毫米高程匹配。"""
    head, owner, xy, height, _, plain, rim = street_rims(scene["roads"], plan)
    banks = np.asarray(plan["banks"], int).reshape(-1, 4)
    start = head[banks[:, 0]] + banks[:, 1] - 1
    plain &= (np.asarray(plan["flags"])[:-1] & 1) == 0
    # 台地花园和岸边专用通道已有独立支承。
    special = {i for i, *_ in plan.get("courtTies", [])}
    special.update(spot["row"] for spot in plan.get("quays", []))
    if special:
        plain &= ~np.isin(owner[:-1], list(special))
    # 行车近景里半米多的错层也会露出长条挡墙。先按距离和真实高程筛选，
    # 不把没有实体路堤的齐地道路全部做成坡道。
    distance = rail.query(xy, distance_upper_bound=NEAR_TRACK + 15)[0]
    close = np.flatnonzero(plain & (np.minimum(distance[1:], distance[:-1]) < NEAR_TRACK + 15))
    sample = np.unique(np.r_[close, close + 1])
    rise = np.full((len(height), 2), -np.inf)
    if len(sample):
        rise[sample] = height[sample, None] - land.heights(rim[sample].reshape(-1, 2)).reshape(
            -1, 2
        )
    pairs = []
    for side in (0, 1):
        nearby = close[np.minimum(rise[close, side], rise[close + 1, side]) > 0.51]
        deep = start[plain[start] & (banks[:, 2 + side] >= 255)]
        chosen = np.union1d(nearby, deep)
        ids = np.stack((chosen + side, chosen + 1 - side), axis=1)
        ends = np.dstack((rim[ids, side] * GRID, height[ids] * 1000))
        pairs.append(np.rint(ends).astype(np.int32))
    for sheet in plan.get("tiles", {}).values():
        points = np.asarray(sheet["points"], int).reshape(-1, 7)[:, [0, 2, 1]]
        sides = np.asarray(sheet["sides"], int).reshape(-1, 5)
        depth = sides[:, 2:4].max(axis=1)
        use = depth >= 255
        nearby = np.flatnonzero((depth >= 80) & ~use)
        if len(nearby):
            mid = points[sides[nearby, :2], :2].mean(axis=1) / GRID
            use[nearby] = rail.query(mid, distance_upper_bound=NEAR_TRACK + 15)[0] < NEAR_TRACK + 15
        use &= (sides[:, 4] & 1) == 0
        if use.any():
            pairs.append(points[sides[use, :2]])
    return np.concatenate(pairs).astype(np.int32)


def strings(pairs):
    """连续同向边串成坡段。在分岔处、过急弯道和立交层间断开。"""
    if not len(pairs):
        return
    vertices, links = np.unique(pairs.reshape(-1, 3), axis=0, return_inverse=True)
    links = links.reshape(-1, 2)
    vertices = vertices / [GRID, GRID, 1000]
    links = links[norm(vertices[links[:, 0], :2] - vertices[links[:, 1], :2]) > 0.075]
    if not len(links):
        return
    left, right = links.T
    next_edge = np.full(len(vertices), -1, dtype=int)
    next_edge[left] = np.arange(len(links))
    junction = (np.bincount(left, minlength=len(vertices)) != 1) | (
        np.bincount(right, minlength=len(vertices)) != 1
    )
    next_edge[junction] = -1
    successor = next_edge[right]
    tangent = unit(vertices[right, :2] - vertices[left, :2])
    successor[dot(tangent, tangent[successor]) < 0.77] = -1
    first = np.ones(len(links), bool)
    first[successor[successor >= 0]] = False
    used = np.zeros(len(links), bool)
    for start in np.r_[np.flatnonzero(first), np.flatnonzero(~first)]:
        if used[start]:
            continue
        chain = [left[start]]
        k = start
        while k >= 0 and not used[k]:
            chain.append(right[k])
            used[k] = True
            k = successor[k]
        if len(chain) >= 3:
            yield vertices[chain]


def sections(pairs):
    """跨路口连续处理挡墙。两条边在拐角处使用同一条朝外的角平分线。"""
    runs = []
    for chain in strings(pairs):
        if norm(np.diff(chain[:, :2], axis=0)).sum() < 12:
            continue
        runs.append(chain)
    if not runs:
        return
    rows = np.concatenate(runs)
    offsets = np.cumsum([0] + [len(run) for run in runs])
    edge = rows[:, :2]
    turn = -across(unit(np.diff(edge, axis=0)))
    normal = np.empty_like(edge)
    normal[1:-1] = unit(turn[:-1] + turn[1:])
    normal[offsets[:-1]] = turn[offsets[:-1]]
    normal[offsets[1:] - 1] = turn[offsets[1:] - 2]
    valid = np.ones(len(edge) - 1, bool)
    valid[offsets[1:-1] - 1] = False
    return edge, rows[:, 2], normal, valid


def obstacles(api, key, scene, plan, drawn, protected, trains, tube):
    """贴住原边墙的一侧可以埋入路肩。另一侧不能越过河岸、原挡墙、桥脚或占用树根。"""
    vegetation = {
        label: {**tile, "streetSites": plan.get("sites", {}).get(label, {})}
        for label, tile in scene["tiles"].items()
    }
    trees = [data[:, [0, 2]] for _, _, _, data in plants(api, key, vegetation) if len(data)]
    fixed = [shape for _, shape in water_areas(dict(water=water_map(api).get(key, [])))]
    for tile in scene["tiles"].values():
        for wall in tile.get("slopeWalls", []):
            edges = np.asarray(wall["rows"]) * 0.01
            for first in (1, 4, 7):
                fixed.append(sh.LineString(edges[:, [first, first + 2]]))
    # 保留结构支座和桥下工作区。顶板已经由完整铺装投影保护。
    for _, _, parts in models(drawn / (key + ".rendered"), (2, 3)):
        matrices = parts.reshape(-1, 4, 4)
        scale = np.abs(matrices[:, :3, :3]).sum(axis=1)
        keep = (scale[:, 1] > 1.7) & (np.minimum(scale[:, 0], scale[:, 2]) > 0.48)
        if not keep.any():
            continue
        centers = matrices[keep, 3, :3]
        reach = scale[keep] * 0.5
        fixed.extend(sh.box(*(centers - reach)[:, [0, 2]].T, *(centers + reach)[:, [0, 2]].T))
    return [
        (protected, 0.7),
        (trains, 1.5),
        (sh.STRtree(sh.points(tube[:, [0, 2]])) if len(tube) else None, 5.0),
        (neighboring_surfaces(plan["sites"]), 0.15),
        (sh.STRtree(fixed) if fixed else None, 0.45),
        (sh.STRtree(sh.points(np.vstack(trees))) if trees else None, 0.36),
    ]


def fits(edge, height, normal, width, rise, nearby):
    breaks = np.diff(np.r_[False, width >= 1.13, False].astype(int))
    for start, end in zip(np.flatnonzero(breaks > 0), np.flatnonzero(breaks < 0), strict=True):
        if end - start < 2:
            continue
        ids = slice(start, end + 1)
        span = norm(np.diff(edge[ids], axis=0)).sum()
        if span < 11.5 or np.max(rise[ids]) < (0.68 if np.any(nearby[ids]) else 2.8):
            continue
        # 坡脚在可用范围内随山坡外形略微退让，不把全部坡面切成等宽的直条。
        x, z = edge[ids].T
        scale = 0.91 + 0.055 * np.sin(x * 0.18 + z * 0.07) + 0.035 * np.sin(z * 0.25 - x * 0.1)
        reach = taper(width, start, end) * scale
        if np.max(reach) < 2.4 or np.mean(reach) < 1.85:
            continue
        tops = edge[ids] - normal[ids] * 0.12
        feet = edge[ids] + normal[ids] * reach[:, None]
        coords = cross_sections(tops, feet)
        yield coords, height[ids], reach, span


def plant_verges(candidates: list[RoadBank], pavement, limits):
    """宽坡中段成簇种植。4.4 米的净距包住阔叶冠幅和风摆，树根落在保留的网格顶点。"""
    if not candidates:
        return
    points = []
    records = []
    for bank in candidates:
        row = bank.vertices.reshape(-1, 5, 3)
        middle = row[:, 2]
        height = np.abs(row[:, 1, 1] - row[:, 3, 1])
        breadth = norm(row[:, 1, :][:, [0, 2]] - row[:, 3, :][:, [0, 2]])
        keep = (bank.profiles[:, 9] > 28) & (bank.width > 8.6) & (height < 1.12 * breadth)
        keep &= middle[:, 1] > bank.ground[:, 2] + 0.30
        for i in np.flatnonzero(keep):
            points.append(middle[i, [0, 2]])
            records.append((bank.profiles, i))
    if not points:
        return
    locations = np.array(points)
    roots = sh.points(locations)
    valid = np.ones(len(roots), bool)
    # 三角网的索引记录外包矩形。斜向路面的矩形可能比实际边缘多伸出几米。
    i, j = pavement.tree.query(roots, predicate="dwithin", distance=4.5)
    nearby = sh.polygons(pavement.faces[j][:, :, [0, 2]])
    valid[i[sh.dwithin(roots[i], nearby, 4.5)]] = False
    for index, margin in limits:
        if index is None:
            continue
        ids = np.flatnonzero(valid)
        hits = index.query(roots[ids], predicate="dwithin", distance=max(margin, 4.4))[0]
        valid[ids[hits]] = False
    # 用同一投影中的间距控制相邻坡段和转弯内侧，避免跨地块重复放置。
    trees = sh.STRtree(roots)
    for k in np.flatnonzero(valid):
        if valid[k]:
            profiles, row = records[k]
            profiles[row, 9] |= 128
            valid[trees.query(roots[k], predicate="dwithin", distance=6.7)] = False


def open_lengths(coords, occupied):
    """两条长路堤只在一端相触时，裁掉相邻断面之间的冲突段，保留其余空地。"""
    quads = sh.polygons(
        np.stack((coords[:-1, 0], coords[1:, 0], coords[1:, -1], coords[:-1, -1]), axis=1)
    )
    free = np.ones(len(quads), bool)
    for surface in occupied:
        free &= ~sh.dwithin(quads, surface, 0.16)
    boundaries = np.diff(np.r_[False, free, False].astype(int))
    for start, stop in zip(
        np.flatnonzero(boundaries > 0), np.flatnonzero(boundaries < 0), strict=True
    ):
        if stop - start >= 2:
            yield slice(start, stop + 1)


def high_banks(api, key, scene, plan, drawn, pavement, protected, trains, tube, patches):
    stats = Counter()
    land = Ground(scene["tiles"])
    rail = cKDTree(sh.get_coordinates(trains.geometries[::4]))
    pairs = high_edges(scene, plan, rail, land)
    stats["edges"] = len(pairs)
    selection = sections(pairs)
    if not selection:
        return stats, []
    edge, heights, normal, connected = selection
    # 初筛使用原高程。最终的每一个坡脚、坡肩均重新从裁切后的地面求交。
    floor = land.heights(edge)
    rise = heights - floor
    nearby = rail.query(edge, distance_upper_bound=NEAR_TRACK)[0] < NEAR_TRACK
    limit = np.where(nearby[:-1] & nearby[1:], 0.51, 1.17)
    valid = connected & (np.minimum(rise[:-1], rise[1:]) > limit)
    starts = np.flatnonzero(valid)
    stats["candidates"] = len(starts)
    if not len(starts):
        return stats, []
    cells = np.column_stack([starts, starts + 1])
    target = np.clip(rise[cells].mean(axis=1) * 1.46 + 1.17, 1.15, 25.0)
    local = target < 4.1
    target[local] += (4.1 - target[local]) * 0.35
    limits = obstacles(api, key, scene, plan, drawn, protected, trains, tube)
    width = np.zeros(len(connected))
    width[starts] = free_width(edge, normal, cells, target, pavement, limits)
    runs = list(fits(edge, heights, normal, width, rise, nearby))
    stats["free"] = len(runs)
    if not runs:
        return stats, []
    probes = np.concatenate([coords.reshape(-1, 2) for coords, *_ in runs])
    ground = ground_levels(drawn / (key + ".ground"), scene["tiles"], probes, margin=2).reshape(
        -1, 5
    )

    def candidate(coords, levels, reach, span, raw):
        if not np.all(np.isfinite(raw)):
            stats["openGround"] += 1
            return
        footprint = sh.Polygon(np.vstack([coords[:, 0], coords[::-1, -1]]))
        if not footprint.is_valid or footprint.area < 18.0:
            stats["corners"] += 1
            return
        mesh = shape(coords, raw, levels, reach)
        if not mesh:
            stats["fold"] += 1
            return
        xyz, indices, _ = mesh
        _, _, area, gap, _ = intersect(xyz[indices], pavement)
        if np.any((area > 0.000001) & (gap < 0.12)):
            stats["paving"] += 1
            return
        return RoadBank(footprint, *mesh, levels, reach, span, raw)

    candidates = []
    cursor = 0
    for coords, levels, reach, span in runs:
        raw = ground[cursor : cursor + len(coords)]
        cursor += len(coords)
        bank = candidate(coords, levels, reach, span, raw)
        if bank:
            candidates.append(bank)

    # 两幅路都可向同一片沟地放坡时，按实际可绿化面积保留一层，避免共面闪动。
    footprints = [bank.footprint for bank in candidates]
    index = sh.STRtree(footprints)
    claimed = {}
    retained = []
    for i in np.argsort(-sh.area(footprints), kind="stable"):
        footprint = footprints[i]
        neighbors = index.query(footprint, predicate="dwithin", distance=0.15)
        occupied = [part for neighbor in neighbors for part in claimed.get(neighbor, ())]
        occupied = [part for part in occupied if footprint.dwithin(part, 0.15)]
        if not occupied:
            claimed[i] = [footprint]
            retained.append(candidates[i])
            continue
        stats["overlap"] += 1
        original = candidates[i]
        profiles = original.profiles
        coords = cross_sections(profiles[:, :2] * 0.001, profiles[:, 2:4] * 0.001)
        for portion in open_lengths(coords, occupied):
            part = coords[portion]
            span = norm(np.diff(part[:, 0], axis=0)).sum()
            if span < 11.5 or np.max(original.width[portion]) < 2.4:
                continue
            bank = candidate(
                part,
                original.road[portion],
                original.width[portion],
                span,
                original.ground[portion],
            )
            if bank and not any(bank.footprint.dwithin(other, 0.15) for other in occupied):
                stats["trimmed"] += 1
                retained.append(bank)
                claimed.setdefault(i, []).append(bank.footprint)
    retained = seat_shoulders(retained, pavement, stats)
    retained = seat_banks(retained, drawn / (key + ".ground"), stats)
    plant_verges(retained, pavement, limits)
    rows = []
    for bank in retained:
        patches.append_profiles(bank.vertices, bank.profiles)
        middle = bank.vertices.reshape(-1, 5, 3)[len(bank.width) // 2, 0]
        rows.append(
            dict(
                center=middle.round(2).tolist(),
                faces=len(bank.faces),
                plants=int(np.count_nonzero(bank.profiles[:, 9] & 128)),
                area=round(bank.footprint.area, 2),
                length=round(float(bank.length), 2),
                width=round(float(bank.width.max()), 2),
                rise=round(float(np.max(bank.road - bank.ground[:, 0])), 2),
            )
        )
    return stats, rows


def summary(stats, rows):
    return dict(
        **stats,
        runs=len(rows),
        length=round(sum(n["length"] for n in rows), 2),
        area=round(sum(n["area"] for n in rows), 2),
        faces=sum(n["faces"] for n in rows),
        plants=sum(n["plants"] for n in rows),
        lowBanks=sum(n["rise"] < 2.8 for n in rows),
        maxWidth=max((n["width"] for n in rows), default=0.0),
    )
