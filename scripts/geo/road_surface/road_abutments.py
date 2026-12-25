"""路堤转高架的桥台前墙及挡墙脚。用实绘的梁底和路缘端点封闭断面，不跨过下层车道。"""

import numpy as np
from scipy.spatial import cKDTree
import shapely as sh

from lane_contact import surface_levels
from obstacles import plants, polygons
from portal_pack import plots_in_use, protect_sites
from rendered import ground_levels, models, Rendered
from sources import read
from streets import dot, norm, unit
from tunnel_space import TunnelSpace
from wall_limits import over_traffic


def walls(filename):
    """读取外侧竖板的两个上端和两个下端。窄压顶、护栏和折面不作承托。"""
    retaining, decks, keys = [], [], []
    for _, key, triangles in models(filename, (1,)):
        if len(triangles) < 2:
            continue
        upright = triangles[:-1, 0, 1] - triangles[:-1, 2, 1] > 0.86
        upright &= np.all(triangles[:-1, 0, [0, 2]] == triangles[:-1, 2, [0, 2]], axis=1)
        ids = np.flatnonzero(upright)
        a, b = triangles[ids], triangles[ids + 1]
        common = np.all(a[:, 2] == b[:, 0], axis=1) & np.all(a[:, 1] == b[:, 1], axis=1)
        common &= np.all(a[:, 1, [0, 2]] == b[:, 2, [0, 2]], axis=1)
        if not common.any():
            continue
        face = np.concatenate([a[common], b[common, 2:3]], axis=1)
        height = face[:, :2, 1] - face[:, 2:, 1]
        slab = np.all(abs(height - 0.9) < 0.001, axis=1)
        if slab.any():
            decks.append(face[slab, :2].reshape(-1, 3))
        ground = np.min(height, axis=1) > 1.45
        if ground.any():
            retaining.append(face[ground])
            keys.append(np.full(ground.sum(), key, int))
    sides = np.vstack(retaining).astype(float) if retaining else np.empty((0, 4, 3))
    lower = np.vstack(decks).astype(float) if decks else np.empty((0, 3))
    return sides, np.concatenate(keys) if keys else np.empty(0, int), lower


def paired_walls(blocks, keys, decks):
    """桥两侧的挡墙必须大致平行。取紧贴梁端的外墙，拒绝在两座并行桥之间接板。"""
    if not len(blocks) or not len(decks):
        return
    anchors = blocks[:, :2].reshape(-1, 3)
    distance, nearest = cKDTree(decks).query(anchors, distance_upper_bound=0.45)
    ids = np.flatnonzero(np.isfinite(distance))
    if not len(ids):
        return
    top = anchors[ids].copy()
    top[:, 1] = decks[nearest[ids], 1]
    wall = ids // 2
    forward = unit((anchors[ids] - anchors[ids ^ 1])[:, [0, 2]])
    positions = top[:, [0, 2]]
    i, j = cKDTree(positions).query_pairs(25.0, output_type="ndarray").T
    length = norm(positions[j] - positions[i])
    along = unit(positions[j] - positions[i])
    valid = (length > 2.66) & (abs(top[i, 1] - top[j, 1]) < 0.17 * length)
    valid &= dot(forward[i], forward[j]) > 0.76
    valid &= np.maximum(abs(dot(forward[i], along)), abs(dot(forward[j], along))) < 0.49
    order = np.flatnonzero(valid)
    for k in order[np.argsort(length[order])]:
        a, b = i[k], j[k]
        yield int(keys[wall[a]]), top[[a, b]]


def abutment_rows(blocks, keys, decks, pavement):
    chosen = []
    labels = []
    # 逐段测整个断面。横跨相邻匝道的空隙或跨到另一层的匹配会缺少路面支承。
    for tile, points in paired_walls(blocks, keys, decks):
        a, b = points
        length = norm((b - a)[None, [0, 2]])[0]
        margin = min(0.16, 0.33 / length)
        count = int(np.ceil(length / 0.32)) + 1
        samples = a + (b - a) * np.linspace(margin, 1.0 - margin, count)[:, None]
        i, j = pavement.tree.query(sh.points(samples[:, [0, 2]]))
        surface = surface_levels(samples, pavement.faces, i, j)
        if not np.isfinite(surface).all() or np.max(abs(surface - samples[:, 1])) > 0.31:
            continue
        labels.append(tile)
        chosen.append(points)
    return np.asarray(labels, int), np.asarray(chosen).reshape(-1, 2, 3)


