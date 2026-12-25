"""只在 OSM 确认的近景路端布设路侧标志。以游戏的实际路堑、铺装和实体构件为准。"""

from argparse import ArgumentParser
from collections import Counter
import math
from pathlib import Path
import shutil

import numpy as np
from scipy.spatial import cKDTree
import shapely as sh

from obstacles import plants, polygons
from rendered import ground_levels, models, rails
from sources import terminal_use
from streets import StreetMap
from survey import read, save
from topology import Terminals


def avoid_models(filename, candidates, blocked):
    """使用完整道路、桥底、路缘和路灯的水平包围盒留出安全区。"""
    for kind, _, group in models(filename, (0, 1, 2, 3, 4, 5)):
        if kind in (0, 1):
            xy = group[:, :, [0, 2]]
            lo, hi = xy.min(axis=1), xy.max(axis=1)
        else:
            matrices = group.reshape(-1, 4, 4)
            center = matrices[:, 3, [0, 2]]
            half = np.abs(matrices[:, :3, :]).sum(axis=1)[:, [0, 2]] * 0.5
            lo, hi = center - half, center + half
        # 包围盒先剔除大部分构件，只有接近候选柱脚的路面才需要精确求距。
        i, j = candidates.query(sh.box(*lo.T, *hi.T))
        if not len(j):
            continue
        if kind in (0, 1):
            used = ~blocked[j]
            i, j = i[used], j[used]
            outline = sh.polygons(xy[i])
            j = j[sh.intersects(outline, candidates.geometries[j])]
        blocked[j] = True


BRACKET = 1.03


def guard_rims(plan):
    """圆头护栏的路缘来自真实侧面。跨地块时，同一顶点只保留一根支架。"""
    records = []
    for patch in plan["tiles"].values():
        sides = np.asarray(patch["sides"], int).reshape(-1, 5)
        protected = ((sides[:, 4] & 5) != 0) & ((sides[:, 4] & 2) == 0)
        if not np.any(protected):
            continue
        nodes = np.unique(sides[protected, :2])
        points = np.asarray(patch["points"]).reshape(-1, 7)
        records.append(points[nodes, :3] * [1 / 256, 0.001, 1 / 256])
    if not records:
        return None
    vertices = np.vstack(records)
    return cKDTree(vertices[:, [0, 2]]), vertices


def along_shoulder(net, node, row, end):
    """临近轨道时沿原路向后找柱脚。长距离按折线量取，不能把末端切线伸到路中。"""
    count = int(net.tail[row] - net.head[row])
    for step in range(min(count, 24)):
        near = node + (1 - 2 * end) * step
        distance = abs(net.m[near] - net.m[node])
        if distance >= 36:
            break
        edge = net.seg[near - end]
        if edge < 0:
            break
        direction = net.dir[edge] * (2 * end - 1)
        if not step:
            for amount in (1.55, 0.4, 2.66, 4.22):
                if amount <= net.len[edge] + 0.3:
                    yield near, net.xy[near] - direction * amount, direction
        elif distance >= 4.75:
            yield near, net.xy[near], direction


