"""沿原始运营股道从头走到尾，核对中间节点、明示桥段和不宜按距离匹配的返程区间。"""

from argparse import ArgumentParser
from collections import Counter, defaultdict
from pathlib import Path
import csv

import numpy as np
import orjson
import osmium as osm
from pyproj import Transformer
from shapely import STRtree, linestrings, points

from bridge_directions import PAIRS
from bridge_inventory import elevated_hint, read


def raw_network(file_name, pairs):
    route_ids = {ref for pair in pairs.values() for ref in pair}
    members = {}
    relations = osm.FileProcessor(str(file_name), osm.osm.RELATION)
    for relation in relations.with_filter(osm.filter.IdFilter(list(route_ids))):
        assert relation.tags.get("type") == "route"
        members[relation.id] = [
            entry.ref for entry in relation.members
            if entry.type == "w" and "platform" not in entry.role
        ]
    assert set(members) == route_ids
    selected = {ref for group in members.values() for ref in group}
    if "dl201" in pairs:
        # 兴工街站前的折返线，以及 201 路返程站间未收入关系的那一段。
        selected.update([814138601, 1173361778, 814138603, 1206241363])
    stream = osm.FileProcessor(str(file_name)).with_locations()
    stream = stream.with_filter(osm.filter.EntityFilter(osm.osm.WAY))
    ways = {}
    for way in stream.with_filter(osm.filter.IdFilter(list(selected))):
        if way.tags.get("railway") not in {"tram", "subway", "monorail", "light_rail", "rail"}:
            assert way.tags.get("railway") in {"construction", "platform"} or way.id == 423574041
            assert elevated_hint(way.tags) != "bridge"
            continue
        nodes = [(n.ref, n.lon, n.lat) for n in way.nodes]
        assert len(nodes) > 1
        ways[way.id] = nodes, elevated_hint(way.tags)
    return ways, members


def order_ways(ways, members, relation, loop):
    """以共享节点编号连接轨道，不依赖成员列表顺序、坐标距离或地图正反向。"""
    selected = [ref for ref in members[relation] if ref in ways]
    assert len(selected) == len(set(selected))
    remaining = set(selected)
    if relation == 383433:
        # 201 路关系还包含兴工街折返段及另一侧街道。另一侧在返程单独核对。
        for ref in (814138606, 814135982):
            assert ref in members[383432] and ways[ref][1] == "other"
            remaining.remove(ref)
    if relation == 383432:
        remaining.add(1206241363)
    if relation in (383716, 383717):
        # 202 路两股在站外折返，206823188 在首站站心以外。
        remaining.remove(206823188)

    neighbors = defaultdict(list)
    for ref in remaining:
        seq = ways[ref][0]
        for end in (seq[0][0], seq[-1][0]):
            neighbors[end].append(ref)
    terminals = [node for node, linked in neighbors.items() if len(linked) == 1]
    assert len(terminals) == (0 if loop else 2), (relation, terminals)
    assert max(map(len, neighbors.values())) <= 2
    node = min(terminals or neighbors)
    nodes, edges = [], []
    while remaining:
        options = sorted(remaining.intersection(neighbors[node]))
        assert options, (relation, "有未连通的成员", remaining)
        ref = options[0]
        remaining.remove(ref)
        seq = ways[ref][0]
        if seq[0][0] != node:
            seq = seq[::-1]
        assert not nodes or nodes[-1] == seq[0]
        first = max(0, len(nodes) - 1)
        nodes.extend(seq[1:] if nodes else seq)
        edges.append((ref, first, len(nodes) - 1))
        node = nodes[-1][0]
    assert (nodes[0][0] == node) == loop
    return nodes, edges


