"""按 OSM 的道路方向、等级、桥隧、车道数量提取分车道交通走廊。"""
from region_profile import EPSG, PROVINCES
from pathlib import Path
import orjson
import osmium as osm
import numpy as np
from pyproj import Transformer
from scipy.spatial import cKDTree
from tilelist import tracks, outdoor

project = Transformer.from_crs(4326,EPSG,always_xy=True).transform
modes={"motorway","motorway_link","trunk","trunk_link","primary","primary_link","secondary","tertiary","residential","unclassified","service",
       "living_street","secondary_link","tertiary_link","track","road","busway"}
alignments={name:cKDTree(np.array(tracks[name]["track"])[:,1:]) for name in outdoor}
cities={'cq':(105.90,29.13,107.06,29.99),'dl':(121.07,38.72,122.11,39.52),'sy':(123.06,41.49,123.78,42.01),'qd':(119.6,35.6,120.9,36.57)}
records={name:[] for name in outdoor}
for region in PROVINCES:
    data=osm.FileProcessor(region+".osm.pbf").with_locations()
    for obj in data.with_filter(osm.filter.KeyFilter("highway")):
        if not obj.is_way() or len(obj.nodes)<2:continue
        tag=obj.tags
        kind=tag.get("highway")
        if kind not in modes or tag.get("area")=="yes" or tag.get("tunnel") in ["yes","1","building_passage"]:continue
        p=obj.nodes[0].location
        if not p.valid():continue
        city=next((city for city,(x1,y1,x2,y2) in cities.items() if x1<=p.lon<=x2 and y1<=p.lat<=y2),None)
        if not city:continue
        coords=np.array([(n.lon,n.lat) for n in obj.nodes if n.location.valid()])
        if len(coords)<2:continue
        points=np.column_stack(project(*coords.T))
        one=tag.get("oneway") in ["yes","1","-1","true"] or kind=="motorway" or tag.get("junction")=="roundabout"
        if tag.get("oneway")=="-1":points=points[::-1]
        lane_string=tag.get("lanes","").split(";")[0]
        lanes=int(lane_string) if lane_string.isdigit() else 0
        meta=[obj.id,kind,tag.get('name',''),tag.get('ref',''),one,lanes,tag.get("maxspeed",""),tag.get("bridge") in ("yes","viaduct"),tag.get("surface","")]
        for line in outdoor:
            if not line.startswith(city):continue
            # 一条跨河桥或隧道接线可能只有头尾两个节点，按几何中点补检。
            midpoints=(points[:-1]+points[1:])*.5
            dist,idx=alignments[line].query(np.vstack([points,midpoints]),distance_upper_bound=1030)
            if np.all(np.isinf(dist)):continue
            records[line].append([meta,points.round(2).ravel().tolist()])
    print(region,[(k,len(v)) for k,v in records.items()],flush=True)
Path("roadnetwork.json").write_bytes(orjson.dumps(records))