def wall_feet(net, drawn, blocks, keys):
    """开挖后地面可能在两个端点之间下凹。只有确实外露的墙脚向下延伸。"""
    base = blocks[:, 2:]
    if not len(base):
        return keys, base, np.empty(0)
    center = base.mean(axis=1)
    raw = net.ground.heights(center[:, [0, 2]])
    ids = np.flatnonzero(center[:, 1] > raw - 0.82)
    if not len(ids):
        return keys[ids], base[ids], np.empty(0)
    a, b = base[ids, 0:1], base[ids, 1:2]
    samples = a + (b - a) * np.linspace(0, 1, 7)[None, :, None]
    heights = ground_levels(
        drawn / (net.line + ".ground"), net.tiles, samples[:, :, [0, 2]].reshape(-1, 2), margin=4.0
    ).reshape(-1, 7)
    visible = np.max(samples[:, :, 1] - heights, axis=1)
    keep = np.isfinite(visible) & (visible > 0.035) & (visible < 5.0)
    return keys[ids[keep]], base[ids[keep]], visible[keep] + 0.38


def free_space(net, edges, bottom, paving, *, footing=False):
    if not len(edges):
        return np.empty(0, bool)
    xz = edges[:, :, [0, 2]]
    keep = ~over_traffic(paving, paving.tree, xz, edges[:, :, 1], bottom, 0.25)
    centers = xz.mean(axis=1)
    half = norm(xz[:, 1] - centers)
    # 桥台和墙根不延伸到地铁站台及轨道净空中。轨道附近的断面只保留原来的梁底。
    keep &= net.rail_tree.query(centers)[0] > half + 12.0
    if len(net.avenue):
        keep &= cKDTree(net.avenue[:, [0, 2]]).query(centers)[0] > half + 21.0
    tube = net.survey / (net.line + ".tunnels")
    if tube.is_file() and tube.stat().st_size:
        if footing:
            # 挡墙脚贴合原有墙体，量其完整高度。仅在墙脚位于仰拱以下或拱顶以上、
            # 挡墙与洞壁水平分离时接地。还要保留边界以外的最后一段洞内模型。
            space = TunnelSpace(tube, reach=np.inf)
            low = bottom.min(axis=1) - 0.5
            high = edges[:, :, 1].max(axis=1) + 0.5
            keep &= ~space.blocked(sh.linestrings(xz), low, high, 0.4)
        else:
            axis = np.fromfile(tube, "<f8").reshape(-1, 8)
            keep &= cKDTree(axis[:, [0, 2]]).query(centers)[0] > half + 7.5
    return keep


def pack(sites, net, name, labels, points, bottom, keep):
    count = 0
    occupied = []
    for i in np.flatnonzero(keep):
        top = points[i]
        if name == "abutments":
            edge = sh.LineString(top[:, [0, 2]])
            if any(edge.distance(prior) < 0.35 for prior in occupied):
                continue
            occupied.append(edge)
        # 保留已上传到显卡的两个端点位置，不能在数十千米外人为再错开半个像素。
        row = np.rint(np.column_stack([top, bottom[i]]) * 1000).astype(int).ravel()
        label = net.names[labels[i]]
        sites.setdefault(label, {}).setdefault(name, []).extend(row.tolist())
        count += 1
    return count


