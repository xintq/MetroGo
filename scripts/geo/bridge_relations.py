"""反查只在关系或桥梁附属对象上标注的桥和水面。与普通线状交点有重合，不能累计为桥数。"""

from argparse import ArgumentParser
from collections import Counter
from pathlib import Path

import numpy as np
import orjson
import osmium as osm
import shapely
from pyproj import Transformer
from shapely import LineString, MultiLineString, Point, STRtree

from bridge_directions import PAIRS
from bridge_inventory import read
from bridge_nodes import raw_network, order_ways

STRUCTURE_KEYS = ("bridge:structure", "bridge:name", "bridge:support", "bridge:area", "bridge:movable", "bridge:ref")


class Axis:
    def __init__(self, track):
        poly = np.asarray(track)
        self.meters = poly[:, 0]
        self.distance = np.r_[0, np.cumsum(np.linalg.norm(np.diff(poly[:, 1:], axis=0), axis=1))]
        self.line = LineString(poly[:, 1:])

    def project(self, geometry):
        points = shapely.points(shapely.get_coordinates(geometry))
        along = shapely.line_locate_point(self.line, points)
        return np.interp(along, self.distance, self.meters)


def relations(package):
    items = {}
    for rel in osm.FileProcessor(str(package), osm.osm.RELATION):
        tags = rel.tags
        kind = tags.get("type", "")
        bridge = ("bridge" in tags or "bridge:structure" in tags or
                  tags.get("man_made") == "bridge" or kind == "bridge")
        water = (tags.get("natural") in ("water", "wetland", "strait") or
                 tags.get("waterway") == "riverbank" or "water" in tags)
        if not (bridge or water):
            continue
        category = "bridge" if bridge else tags.get("natural", "water")
        refs = [m.ref for m in rel.members if m.type == "w"]
        if rel.id == 14672237:
            # 与逐股交叉表里的水面外环相互印证，不将同一地点当成新的跨水点。
            assert {(m.ref, m.role) for m in rel.members} == {(1102219518, "inner"), (1102219505, "outer")}
        items[rel.id] = (category, tags.get("name", ""), kind, refs)
    return items


def objects(package, project, stats):
    selected = relations(package)
    members = {ref for _, _, _, refs in selected.values() for ref in refs}
    stats["relations"] = len(selected)
    stats["bridgeRelations"] = sum(category == "bridge" for category, _, _, _ in selected.values())
    coordinates = {}
    stream = osm.FileProcessor(str(package)).with_locations().with_filter(osm.filter.EntityFilter(osm.osm.WAY))
    for way in stream.with_filter(osm.filter.IdFilter(list(members))):
        points = [(n.lon, n.lat) for n in way.nodes if n.location.valid()]
        if len(points) > 1:
            coordinates[way.id] = np.column_stack(project(*zip(*points)))
    for ref, (category, name, kind, refs) in selected.items():
        ways = [coordinates[member] for member in refs if member in coordinates]
        assert ways, (ref, "没有可复核的成员线")
        border = MultiLineString(ways)
        if kind == "multipolygon" and len(ways) == len(refs):
            # build_area 会从闭合环重建内部孔洞，避免将水中陆地也判成河面。
            area = shapely.build_area(border)
            if not area.is_empty and area.is_valid:
                stats["polygons"] += 1
                yield "relation", ref, category, name, area
                continue
        # 线路关系、跨省未闭合对象按可用的成员线检查，不在缺失处补造封闭面。
        stats["boundaries"] += 1
        yield "relation", ref, category, name, border

    stream = osm.FileProcessor(str(package)).with_locations().with_filter(osm.filter.KeyFilter(*STRUCTURE_KEYS))
    for item in stream:
        if item.is_relation() or item.tags.get("bridge") not in (None, "no"):
            continue
        if item.is_node():
            shape = Point(project(item.location.lon, item.location.lat))
            source = "node"
        else:
            coords = [project(nd.lon, nd.lat) for nd in item.nodes if nd.location.valid()]
            if len(coords) < 2:
                continue
            shape = LineString(coords)
            source = "way"
        category = "support" if item.tags.get("bridge:support") else "structure"
        stats[category] += 1
        yield source, item.id, category, item.tags.get("name", item.tags.get("bridge:name", "")), shape


