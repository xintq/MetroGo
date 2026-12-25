"""保留与车站相关的公开地物，过滤住宅地址和非公共信息。"""
from region_profile import EPSG, PROVINCES
from pathlib import Path
import numpy as np
import orjson
import osmium as osm
from pyproj import Transformer
from scipy.spatial import cKDTree

stations = orjson.loads(Path("station-refs.json").read_bytes())
centers = np.array([s["center"] for s in stations if "center" in s])
nearby = cKDTree(centers)
project = Transformer.from_crs(4326,EPSG,always_xy=True).transform
names = []
arteries = {"primary":14,"secondary":11,"trunk":15,"tertiary":8,"residential":6,
            "motorway":16,"service":4,"unclassified":6,"pedestrian":5,"primary_link":6}
points = {"university","school","library","hospital","theatre","arts_centre","museum","attraction",
          "college","bus_station","park","stadium","marketplace","station","sports_centre","garden"}
for region in PROVINCES:
    data = osm.FileProcessor(region+".osm.pbf").with_locations()
    for obj in data.with_filter(osm.filter.KeyFilter("highway","tourism","amenity","railway","leisure","landuse")):
        tag = obj.tags
        kind = tag.get("highway")
        road = kind in arteries and obj.is_way() and not tag.get("tunnel")
        poi = next((tag.get(key) for key in ["amenity","leisure","tourism","railway"] if tag.get(key) in points),None)
        if not road and not (tag.get("name") and poi):
            continue
        if obj.is_node():
            if not obj.location.valid():continue
            lon,lat=obj.location.lon,obj.location.lat
        elif obj.is_way() and len(obj.nodes)>1:
            node=obj.nodes[len(obj.nodes)//2]
            if not node.location.valid():continue
            lon,lat=node.lon,node.lat
        else:continue
        if not ((29.1<lat<30 and 105.90<lon<107.05) or (38.70<lat<39.55 and 121.05<lon<122.2) or (41.45<lat<42.1 and 123<lon<124) or (35.4<lat<36.65 and 119.5<lon<121.1)):
            continue
        x,y = project(lon,lat)
        if nearby.query([x,y])[0] > (2700 if road else 900):continue
        if road:
            raw=np.asarray([(node.lon,node.lat) for node in obj.nodes if node.location.valid()])
            if len(raw)<2:continue
            pts=np.column_stack(project(*raw.T)).round(2)
            names.append([tag.get("name",""),arteries[kind],pts.ravel().tolist(),obj.id])
        elif poi:
            names.append([tag["name"],poi,[round(x,2),round(y,2)],obj.id])
    print(region,len(names),flush=True)
Path("amenities.json").write_bytes(orjson.dumps(names))