def foundations(net, drawn, plan, api):
    filename = drawn / (net.line + ".rendered")
    blocks, keys, decks = walls(filename)
    pavement = Rendered(filename)
    sites = plan.setdefault("sites", {})
    if any("abutments" in site or "wallFeet" in site for site in sites.values()):
        raise ValueError(f"{net.line} 桥台已经生成")
    labels, points = abutment_rows(blocks, keys, decks, pavement)
    rows = plots_in_use(read(net.survey / (net.line + ".sites.gz")), plan)
    protected = protect_sites(plan, polygons(rows) if rows else [])
    total = 0
    if len(labels):
        a, b = points[:, 0:1], points[:, 1:2]
        samples = a + (b - a) * np.linspace(0, 1, 25)[None, :, None]
        ground = ground_levels(
            drawn / (net.line + ".ground"),
            net.tiles,
            samples[:, :, [0, 2]].reshape(-1, 2),
            margin=4.0,
        ).reshape(-1, 25)
        depth = np.max(samples[:, :, 1] - ground, axis=1) + 0.46
        top = points.copy()
        top[:, :, 1] -= 0.845
        bottom = points[:, :, 1] - depth[:, None]
        keep = free_space(net, points, bottom, pavement)
        keep &= np.isfinite(ground).all(axis=1) & (depth > 1.8) & (depth < 83.0)
        # 新增的桥台位于车道以下。桥上路面能够跨过低矮建筑时，桥台仍不能切入楼内。
        edges = sh.linestrings(top[:, :, [0, 2]])
        if protected is not None:
            keep[protected.query(edges, predicate="dwithin", distance=0.16)[0]] = False
        nearby = sh.STRtree(edges)
        for _, _, _, data in plants(api, net.line, net.tiles):
            hits = nearby.query(sh.points(data[:, [0, 2]]), predicate="dwithin", distance=0.32)
            keep[hits[1]] = False
        total = pack(sites, net, "abutments", labels, top, bottom, keep)
    labels, points, drop = wall_feet(net, drawn, blocks, keys)
    bottom = points[:, :, 1] - drop[:, None]
    keep = free_space(net, points, bottom, pavement, footing=True)
    if len(points):
        # 比较墙脚自身，不使用桥面到下层道路的 3.9 米筛选高度。
        borders = sh.linestrings(points[:, :, [0, 2]])
        i, j = pavement.tree.query(borders, predicate="dwithin", distance=0.11)
        close = (pavement.hi[j, 1] + 4.42 > bottom[i].min(axis=1)) & (
            pavement.lo[j, 1] < points[i, :, 1].max(axis=1) + 0.14
        )
        keep[i[close]] = False
        if protected is not None:
            keep[protected.query(borders, predicate="dwithin", distance=0.08)[0]] = False
    fixed = pack(sites, net, "wallFeet", labels, points, bottom, keep)
    return dict(abutments=total, feet=fixed, exposed=len(labels))


def verify_foundations(plan, scene, drawn, line, source=None):
    """从最终单精度侧墙中找出桥台和补齐的墙脚，复查每块板底两端及中间的埋深。"""
    pending = {}
    report = dict(abutments=0, wallFeet=0, vertices=0, gaps=0, tunnel=0, failures=0)
    for tile, key in enumerate(scene["tiles"]):
        site = plan.get("sites", {}).get(key, {})
        rows = []
        for field in ("abutments", "wallFeet"):
            batch = site.get(field, [])
            if len(batch) % 8:
                raise ValueError(f"{line} {key} 的桥台断面长度不符")
            report[field] += len(batch) // 8
            rows.extend(batch)
        if rows:
            data = np.asarray(rows).reshape(-1, 2, 4) * 0.001
            top = data[:, :, :3]
            bottom = data[:, :, [0, 3, 2]]
            pending[tile] = np.concatenate([top, bottom], axis=1).astype(np.float32)
    if not pending:
        return report
    bases, crowns = [], []
    for _, tile, triangles in models(drawn / (line + ".rendered"), (1,)):
        if tile not in pending:
            continue
        expected = pending.pop(tile)
        ids = np.array([[0, 1, 2], [2, 1, 3]])
        actual = triangles[: 2 * len(expected)]
        if not np.allclose(actual, expected[:, ids].reshape(-1, 3, 3), rtol=0.0, atol=0.00002):
            raise ValueError(f"{line} 地块 {tile} 的桥台或墙脚与图层不一致")
        bases.append(actual[1::2, ::2].astype(float))
        crowns.append(actual[::2, :2, 1].max(axis=1))
    if pending:
        raise ValueError(f"{line} 桥台没有随道路载入")
    feet = np.concatenate(bases)
    if source is not None and line not in ("dl201", "dl202"):
        space = TunnelSpace(source / (line + ".tunnels"), reach=np.inf)
        borders = sh.linestrings(feet[:, :, [0, 2]])
        blocked = space.blocked(borders, feet[:, :, 1].min(axis=1), np.concatenate(crowns), 0.1)
        report["tunnel"] = int(blocked.sum())
    points = feet[:, :1] + (feet[:, 1:] - feet[:, :1]) * np.linspace(0, 1, 7)[None, :, None]
    samples = points.reshape(-1, 3)
    terrain = ground_levels(
        drawn / (line + ".ground"), scene["tiles"], samples[:, [0, 2]], margin=4.0
    )
    if not np.isfinite(terrain).all():
        raise ValueError(f"{line} 桥台墙脚缺少地面")
    depth = terrain - samples[:, 1]
    report["vertices"] = len(samples)
    report["embedment"] = round(float(depth.min()), 4)
    report["gaps"] = int(np.sum(depth < 0.12))
    report["failures"] = report["gaps"] + report["tunnel"]
    return report
