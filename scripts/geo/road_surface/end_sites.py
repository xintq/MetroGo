"""识别支路尽端附近的露天停车场、球场。只取有明确用途、带完整闭合轮廓的地物。"""

from collections import Counter, defaultdict
from pathlib import Path
from argparse import ArgumentParser

import numpy as np
import osmium as osm
import shapely as sh

from sources import REGIONS, surroundings
from survey import origin, read, save, transform, zone


SPORTS = {"soccer", "basketball", "tennis", "volleyball", "badminton"}

# 杨树沟服务路东侧的停车区在原图上没有独立地物编号。负值只作本地模型标识。
XUEYUAN_SERVICE = 925497434
XUEYUAN_PARKING = -XUEYUAN_SERVICE


def xueyuan_lot(offset, tip):
    """只取航片中可辨认的一排泊位和旁边的通道，保留黄浦路北侧的绿带。"""
    origin_xy = np.array([373211.37, -4303784.65]) - offset
    if np.linalg.norm(tip - origin_xy) > 0.15:
        return
    # UTM 51N 的局部坐标，X 向东、Z 向南。沿 8589164682 至 8589164684 定向。
    south = np.array([7.38, 29.71])
    south /= np.linalg.norm(south)
    east = south[[1, 0]] * [1, -1]
    limits = sh.box(14.05, -13.05, 42.95, -1.85)
    corners = sh.get_coordinates(limits.buffer(-0.88).buffer(0.88, quad_segs=5))
    return sh.Polygon(origin_xy + corners @ np.stack((east, south)))


def purpose(tags):
    if "building" in tags or tags.get("location") == "underground" or tags.get("indoor") == "yes":
        return
    if tags.get("layer", "0") != "0":
        return
    if tags.get("amenity") == "parking" and tags.get("parking", "surface") == "surface":
        return "parking"
    sport = tags.get("sport")
    if tags.get("leisure") == "pitch" and sport in SPORTS:
        return sport


def extract(api, maps, output):
    near = surroundings(api)
    output.mkdir(exist_ok=True)
    for region, cities in REGIONS.items():
        project = transform(4326, zone(cities[0]))
        features = defaultdict(list)
        reader = osm.FileProcessor(maps / (region + ".osm.pbf")).with_locations()
        for way in reader.with_filter(osm.filter.KeyFilter("leisure", "amenity")):
            if not way.is_way() or not way.is_closed() or len(way.nodes) < 4:
                continue
            kind = purpose(way.tags)
            if not kind or not all(node.location.valid() for node in way.nodes):
                continue
            lonlat = np.array([(node.lon, node.lat) for node in way.nodes])
            east, north = project(*lonlat.T)
            xy = np.column_stack((east, -north))
            shape = sh.Polygon(xy)
            if not shape.is_valid or not 30.0 < shape.area < 15000.0:
                continue
            for city in cities:
                if near[city].query(xy, distance_upper_bound=1250)[0].min() < 1250:
                    features[city].append([way.id, kind, np.rint(xy * 100).astype(np.int32)])
        for city in cities:
            target = output / f"{city}.amenities.gz"
            if target.exists():
                raise FileExistsError(target)
            save(target, sorted(features[city], key=lambda v: v[0]))
            print(city, len(features[city]), "个有明确轮廓的露天场地", flush=True)


class EndSites:
    def __init__(self, source, city):
        self.items = read(source / f"{city}.amenities.gz")
        shapes = [sh.Polygon(np.asarray(xy) * 0.01) for _, _, xy in self.items]
        self.index = sh.STRtree(shapes)

    def match(self, ends, tiles, line):
        """按同一投影匹配道路。只有停车场在路端、球场有独立步行空间时才候选。"""
        offset = origin(tiles, zone(line))
        hits = defaultdict(list)
        terrace = None
        for pos, way in ends:
            if line == "dl202" and way == XUEYUAN_SERVICE:
                outline = xueyuan_lot(offset, pos)
                if outline is not None:
                    terrace = outline, pos
            p = sh.Point(pos + offset)
            for i in self.index.query(p, predicate="dwithin", distance=25.0):
                gap = p.distance(self.index.geometries[i])
                if self.items[i][1] == "parking" and gap > 10:
                    continue
                hits[i].append((round(gap, 3), int(way), pos))
        for i in sorted(hits, key=lambda k: (self.items[k][1] == "parking", self.items[k][0])):
            number, kind, vertices = self.items[i]
            shape = sh.Polygon(np.asarray(vertices) * 0.01 - offset)
            if not shape.is_valid:
                continue
            entries = sorted(hits[i], key=lambda r: (r[0], r[1], *r[2]))
            yield number, kind, shape, entries
        if terrace:
            outline, tip = terrace
            yield (
                XUEYUAN_PARKING,
                "parking",
                outline,
                [(sh.Point(tip).distance(outline), XUEYUAN_SERVICE, tip)],
            )


def station_ends(site):
    for tile in site["tiles"].values():
        for end in tile.get("stationEnds", []):
            i = 1 + end["end"] * 3
            row = tile["r"][end["row"]]
            xy = np.asarray(row[i : i + 3 : 2])
            if np.linalg.norm(xy) < 566.0:
                yield xy, end["way"]


def driving_ends(net, ends):
    for node in ends.turn:
        if net.exposed[node] > 460.0 or net.bridge[node] or net.owner[node] in ends.hidden:
            continue
        xy = net.xy[node]
        d, src = net.osm.query(xy + net.offset)
        if d < 0.15 and len(net.arms[src]) == 1:
            yield xy, net.arms[src][0][0]


def trace_terminals(net, ends):
    """独立核对每个车行尽端的最近原图节点，防止采样回缩的路口混进回车场。"""
    kinds = Counter()
    references = []
    uses = []
    distance, where = net.osm.query(net.xy[ends.turn] + net.offset)
    if ends.unresolved:
        raise ValueError(f"{net.line} 仍有未分类的路端")
    for node, d, k in zip(ends.turn, distance, where, strict=True):
        row = int(net.owner[node])
        arms = net.arms[k]
        if d >= 0.15 or len(arms) != 1:
            raise ValueError(f"{net.line} 道路 {row} 尽端未对准原图孤立节点")
        way, tags, j, coords = arms[0]
        if j not in (0, len(coords) - 1):
            raise ValueError(f"{net.line} 道路 {row} 终止在原图道路中段")
        kinds[tags["highway"]] += 1
        references.append([row, int(net.tail[row] == node), way, int(j != 0)])
        role = tags.get("atNode", [None, None])[int(j != 0)]
        if role:
            uses.append([*references[-1][:3], *role])
    return dict(
        count=len(references),
        kinds=dict(kinds),
        maxDrift=round(float(distance.max(initial=0.0)), 6),
        outer=len(ends.outer),
        nearestOuter=round(float(net.exposed[ends.outer].min()), 3) if ends.outer else None,
        references=references,
        uses=uses,
    )


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("api", type=Path)
    parser.add_argument("maps", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    extract(args.api, args.maps, args.output)
