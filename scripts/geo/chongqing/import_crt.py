"""把重庆运营站序、高德示意图和 OSM 轨道测绘合为等里程游戏线网。"""
from pathlib import Path
import orjson
import numpy as np
import osmium as osm
from pyproj import Transformer
import shapely
from shapely.geometry import LineString, Point
from scipy.ndimage import gaussian_filter1d
from lines import LINES

project = Transformer.from_crs(4326, 32648, always_xy=True).transform
source = orjson.loads(Path("chongqing.geo").read_bytes())
routes = source["routes"]
indices = {i for data in routes.values() for kind, i, role in data if kind == "n"}
stations = {}
for node in osm.FileProcessor("chongqing.osm.pbf", osm.osm.NODE).with_filter(osm.filter.IdFilter(list(indices))):
    stations[node.id] = (node.tags.get("name"), project(node.location.lon, node.location.lat))
ways = {meta[0]: (meta, np.column_stack(project(*zip(*coords)))) for city, meta, coords in source["tracks"]}
amap = {line["ln"]: line for line in orjson.loads(Path("cq.json").read_bytes())["l"]}


def join_track(key):
    route = routes[key]
    stops = [stations[i] for kind, i, role in route if kind == "n"]
    parts = [ways[i] for kind, i, role in route if kind == "w"]
    chain = []
    sections = []
    length = 0.
    for index, (meta, coords) in enumerate(parts):
        if index == 0:
            # 站后折返线可能长于站前段，首段朝向按第二段的公共端点判断。
            second = parts[1][1][[0, -1]]
            if min(np.linalg.norm(second-coords[0], axis=1)) < min(np.linalg.norm(second-coords[-1], axis=1)):
                coords = coords[::-1]
        else:
            gap = np.linalg.norm(coords[[0, -1]] - chain[-1], axis=1)
            if gap[0] > gap[1]:
                coords = coords[::-1]
            if min(gap) > 2:
                raise ValueError(f"{key} 道岔不相接 {meta[0]} 相差 {min(gap):.2f} 米")
            if min(gap) < .001:
                coords = coords[1:]
        tunnel = meta[2] not in (None, "no", "false", "building_passage")
        # 李子坝的列车从楼里穿过。把这里记为通透的高架车站，单独建楼和站台。
        if key == "cq2" and meta[0] == 775318791:
            tunnel = False
        kind = 0 if tunnel else 1 if meta[3] not in (None, "no", "false") or key not in ("cqbt","cqjt") else 2
        if not sections or sections[-1][1] != kind:
            sections.append((length, kind))
        length += LineString(([chain[-1]] if chain else []) + list(coords)).length
        chain.extend(coords)
    center = LineString(chain)
    locations = np.array([center.project(Point(pt)) for name, pt in stops])
    if key == "cqloop":
        # OSM 在重庆西站分段，高德以重庆图书馆为起点。绕行一圈后回到同一坐标。
        start = next(i for i, stop in enumerate(stops) if stop[0]=="重庆图书馆")
        cut = locations[start]
        order = list(range(start,len(stops)-1))+list(range(start+1))
        locations = np.mod(locations[order]-cut,length)
        locations[-1] = length
        stops = [stops[i] for i in order]
        active = [kind for at,kind in sections if at<=cut][-1]
        changes = sorted([((at-cut)%length,kind) for at,kind in sections])
        sections = [(0.,active)]+[(s,t) for s,t in changes if s>.01]
        offset = cut
    else:
        offset = locations[0]
        locations -= offset
        sections = [(max(0.,x-offset),y) for x,y in sections if x<=offset+locations[-1]]
    if np.min(np.diff(locations)) < 100:
        raise ValueError((key, locations))
    samples = np.linspace(0,locations[-1],1+int(locations[-1]/4))
    meters = (samples+offset)%length if key=="cqloop" else samples+offset
    points = shapely.get_coordinates(shapely.line_interpolate_point(center,meters))
    if key=="cqloop":
        points = gaussian_filter1d(points,3,axis=0,mode="wrap")
        points[-1] = points[0]
    else:
        points = gaussian_filter1d(points,2,axis=0,mode="nearest")
    section_rows = []
    for s,k in sections:
        if not section_rows or section_rows[-1][1] != k:
            section_rows.append([round(float(s),1),k])
    return stops, np.rint(locations).astype(int).tolist(), section_rows, samples, points


def point(value):
    return [int(round(float(x))) for x in value.split()]


network = []
tracks = {}
for key,name,relation,color,speed,cars in LINES:
    raw = amap[name]
    rows = raw["st"] + (raw["st"][:1] if key=="cqloop" else [])
    stops, spacing, sections, samples, points = join_track(key)
    assert len(rows) == len(stops)
    number = key[2:] if key[2:].isdigit() or key in ("cq6b","cq3b") else name
    data = dict(id=key,city="cq",name=name.replace("(","（").replace(")","）"),number=number,
                color=color,cars=cars,speed=speed,trace=[point(c) for c in raw["c"]],stations=[])
    if key in ("cq2","cq3","cq3b"):
        data.update(kind="monorail",carLength=14.75)
    if key=="cqloop":
        data["loop"]=True
    for i, (row, (osm_name, coords), meters) in enumerate(zip(rows,stops,spacing)):
        level = [kind for at,kind in sections if at<=meters][-1]
        title=row["n"]
        if osm_name!=title:
            print("站名按高德和运营站表", key, osm_name, title)
        right=level!=0
        data["stations"].append(dict(name=title,en=row["multilang"]["n"]["en"],geo=[float(s) for s in row["sl"].split(",")],
                                     point=point(row["p"]),label=int(row["lg"]),at=meters,type=["tunnel","elevated","ground"][level],
                                     right=right,estimated=True))
    network.append(data)
    tracks[key]=dict(at=spacing,city="cq",start=points[0].tolist(),sections=sections,
                     track=np.column_stack([samples,points]).round(2).tolist())
    print(key,len(rows),spacing[-1],"地上站",",".join(s["name"] for s in data["stations"] if s["type"]!="tunnel"))
from station_profiles import apply
apply(tracks,network)
Path("tracks.json").write_bytes(orjson.dumps(tracks))
Path("live-network.json").write_bytes(orjson.dumps(network))
Path("public/api/network.json").write_bytes(orjson.dumps(network))
