"""独立提取对向运营关系。较宽的岛式车站、道岔和单向街区不采用邻轨距离代替线路归属。"""
from argparse import ArgumentParser
from pathlib import Path
import gzip

import numpy as np
import orjson
import osmium as osm
from pyproj import Transformer
from shapely import LineString, Point
from bridge_inventory import align, elevated_hint, read

# 正向取和轨迹生成器相同的关系。反向另取完整运营关系，支线与正线分开核对。
PAIRS = {
    "liaoning": {
        "dl1": (6185548,7951023), "dl2": (7890239,5491623), "dl3": (7908038,7908043),
        "dl3b": (3124525,3123050), "dl5": (15611910,15611185), "dl12": (5492211,7957872),
        "dl13": (13633614,13633352), "dl201": (383433,383432), "dl202": (383716,383717),
        "sy1": (7894480,5490396), "sy2": (7894588,5490397), "sy3": (18482203,18482204),
        "sy4": (16393679,16393680), "sy9": (9893303,9893304), "sy10": (11123210,11123254),
    },
    "shandong": {
        "qd1": (13067814,13067813), "qd2": (7844334,7839800), "qd3": (7883241,6517631),
        "qd4": (15051219,15051204), "qd6": (17518144,17518159), "qd8": (13068448,13068449),
        "qd11": (10467352,10467351), "qd13": (9287539,10467727),
    },
    "chongqing": {
        "cq1": (2336457,2336456), "cq2": (2353578,444083), "cq3": (2341149,2341150),
        "cq3b": (9597503,9597502), "cq4": (9171927,7677819), "cq5": (7913722,7676337),
        "cq6": (2768661,2768660), "cq6b": (19293566,19293565), "cq9": (14004563,14004562),
        "cq10": (8300862,7913721), "cq15": (17259488,17259487), "cq18": (15749312,15749313),
        "cqgb": (3474488,3474487), "cqloop": (7662492,7676338), "cqjt": (10176833,14434653),
        "cqbt": (17135615,17135614),
    },
}


def read_rails(pbf,pairs):
    relation_ids = {item for pair in pairs.values() for item in pair}
    route_members = {}
    relations = osm.FileProcessor(str(pbf),osm.osm.RELATION)
    for relation in relations.with_filter(osm.filter.IdFilter(list(relation_ids))):
        assert relation.tags.get('type') == "route"
        route_members[relation.id] = {
            member.ref for member in relation.members
            if member.type == 'w' and 'platform' not in member.role
        }
    assert set(route_members)==relation_ids
    selected = set.union(*route_members.values())
    # 大连 201 路的反向关系在市中心少一个成员。另取两端节点与关系相接的街面轨道。
    if "dl201" in pairs:
        selected.add(1206241363)
    stream = osm.FileProcessor(str(pbf)).with_locations().with_filter(osm.filter.EntityFilter(osm.osm.WAY))
    tracks = {}
    for way in stream.with_filter(osm.filter.IdFilter(list(selected))):
        tags = way.tags
        if tags.get("railway") not in {"tram","subway","monorail","light_rail","rail"}:
            continue
        coords = [(v.lon,v.lat) for v in way.nodes if v.location.valid()]
        keys = ("railway","bridge","location","layer","tunnel","covered","embankment","cutting")
        if len(coords)>1:
            tracks[way.id] = [way.id,{k:tags[k] for k in keys if k in tags},coords]
    return tracks,route_members


def project_members(line,survey,records,transform):
    """直接投影每个成员的首尾节点，避开宽间距平行股道的最近点误配。"""
    axis = np.asarray(survey["track"])
    route = LineString(axis[:, 1:])
    metric = np.r_[0, np.cumsum(np.linalg.norm(np.diff(axis[:, 1:], axis=0), axis=1))]
    extent = survey["at"][-1]
    covered = np.zeros(extent, dtype=bool)
    segments, special, outside = [], [], []
    for ref, tags, coords in records:
        def locate(node):
            position = route.project(Point(transform(*node)))
            return float(np.interp(position, metric, axis[:, 0]))

        lo, hi = sorted((locate(coords[0]),locate(coords[-1])))
        ranges = [(lo, hi)]
        if line == "cqloop" and hi-lo > extent/2:
            # 重庆图书馆附近的一整条隧道跨越环线里程起点。
            ranges = [(0,lo),(hi,extent)]
        bridge = elevated_hint(tags) == "bridge"
        for start,end in ranges:
            a,b = round(start),round(end)
            if a==b:
                if bridge:
                    assert b in (0,extent), (line,ref,start,end)
                    outside.append(ref)
                continue
            covered[a:b] = True
            if bridge:
                segments.append((a,b,ref))
            kind = "bridge" if bridge else next((key for key in ("cutting","embankment","tunnel")
                                                  if tags.get(key)=="yes"), None)
            if kind:
                special.append([ref,round(start,2),round(end,2),kind])
    assert covered.all(), (line,np.flatnonzero(~covered)[:20])
    spans = []
    for a,b,ref in sorted(segments):
        if spans and a<=spans[-1][1]:
            spans[-1][1]=max(spans[-1][1],b)
            spans[-1][2].append(ref)
        else:
            spans.append([a,b,[ref]])
    return dict(projected=int(covered.sum()),spans=spans,structures=special,outside=outside)


def audit(source,archive,output):
    raw = read(archive/"tracks.json")
    for name in ("dalian","cqdata"):
        raw.update(read(archive/name/"tracks.json"))
    result = {}
    for province,pairs in PAIRS.items():
        ways,members = read_rails(source/(province+".osm.pbf"),pairs)
        project = Transformer.from_crs(4326,32648 if province=="chongqing" else 32651,always_xy=True).transform
        for line,pair in pairs.items():
            maps = []
            for direction in pair:
                records = [ways[ref] for ref in sorted(members[direction]) if ref in ways]
                match = align(line,raw[line],records,members[direction],project)
                supplemental = []
                if line=="dl201" and direction==383432:
                    key = 1206241363
                    joint = ways[key]
                    assert joint[1]["railway"]=="tram" and elevated_hint(joint[1])=="other"
                    assert joint[2][0]==ways[814135980][2][-1] and joint[2][-1]==ways[814135982][2][0]
                    records.append(joint)
                    supplemental.append(key)
                direct = project_members(line,raw[line],records,project)
                maps.append(dict(relation=direction,length=match["length"],ways=match["ways"],
                                 matched=match["matched"],p95=match["p95"],nearest=match["route"],
                                 unmatched=match["unmatched"],supplemental=supplemental,**direct))
            result[line]=maps
            print(line,maps[0]["length"],maps[1]["matched"],len(maps[0]["spans"]),len(maps[1]["spans"]),
                  maps[1]["p95"],maps[1]["unmatched"][:3],maps[1]["outside"][:5],flush=True)
    if set(result)!=set(raw):
        raise ValueError("未覆盖全部线路")
    with output.open("xb") as stream:
        stream.write(gzip.compress(orjson.dumps(result,option=orjson.OPT_SORT_KEYS),compresslevel=9,mtime=0))


if __name__=="__main__":
    parser=ArgumentParser()
    for arg in ("source","archive","output"):
        parser.add_argument(arg,type=Path)
    audit(**vars(parser.parse_args()))