def structures(line, back, start, end):
    """以模拟区间的分界切开交集，保留桥头和隧道口两侧不同的分类。"""
    ranges = []
    for section in line["sections"]:
        if section["start"] > end or section["end"] <= start:
            continue
        trip = section.get("returnTrip", section) if back else section
        left = max(start, section["start"])
        right = min(end, section["end"])
        marks = {left, right}
        for x, y in trip["portions"] + trip["tunnels"]:
            if left < x < right:
                marks.add(x)
            if left < y < right:
                marks.add(y)
        positions = sorted(marks)
        # 仅相切的交点也需保留。
        for lo, hi in zip(positions, positions[1:] or positions):
            at = (lo + hi) / 2
            deck = any(x <= at < y for x, y in trip["portions"])
            tunnel = any(x <= at < y for x, y in trip["tunnels"])
            mode = "bridge" if deck else "tunnel" if tunnel else "ground"
            ranges.append([lo, hi, mode])
    assert ranges
    return ranges


def verify(source, archive, report):
    directory = Path(__file__).resolve().parents[2] / "docs/map-update"
    evidence = read(directory / "bridge-audit.json")
    lines = {row["id"]: row for row in evidence["lines"]}
    raw = read(archive / "tracks.json")
    for folder in ("dalian", "cqdata"):
        raw.update(read(archive / folder / "tracks.json"))
    assert set(lines) == set(raw) == {key for group in PAIRS.values() for key in group}
    summary = Counter()
    rows = []
    for region, pairs in PAIRS.items():
        package = source / (region + ".osm.pbf")
        project = Transformer.from_crs(4326, 32648 if region == "chongqing" else 32651, always_xy=True).transform
        ways, members = raw_network(package, pairs)
        axes = {key: Axis(raw[key]["track"]) for key in pairs}
        tracks, labels = [], []
        for key, directions in pairs.items():
            for side, relation in enumerate(directions):
                nodes, _ = order_ways(ways, members, relation, key == "cqloop")
                xy = np.column_stack(project(*zip(*(node[1:] for node in nodes))))
                tracks.append(LineString(xy))
                labels.append((key, bool(side)))
        index = STRtree(tracks)
        stats = Counter(directions=len(tracks))
        for kind, ref, category, name, shape in objects(package, project, stats):
            if kind == "relation":
                candidates = index.query(shape, predicate="intersects")
            else:
                candidates = index.query(shape, predicate="dwithin", distance=16)
            for n in candidates:
                key, back = labels[n]
                axis = axes[key]
                rail = tracks[n]
                gap = rail.distance(shape)
                if gap < .00001:
                    crossing = rail.intersection(shape)
                else:
                    crossing = shapely.get_point(shapely.shortest_line(rail, shape), 0)
                for part in shapely.get_parts(crossing):
                    if part.is_empty:
                        continue
                    values = axis.project(part)
                    a, b = round(float(values.min()), 1), round(float(values.max()), 1)
                    if b <= .1 or a >= axis.meters[-1] - .1:
                        continue
                    assert key != "cqloop" or b - a < 10000, (ref, a, b)
                    ranges = structures(lines[key], back, a, b)
                    modes = {mode for _, _, mode in ranges}
                    assert len(modes) == 1, (key, ref, "跨越了不同的结构", ranges)
                    if "ground" in modes:
                        assert (key, kind, ref) == ("dl3", "relation", 14672237), (key, ref, ranges)
                    if category in ("bridge", "support"):
                        assert modes == {"bridge"}, (key, ref, ranges)
                    rows.append(dict(line=key, back=back, source=kind, ref=ref, name=name, category=category,
                                     gap=round(gap, 2), start=a, end=b, ranges=ranges))
                    stats["contacts"] += 1
        print(region, dict(stats), flush=True)
        summary.update(stats)
    rows.sort(key=lambda row: (row["line"], row["back"], row["start"], row["end"], row["ref"]))
    modes = Counter(row["ranges"][0][2] for row in rows)
    sites = {(row["source"], row["ref"]) for row in rows}
    assert summary["directions"] == 78 and summary["relations"] == summary["polygons"] + summary["boundaries"] == 1336
    assert len(sites) == 30 and modes == {"bridge": 66, "tunnel": 51, "ground": 2}
    assert [row["back"] for row in rows if row["ref"] == 14672237] == [False, True]
    if report:
        data = dict(source=evidence["source"], summary=summary, sites=len(sites), modes=modes, contacts=rows)
        (directory / "bridge-relations.json").write_bytes(orjson.dumps(data, option=orjson.OPT_INDENT_2) + b"\n")
    print(dict(summary), dict(modes))


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("source", type=Path, help="三份原始 PBF 所在目录")
    parser.add_argument("archive", type=Path, help="解包后的测绘轨迹目录")
    parser.add_argument("--report", action="store_true")
    verify(**vars(parser.parse_args()))