def choices(net, endpoints, plan):
    points, entries = [], []
    rims = guard_rims(plan)
    levels = net.input + np.asarray(plan["delta"]) * 0.001
    for node in endpoints.turn:
        row = int(net.owner[node])
        elevated = net.bridge[node]
        if row in endpoints.hidden or node in net.court_entries:
            continue
        if net.exposed[node] >= (1050 if elevated else 430):
            continue
        pos = net.xy[node]
        d, src = net.osm.query(pos + net.offset)
        if d >= 0.15 or len(net.arms[src]) != 1:
            continue
        way, tags, k, coords = net.arms[src][0]
        if k not in (0, len(coords) - 1):
            continue
        last = k == len(coords) - 1
        role = tags.get("atNode", [None, None])[int(last)]
        purpose = terminal_use(tags, last)
        bays = next(
            (
                area
                for area in plan.get("endAreas", [])
                if area["row"] == row
                and area["end"] == int(node == net.tail[row])
                and area["role"] == "parking"
            ),
            None,
        )
        if bays:
            purpose = dict(kind="parking_aisle")
        if role and role[1] != "parking_entrance" and not purpose.get("works"):
            continue
        if tags.get("noexit") == "no" or tags.get("access") == "no":
            continue
        major = tags["highway"].removesuffix("_link") in (
            "primary",
            "secondary",
            "tertiary",
            "trunk",
            "motorway",
        )
        marked = major or purpose.get("works") or purpose.get("parkingNode")
        if not (marked or elevated) and tags["highway"] not in (
            "residential",
            "living_street",
            "service",
            "unclassified",
            "road",
        ):
            continue
        if net.exposed[node] <= 19.0 and not marked:
            continue
        end = int(node == net.tail[row])
        direction = net.dir[endpoints.edges[node]] * (2 * end - 1)
        if rims and (net.exposed[node] < 430 or elevated):
            # 车库入口通常正对楼体，优先保留原外墙，在圆弧两侧寻找第二落点。
            options = (0, 1, -1, 2, -2, 3, -3) if elevated else (0,)
            side = direction[[1, 0]] * [-1.0, 1.0]
            for step in options:
                angle = step * math.pi / 10
                normal = direction * math.cos(angle) + side * math.sin(angle)
                tip = (
                    pos
                    + direction * math.cos(angle) * min(3.8, net.half[node])
                    + side * math.sin(angle) * net.half[node]
                )
                distance, index = rims[0].query(tip)
                x, y, z = rims[1][index]
                if distance >= 0.012 or abs(y - levels[node]) >= 0.85:
                    continue
                # 依附外缘的托臂向外伸，不在车道中央或两条道路之间设柱。
                location = np.array([x, z]) + normal * BRACKET
                heading = round(math.atan2(-normal[0], -normal[1]), 6)
                points.append(location.round(3))
                entries.append((node, row, end, way, purpose, heading, node, float(y)))
        if elevated:
            continue
        for anchor, center, travel in along_shoulder(net, node, row, end):
            if anchor != node and not marked:
                break
            side = travel[[1, 0]] * [-1.0, 1.0]
            heading = round(math.atan2(-travel[0], -travel[1]), 6)
            shoulders = (bays["depth"] + 1.64, 4.48, 2.4) if bays else (1.21,)
            for setback in shoulders:
                for turn in (1, -1):
                    point = center + side * turn * (net.half[anchor] + setback)
                    points.append(point.round(3))
                    entries.append((node, row, end, way, purpose, heading, anchor, None))
    return np.asarray(points), entries


def rail_keepout(net, points, entries, plan):
    """一般路端留出 16 米。沿高架分幅的干路另按双向实测轨道、站台和扫过面核对。"""
    distance, nearest = net.rail_tree.query(points)
    blocked = distance < 16.0
    if len(net.avenue):
        return blocked
    candidate = np.flatnonzero(blocked & (distance > 6.1))
    if not len(candidate):
        return blocked
    levels = net.input + np.asarray(plan["delta"]) * 0.001
    available = []
    for i in candidate:
        node, _, _, _, _, _, anchor, mount = entries[i]
        if mount is not None or net.rank[node] < 2 or net.exposed[node] > 16:
            continue
        if net.rails[nearest[i], 1] < levels[anchor] + 8.5:
            continue
        nearby = net.rails[net.rail_tree.query_ball_point(points[i], 16.0)]
        separation = np.linalg.norm(nearby[:, [0, 2]] - points[i], axis=1)
        if np.all(separation > nearby[:, 3] + 2.15) and np.all(
            nearby[:, 1] > levels[anchor] + 8.25
        ):
            available.append(i)
    if available:
        sweep, _ = rails(net.survey / (net.line + ".corridor"))
        index = sh.STRtree(sh.polygons(sweep[:, :, [0, 2]]))
        if len(sweep):
            gaps = index.query_nearest(
                sh.points(points[available]), return_distance=True, all_matches=False
            )
            for idx, clearance in zip(gaps[0][0], gaps[1], strict=True):
                if clearance > 3.82:
                    blocked[available[idx]] = False
    return blocked