def sample(axis, transform, nodes):
    """每个原始节点均保留。先沿原轨道加密到不超过一米，再逐点找测绘轴最近线段。"""
    xy = np.column_stack(transform(*zip(*(node[1:] for node in nodes))))
    step = np.maximum(1, np.ceil(np.linalg.norm(np.diff(xy, axis=0), axis=1)).astype(int))
    indexes = np.repeat(np.arange(len(step)), step)
    marks = np.r_[0, np.cumsum(step)]
    fraction = (np.arange(len(indexes)) - marks[indexes]) / step[indexes]
    samples = xy[indexes] + (xy[indexes + 1] - xy[indexes]) * fraction[:, None]
    sampled = np.vstack((samples, xy[-1]))
    assert np.allclose(sampled[marks], xy, atol=1e-8, rtol=0)
    assert np.linalg.norm(np.diff(sampled, axis=0), axis=1).max() <= 1.000001

    segments = np.stack((axis[:-1, 1:], axis[1:, 1:]), axis=1)
    tree = STRtree(linestrings(segments))
    order, selected = tree.query_nearest(points(sampled), all_matches=False)
    assert np.array_equal(order, np.arange(len(sampled)))
    start, end = axis[selected], axis[selected + 1]
    delta = end[:, 1:] - start[:, 1:]
    projected = ((sampled - start[:, 1:]) * delta).sum(axis=1)
    along = projected / np.maximum(1e-12, (delta * delta).sum(axis=1))
    position = start[:, 0] + np.clip(along, 0, 1) * (end[:, 0] - start[:, 0])
    return position, marks


def verify_turnback(line_id, ways, axis, transform):
    # 折返线的连接由站前节点确认。避免把同一条折返线算成两座桥。
    connections = {
        "dl201": [(814138601, 7605287688, 7605287690)],
        "dl202": [(206823188, 12549660750, 7605287725), (1173361778, 7605287725, 7842098429),
                  (814138603, 7842098429, 7605287724)],
    }
    for ref, first, last in connections.get(line_id, []):
        nodes, kind = ways[ref]
        assert kind == "other" and nodes[0][0] == first and nodes[-1][0] == last
        position, _ = sample(axis, transform, nodes)
        assert np.max(position) < 0.5, (line_id, ref, "可能在驾驶范围内")


def check_route(line, axis, transform, ways, members, reverse):
    loop = line["id"] == "cqloop"
    route = line["returnSurvey" if reverse else "outwardSurvey"]
    relation = route["relation"]
    nodes, edges = order_ways(ways, members, relation, loop)
    position, marks = sample(axis, transform, nodes)
    extent = axis[-1, 0]
    unwrapped = np.unwrap(position, period=extent) if loop else position
    length = unwrapped[-1] - unwrapped[0]
    assert abs(abs(length) - extent) < 0.5, (line["id"], length, extent)
    assert np.min(np.diff(unwrapped) * np.sign(length)) >= -0.02, (line["id"], "轨道投影折返")

    totals = Counter(directions=1, ways=len(edges), nodes=len(nodes), samples=len(position))
    outside, layers, ranges = [], [], []
    for ref, first, last in edges:
        kind = ways[ref][1]
        values = position[marks[first]:marks[last] + 1]
        a, b = round(float(values.min())), round(float(values.max()))
        if kind == "layer":
            layers.append(ref)
        if kind != "bridge":
            continue
        if a == b:
            assert a in (0, line["length"])
            outside.append(ref)
            continue
        totals.update(bridgeWays=1, bridgeNodes=last - first + 1, bridgeSamples=len(values))
        ranges.append((a, b, ref))

    merged = []
    for a, b, ref in sorted(ranges):
        if merged and a <= merged[-1][1]:
            merged[-1][1] = max(b, merged[-1][1])
            merged[-1][2].append(ref)
        else:
            merged.append([a, b, [ref]])
    assert merged == route["source"], (line["id"], "中间节点与端点的桥段投影不同")
    assert sorted(outside) == sorted(route["outside"])
    assert layers == ([188216331] if relation == 7908038 else [])
    totals.update(bridges=len(merged), outside=len(outside), layerOnly=len(layers))

    rows, differences = [], []
    for a, b, refs in merged:
        matches = [(x, y) for x, y in route["spans"] if a < y and b > x]
        assert len(matches) == 1, (line["id"], a, b, "整段遗漏或桥中断口")
        x, y = matches[0]
        assert x - a <= 4 and b - y <= 4, (line["id"], a, b, x, y)
        if x > a:
            differences.append([a, x])
        if y < b:
            differences.append([y, b])
        overlaps = [s for s in line["sections"] if s["start"] < b and s["end"] > a]
        start, end = overlaps[0]["from"], overlaps[-1]["to"]
        rows.append([line["city"], line["title"], "返程" if reverse else "正向",
                     end if reverse else start, start if reverse else end, a, b, x, y,
                     max(0, x-a), max(0, b-y), "、".join(map(str, refs)),
                     "https://www.openstreetmap.org/relation/" + str(relation)])
    assert differences == route["edges"]
    totals.update(edges=len(differences), shortMeters=sum(b - a for a, b in differences))

    wide = []
    for a, b in route["unmatched"]:
        assert reverse
        samples = position[(position >= a) & (position < b)]
        assert len(samples) and samples.min() - a < 4 and b - samples.max() < 4
        bridges = [[max(a, x), min(b, y)] for x, y, _ in merged if a < y and b > x]
        modeled = [[max(a, x), min(b, y)] for x, y in route["spans"] if a < y and b > x]
        assert bridges == modeled
        wide.append(dict(start=a, end=b, samples=len(samples), bridges=bridges))
        totals.update(wideSections=1, wideMeters=b-a, wideDeck=sum(y - x for x, y in bridges))
    return dict(line=line["id"], relation=relation, reverse=reverse, counts=totals,
                wide=wide, layerOnly=layers, outside=outside), rows


