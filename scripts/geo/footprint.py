from region_profile import EPSG, TILESET
from pathlib import Path
import orjson,ijson
import numpy as np
from scipy.spatial import cKDTree
from pyproj import Transformer
import time,os
import shapely
from shapely.geometry import Polygon
from shapely.geometry import LineString
merc=Transformer.from_crs(EPSG,3857,always_xy=True).transform
utm=Transformer.from_crs(3857,EPSG,always_xy=True).transform
tracks=orjson.loads(Path('tracks.json').read_bytes())
network={line['id']:line for line in orjson.loads(Path('live-network.json').read_bytes())}
from tilelist import focus, outdoor

def run(name,lines):
    allpos=np.vstack([focus(line) for line in lines])
    points=np.column_stack(merc(*allpos.T))
    tree=cKDTree(points)
    minx,miny=np.min(points,axis=0)-1050
    maxx,maxy=np.max(points,axis=0)+1050
    def locate(geos,out):
        arr=np.array([v[0] for _,v in geos])
        if len(arr)==0:return
        distance,idx=tree.query(arr,distance_upper_bound=1040)
        for j in np.nonzero(np.isfinite(distance))[0]:
            key,p=geos[j]
            out[key]=p
    nearby={}
    batch=[]
    tic=time.time()
    with open('atlas/'+name+'.geojson','rb') as f:
        for i,line in enumerate(f):
            if not line.startswith(b'{ "type"'):continue
            coords_start=line.find(b'[ [ [ ')+6
            if coords_start<6:continue
            try:
                x=float(line[coords_start:coords_start+12])
                if x<minx or x>maxx: continue
                y_ind=line.index(b',',coords_start)+2
                y=float(line[y_ind:y_ind+12])
                if y<miny or y>maxy:continue
            except ValueError:continue
            r=orjson.loads(line.rstrip(b' ,\r\n'))
            p=r['properties']
            key=p['source']+p['id']+p['region']
            poly=r['geometry']['coordinates'][0]
            batch.append((key,poly))
            if len(batch)>6400:
                locate(batch,nearby)
                batch=[]
        locate(batch,nearby)
    print('nearby',name,len(nearby),round(time.time()-tic,1),flush=True)
    heights={}
    with open('atlas/'+name+'.json','rb') as f:
        for k,v in ijson.kvitems(f,'',use_float=True):
            if k in nearby:heights[k]=v['height']
    print('heights',name,len(heights),round(time.time()-tic,1),flush=True)
    result=[]
    for key,poly in nearby.items():
        p=Polygon(np.column_stack(utm(*np.asarray(poly)[:,:2].T)))
        if not p.is_valid:p=p.buffer(0)
        if p.geom_type!='Polygon' or p.area<35: continue
        coords=np.asarray(p.simplify(1.3).exterior.coords)[:-1]
        height=heights.get(key,7)
        if not height or not np.isfinite(height):height=7
        result.append([round(max(2.5,height),1),coords.round(1).ravel().tolist()])
    Path('atlas/'+name+'.near').write_bytes(orjson.dumps(result))
    print('saved',len(result),round(time.time()-tic,1),flush=True)
if __name__=='__main__':
    run(TILESET,[k for k in outdoor if not k.startswith('sy')])
    northern=[k for k in outdoor if k.startswith('sy')]
    if northern:run('e120_n45_e125_n40',northern)
