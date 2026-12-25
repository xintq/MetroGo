"""按现行报站顺序串联大连街面有轨电车的 OSM 有轨路网。"""
from pathlib import Path
import orjson
import networkx as nx
import osmium as osm
import numpy as np
from pyproj import Transformer
from shapely.geometry import LineString, Point
from scipy.ndimage import gaussian_filter1d
from scipy.spatial import cKDTree
import shapely
from pypinyin import lazy_pinyin

project=Transformer.from_crs(4326,32651,always_xy=True).transform
to_ll=Transformer.from_crs(32651,4326,always_xy=True).transform
refs={201:383433,202:383716}
orders={
    201:"兴工街 振工街 五一广场 大同街 北京街 市场街 东关街 大连火车站 胜利桥 民生街 民主广场 世纪街 三八广场 二七广场 寺儿沟 春海街 华乐广场".split(),
    202:"兴工街 锦辉商城 解放广场 功成街 和平广场 会展中心 星海广场 化物所 大医二院 星海公园 黑石礁 学苑广场地铁站 海事大学 万达广场 七贤岭地铁站 中国华录 七贤岭 河口 小平岛前".split(),
}
drawing={
  201:[(903,891),(935,875),(966,875),(1010,875),(1040,875),(1070,875),(1101,875),(1136,881),(1177,844),(1206,844),(1235,844),(1264,844),(1293,844),(1322,844),(1351,844),(1380,844),(1409,844)],
  202:[(903,891),(939,935),(939,956),(939,978),(939,1000),(917,1023),(888,1081),(872,1099),(859,1114),(842,1126),(826,1138),(798,1160),(770,1181),(756,1192),(742,1203),(710,1229),(686,1229),(640,1231),(640,1262)]
}

stops={}
priority={}
for rel in osm.FileProcessor("liaoning.osm.pbf",osm.osm.RELATION).with_filter(osm.filter.IdFilter([383432,383433,383716,383717])):
    number=int(rel.tags["ref"])
    points=[m.ref for m in rel.members if m.type=="n" and m.role=="stop"]
    priority[rel.id]=points
ids={idx for row in priority.values() for idx in row}
for node in osm.FileProcessor("liaoning.osm.pbf",osm.osm.NODE).with_filter(osm.filter.IdFilter(list(ids))):
    stops[node.id]=(node.tags.get("name"),project(node.location.lon,node.location.lat),node.tags.get("name:en"))
graph=nx.Graph()
coords={}
for way in osm.FileProcessor("liaoning.osm.pbf").with_locations().with_filter(osm.filter.TagFilter(("railway","tram"))):
    if not way.is_way() or not way.nodes or not way.nodes[0].location.valid():
        continue
    if not (121.45<way.nodes[0].lon<121.76 and 38.8<way.nodes[0].lat<38.98):
        continue
    nodes=[n for n in way.nodes if n.location.valid()]
    xy=np.column_stack(project(*zip(*[(n.lon,n.lat) for n in nodes])))
    for j,n in enumerate(nodes):
        coords[n.ref]=xy[j]
        if j==0: continue
        dist=np.linalg.norm(xy[j]-xy[j-1])
        graph.add_edge(nodes[j-1].ref,n.ref,weight=float(dist),bridge=bool(way.tags.get("bridge")))
keys=list(coords)
tree=cKDTree(list(coords.values()))
network=[]
tracks={}
for number,relation in refs.items():
    line_id=f'dl{number}'
    points={}
    for idx in priority[relation]+priority[383432 if number==201 else 383717]:
        name,xy,en=stops[idx]
        points.setdefault(name,(idx,xy,en))
    # 202 正向关系缺星海公园。201 的大连火车站共用了折返线站点，
    # 强制途经该节点会沿道岔退走约 70 米。先连通正线，再投影站牌。
    project_stops={201:{'大连火车站'},202:{'星海公园'}}
    picked=[p for p in orders[number] if p not in project_stops[number]]
    names=[]
    for p in picked:
        idx,xy,_=points[p]
        names.append(idx if idx in graph else keys[tree.query(xy)[1]])
    joined=[]
    for a,b in zip(names,names[1:]):
        section=nx.shortest_path(graph,a,b,weight='weight')
        joined.extend(section if not joined else section[1:])
    if any(a==b for a,b in zip(joined,joined[2:])):
        raise ValueError(f"{number} 路出现原路折返，请检查道岔和站点投影")
    rail=LineString([coords[k] for k in joined])
    for stop_name in project_stops[number]:
        separation=rail.distance(Point(points[stop_name][1]))
        if separation>18:
            raise ValueError(f"{number} 路{stop_name}距正线 {separation:.1f} 米")
    distances=[round(rail.project(Point(points[p][1]))) for p in orders[number]]
    if any(d<120 for d in np.diff(distances)):raise ValueError((number,distances))
    stations=[]
    for name,pixel,d in zip(orders[number],drawing[number],distances):
        xy=rail.interpolate(d)
        en=points[name][2] or ''.join(lazy_pinyin(name)).capitalize()
        if name=='振工街':en='Zhengong Street'
        stations.append(dict(name=name,en=en,geo=list(to_ll(xy.x,xy.y)),point=list(pixel),label=0,
                             at=d,type="ground",right=True,estimated=True))
    samples=np.linspace(0,distances[-1],1+int(distances[-1]/2))
    xy=shapely.get_coordinates(shapely.line_interpolate_point(rail,samples))
    smooth=gaussian_filter1d(xy,1.25,axis=0,mode="nearest")
    transitions=[]
    cum=0
    for a,b in zip(joined,joined[1:]):
        edge=graph[a][b]
        kind=1 if edge["bridge"] else 2
        if not transitions or transitions[-1][1]!=kind:
            transitions.append([round(cum,1),kind])
        cum+=edge["weight"]
    for s in stations:
        if [kind for pos,kind in transitions if pos<=s["at"]][-1]==1:s["type"]="elevated"
    tracks[line_id]=dict(city="dl",at=distances,track=np.column_stack([samples,smooth]).round(2).tolist(),
                        start=smooth[0].tolist(),sections=transitions)
    network.append(dict(id=line_id,city="dl",name=f'{number}路',number=str(number),kind="tram",
                        color="#8C4331" if number==201 else "#1677B5",speed=40 if number==201 else 50,
                        cars=1 if number==201 else 3,carLength=11.8 if number==201 else 8.86,
                        stations=stations,trace=drawing[number]))
    print(number,distances,transitions)
Path("tracks.json").write_bytes(orjson.dumps(tracks))
Path("live-network.json").write_bytes(orjson.dumps(network))
Path("public/api/network.json").write_bytes(orjson.dumps(network))