def locate(net, endpoints, api, source, drawn, plan):
    line = net.line
    points, entries = choices(net, endpoints, plan)
    if not len(points):
        return Counter()
    sites = plan.setdefault("sites", {})
    if any(v.get("signs") for v in sites.values()):
        raise ValueError("路端标志已生成，请使用未加路牌的铺装副本")
    # 所有路牌都留在轨道和电车大道的外侧。正反向检查共用同一批柱脚。
    keepout = sh.buffer(sh.points(points), 0.72, quad_segs=4)
    tree = sh.STRtree(keepout)
    blocked = rail_keepout(net, points, entries, plan)
    buildings = read(source / (line + ".sites.gz"))
    if buildings:
        footprints = polygons(buildings)
        _, idx = tree.query(footprints, predicate="dwithin", distance=0.58)
        blocked[idx] = True
        closest = sh.STRtree(footprints)
        ends = sh.points(net.xy[[item[0] for item in entries]])
        ii, _ = closest.query(ends, predicate="dwithin", distance=5.0)
        # 贴近楼门的普通支路不设断头路牌。停车入口和在建路段仍需按实际柱脚判断。
        ordinary = np.asarray(
            [
                not (
                    entry[4].get("parkingNode")
                    or entry[4].get("works")
                    or entry[4]["kind"] == "parking_aisle"
                )
                for entry in entries
            ]
        )
        blocked[ii[ordinary[ii]]] = True
    for _, _, _, rows in plants(api, line, net.tiles):
        idx = np.flatnonzero(~blocked)
        if not len(idx):
            return Counter()
        near = cKDTree(rows[:, [0, 2]]).query(points[idx], distance_upper_bound=1.73)[0]
        blocked[idx[np.isfinite(near)]] = True
    for suffix in (".rendered", ".substructure"):
        avoid_models(drawn / (line + suffix), tree, blocked)
    ids = np.flatnonzero(~blocked)
    if not len(ids):
        return Counter()
    probes = points[ids, None] + np.array(
        [[0.0, 0.0], [0.25, 0.0], [-0.25, 0.0], [0.0, 0.25], [0.0, -0.25]]
    )
    floor = ground_levels(drawn / (line + ".ground"), net.tiles, probes.reshape(-1, 2)).reshape(
        -1, 5
    )
    heights = net.input + np.asarray(plan["delta"]) * 0.001
    used = set()
    signs = []
    result = Counter()
    for i, ground in zip(ids, floor, strict=True):
        node, row, end, way, purpose, heading, anchor, mounted = entries[i]
        if node in used:
            continue
        if mounted is None:
            if not np.isfinite(ground).all() or np.ptp(ground) > 0.25:
                continue
            if abs(heights[anchor] - ground[0]) > 1.06:
                continue
            base = ground[0]
        else:
            if np.any(ground > mounted - 0.62):
                continue
            base = mounted
        location = points[i]
        if any(np.linalg.norm(location - p) < 10 for p in signs):
            continue
        key = net.names[net.tile[endpoints.edges[node]]]
        record = dict(
            row=row,
            end=end,
            way=way,
            **purpose,
            sign=[float(location[0]), round(float(base), 3), float(location[1]), heading],
        )
        if mounted is not None:
            record["bracket"] = BRACKET
            result["mounted"] += 1
        sites.setdefault(key, {}).setdefault("signs", []).append(record)
        signs.append(location)
        label = "constructionSigns" if purpose.get("works") else "deadEndSigns"
        result["parkingSigns" if purpose["kind"] == "parking_aisle" else label] += 1
        used.add(node)
    return result


