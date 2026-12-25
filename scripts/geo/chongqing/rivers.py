"""用实际水域多边形裁切沿线江面。地形和水位都使用米制高程。"""
from pathlib import Path
import orjson
import osmium as osm
import shapely as sh
import numpy as np
from pyproj import Transformer
from relief import altitude
from tilelist import tracks

cache = Path("reservoirs.json")
if not cache.exists():
    factory = osm.geom.WKBFactory()
    project = Transformer.from_crs(4326,32648,always_xy=True).transform
    areas = []
    for area in osm.FileProcessor('chongqing.osm.pbf').with_locations().with_areas():
        if not area.is_area() or area.tags.get("natural") != "water":
            continue
        try:
            polygon = sh.from_wkb(factory.create_multipolygon(area))
        except RuntimeError:
            continue
        if polygon.area < .000021 or not polygon.intersects(sh.box(105.95,29.3,107,29.95)):
            continue
        body = sh.transform(polygon,project,interleaved=False).simplify(.9)
        if not body.is_valid:
            body=body.buffer(0)
        if body.area>=180000:
            areas.append([area.orig_id(),area.tags.get('name',''),area.tags.get('water',''),
                          round(body.area),sh.to_wkb(body,hex=True)])
    cache.write_bytes(orjson.dumps(areas))

def basins(polygon):
    if polygon.is_empty:
        return
    if polygon.geom_type=='Polygon':
        yield polygon
    elif hasattr(polygon,'geoms'):
        for part in polygon.geoms:
            yield from basins(part)


water=[(meta,sh.from_wkb(hexstr)) for *meta,hexstr in orjson.loads(cache.read_bytes())]
surveys=orjson.loads(Path('public/api/tracks.json').read_bytes())
rivers={}
for name,line in tracks.items():
    data=surveys[name]
    origin=np.array(line['track'][0][1:])
    xy=origin+np.vstack(([0,0],np.cumsum(np.array(data['d']).reshape(-1,2),axis=0)))*[.01,-.01]
    s=np.linspace(0,data['at'][-1],len(xy))
    changes=np.array(data['sections'])
    kinds=changes[np.searchsorted(changes[:,0],s,side='right')-1,1]
    near=sh.union_all(sh.buffer(sh.points(xy[kinds!=0][::9]),1650,quad_segs=6))
    pools=[]
    for meta,w in water:
        if not near.intersects(w):
            continue
        for basin in basins(near.intersection(w)):
            if basin.area<8000:
                continue
            body=basin.simplify(1.65,preserve_topology=True)
            x0,y0,x1,y1=body.bounds
            grid=np.mgrid[x0:x1:85,y0:y1:85].reshape(2,-1).T
            samples=grid[sh.contains_xy(body,grid[:,0],grid[:,1])]
            if not len(samples):
                samples=sh.get_coordinates(body.representative_point())
            height=float(np.percentile(altitude(samples),31))
            # 城区河段近乎水平。采用河心高程，避开跨河高架与岸边建筑的 DSM 高点。
            level=round(height+1.23,2)
            rings=[]
            for ring in [body.exterior,*body.interiors]:
                points=(np.asarray(ring.coords)[:-1]-origin)*[1,-1]
                rings.append(np.round(points,1).ravel().tolist())
            pools.append([level,rings])
    if pools:
        rivers[name]=pools
        print(name,len(pools),[r[0] for r in pools],flush=True)
Path("river-survey.json").write_bytes(orjson.dumps(rivers))