def verify(source, archive, report):
    directory = Path(__file__).resolve().parents[2] / "docs/map-update"
    evidence = read(directory / "bridge-audit.json")
    lines = {row["id"]: row for row in evidence["lines"]}
    surveys = read(archive / "tracks.json")
    for folder in ("dalian", "cqdata"):
        surveys.update(read(archive / folder / "tracks.json"))
    assert set(lines) == set(surveys) == {key for pairs in PAIRS.values() for key in pairs}
    total, details, table = Counter(), [], []
    for province, pairs in PAIRS.items():
        ways, members = raw_network(source / (province + ".osm.pbf"), pairs)
        epsg = 32648 if province == "chongqing" else 32651
        transform = Transformer.from_crs(4326, epsg, always_xy=True).transform
        for line_id, pair in pairs.items():
            line = lines[line_id]
            axis = np.asarray(surveys[line_id]["track"])
            verify_turnback(line_id, ways, axis, transform)
            for index, relation in enumerate(pair):
                record, rows = check_route(line, axis, transform, ways, members, bool(index))
                assert relation == record["relation"]
                details.append(record)
                total.update(record["counts"])
                table.extend(rows)
        print(province, "已核对", len(pairs) * 2, "个运营方向", flush=True)
    stats = evidence["total"]
    assert total["directions"] == stats["directions"] == 78
    assert total["bridges"] == stats["mappedSpans"] + stats["returnMappedSpans"] == len(table)
    assert total["wideMeters"] == stats["returnProjected"] - stats["returnMatched"]
    assert total["shortMeters"] == stats["forwardProjectedBoundaryMeters"] + stats["returnBoundaryMeters"]
    if report:
        data = dict(source=evidence["source"], counts=total, directions=details)
        (directory / "bridge-nodes.json").write_bytes(
            orjson.dumps(data, option=orjson.OPT_INDENT_2 | orjson.OPT_APPEND_NEWLINE))
        with (directory / "bridge-matches.csv").open("w", encoding="utf-8-sig", newline="") as out:
            writer = csv.writer(out)
            writer.writerow(["城市", "线路", "方向", "首个涉及区间起站", "末个涉及区间末站", "地图起点（米）",
                             "地图终点（米）", "游戏连续桥面起点（米）", "游戏连续桥面终点（米）",
                             "小里程端短于地图（米）", "大里程端短于地图（米）", "轨道编号", "运营关系"])
            writer.writerows(table)
        published = directory.parents[1] / "public/api/bridge-matches.csv"
        published.write_bytes((directory / "bridge-matches.csv").read_bytes())
    print(dict(total))


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("source", type=Path, help="三份原始 PBF 所在目录")
    parser.add_argument("archive", type=Path, help="解包后的测绘轨迹目录")
    parser.add_argument("--report", action="store_true")
    verify(**vars(parser.parse_args()))