def verify_signs(scene, plan, drawn, line, paving):
    """复查量化后实际绘制的柱脚以及标志牌的完整外挑宽度。"""
    markers = [post for data in plan.get("sites", {}).values() for post in data.get("signs", [])]
    parking = sum(1 for post in markers if post["kind"] == "parking_aisle")
    works = sum(1 for post in markers if post.get("works"))
    report = dict(
        parkingSigns=parking,
        constructionSigns=works,
        deadEndSigns=len(markers) - parking - works,
        mounted=sum("bracket" in post for post in markers),
        conflicts=0,
    )
    if not markers:
        return report
    owners = {(post["row"], post["end"]) for post in markers}
    if len(owners) != len(markers):
        raise ValueError(f"{line} 同一支路尽端重复设牌")
    centers = np.array([post["sign"][:3] for post in markers])
    xz = centers[:, [0, 2]]
    attached = np.asarray(["bracket" in item for item in markers])
    if not np.all(attached):
        actual = ground_levels(drawn / (line + ".ground"), scene["tiles"], xz[~attached])
        if not np.all(np.isfinite(actual)) or np.max(abs(actual - centers[~attached, 1])) > 0.001:
            raise ValueError(f"{line} 路牌底座不在地面上")
    if np.any(attached):
        check_brackets(markers, plan, drawn / (line + ".rendered"))
    footings = []
    for _, _, group in models(drawn / (line + ".rendered"), (3,)):
        matrices = group.reshape(-1, 4, 4)
        size = np.linalg.norm(matrices[:, :3, :3], axis=2)
        choose = np.all(abs(size - [0.159, 0.36, 0.159]) < 0.0001, axis=1)
        if choose.any():
            footings.extend(matrices[choose, 3, :3])
    if not footings:
        raise ValueError(f"{line} 没有绘制路端标志")
    separation = cKDTree(footings).query(centers + [0.0, 0.126, 0.0])[0]
    if np.max(separation) > 0.003:
        raise ValueError(f"{line} 路牌没有随对应地块载入")
    envelope = sh.buffer(sh.points(xz), 0.54, quad_segs=6)
    i, j = paving.tree.query(envelope)
    hit = sh.intersects(envelope[i], sh.polygons(paving.faces[j][:, :, [0, 2]]))
    report["conflicts"] = len(np.unique(i[hit]))
    return report


def check_brackets(markers, plan, filename):
    """从实际矩阵恢复外挑托臂的内端，要求贴住真实护栏外缘，禁止空中立柱。"""
    anchors = []
    for _, _, group in models(filename, (2,)):
        matrices = group.reshape(-1, 4, 4).astype(float)
        size = np.linalg.norm(matrices[:, :3, :3], axis=2)
        choose = np.all(abs(size - [0.284, 0.152, BRACKET + 0.18]) < 0.0001, axis=1)
        anchors.extend(matrices[choose])
    expected = [item["sign"] for item in markers if "bracket" in item]
    if len(anchors) != len(expected):
        raise ValueError("桥缘标志托臂数量与实际模型不一致")
    targets = np.asarray(expected)[:, :3]
    parts = np.asarray(anchors)
    span = parts[:, 2, :3] / (BRACKET + 0.18)
    pole = parts[:, 3, :3] - span * (BRACKET * 0.5 - 0.09) + [0.0, 0.11, 0.0]
    if cKDTree(pole).query(targets)[0].max() > 0.004:
        raise ValueError("桥缘标志立柱未落在托臂上")
    contact = pole + span * BRACKET
    _, rims = guard_rims(plan)
    if cKDTree(rims).query(contact)[0].max() > 0.004:
        raise ValueError("标志托臂没有连接实际护栏外缘")


def main():
    parser = ArgumentParser()
    for key in ("api", "source", "plans", "drawn", "dest"):
        parser.add_argument(key, type=Path)
    parser.add_argument("lines", nargs="+")
    args = parser.parse_args()
    args.dest.mkdir(exist_ok=False)
    for line in args.lines:
        net = StreetMap(args.api, args.source, line)
        ends = Terminals(net)
        original = args.plans / (line + ".gz")
        plan = read(original)
        if len(plan["delta"]) != len(net.xy) or ends.unresolved:
            raise ValueError(f"{line} 端点与底图不一致")
        labels = locate(net, ends, args.api, args.source, args.drawn, plan)
        result = args.dest / original.name
        if labels:
            save(result, plan)
        else:
            shutil.copyfile(original, result)
        print(line, len(ends.turn), dict(labels), flush=True)


if __name__ == "__main__":
    main()
