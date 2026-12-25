"""按地铁站生成可离线加载的真实站外场景，用 UTM 米制坐标拼接不同数据源。"""
from region_profile import EPSG, PROVINCES
from pathlib import Path
import math
import gzip
from collections import defaultdict
import numpy as np
import orjson
import shapely
from pyproj import Transformer
from shapely.geometry import LineString,Polygon
from scipy.spatial import cKDTree
from scipy.ndimage import percentile_filter,gaussian_filter
from relief import altitude,DEST
from tilelist import half, size, merc, utm, network

CELL=size*2
OUT=DEST/"places"
OUT.mkdir(exist_ok=True)
project=Transformer.from_crs(4326,EPSG,always_xy=True).transform
stations=orjson.loads(Path("station-refs.json").read_bytes())
centers=np.array([s["center"] for s in stations if "center" in s])
all_stations=cKDTree(centers)
data=orjson.loads(Path("amenities.json").read_bytes())
roads=[]
avenues=[]
labels=[]
landmarks=[]
for name,kind,coords,way_id in data:
    if isinstance(kind,int):
        g=LineString(np.array(coords).reshape(-1,2))
        if g.length<2:continue
        samples=np.linspace(0,g.length,min(2100,max(2,int(g.length/13)+2)))
        nodes=shapely.get_coordinates(shapely.line_interpolate_point(g,samples))
        for a,b in zip(nodes,nodes[1:]):
            roads.append((name,kind,a,b))
            avenues.append((a+b)*.5)
    elif kind!="station":
        labels.append(name)
        landmarks.append(coords)
road_index=cKDTree(avenues)
poi_index=cKDTree(landmarks)
footprints=[]
def add_building(coords,height):
    if len(coords)<3:return
    g=Polygon(coords)
    if g.area<44 or g.area>80000:return
    if not g.is_valid:g=g.buffer(0)
    if g.geom_type!="Polygon":return
    points=np.array(g.simplify(1.0).exterior.coords)[:-1]
    if len(points)<3:return
    footprints.append((points.mean(axis=0),points,min(330,max(3.2,height))))
for f in sorted(Path("atlas").glob("*.around")):
    for height,coords in orjson.loads(f.read_bytes()):
        add_building(np.array(coords).reshape((-1,2)),height)
atlas_index=cKDTree([b[0] for b in footprints])
for region in PROVINCES:
    raw=orjson.loads(Path(region+".geo").read_bytes())
    for _,meta,poly in raw["houses"]:
        if len(poly)<4 or meta[3] in ("roof","shed","garage","garages","hut"):continue
        array=np.column_stack(project(*np.asarray(poly).T))
        center=array[:-1].mean(axis=0)
        if all_stations.query(center)[0]>590 or atlas_index.query(center)[0]<12:continue
        try:
            height=float(str(meta[1]).split(" ")[0]) if meta[1] else float(meta[2])*3.04 if meta[2] else None
        except ValueError:height=None
        add_building(array,height or (8 if meta[3] in ("industrial","warehouse","house") else 14))
footprint_index=cKDTree([item[0] for item in footprints])
print("房屋、道路片段、公共设施",len(footprints),len(roads),len(labels),flush=True)

def build(s):
    center=np.array(s["center"])
    def local(points):
        return np.round((np.asarray(points)-center)*[1,-1],1)
    a,b=merc(*center)
    xx,yy=(a+half)/CELL,(half-b)/CELL
    tiles={}
    corners={}
    for i in range(math.floor(xx-.30),math.floor(xx+.30)+1):
        for j in range(math.floor(yy-.30),math.floor(yy+.30)+1):
            X=i*CELL-half
            Y=half-j*CELL
            p=np.array([utm(X,Y),utm(X+CELL,Y),utm(X,Y-CELL),utm(X+CELL,Y-CELL)])
            key=f"14-{i}-{j}"
            u,v=np.meshgrid(np.linspace(0,1,65),np.linspace(0,1,65))
            pts=p[0]+u.ravel()[:,None]*(p[1]-p[0])+v.ravel()[:,None]*(p[2]-p[0])
            ground=altitude(pts).reshape(65,65)
            ground=gaussian_filter(percentile_filter(ground,23,size=5),1.25)
            tiles[key]=dict(c=local(p).ravel().tolist(),e=np.rint(ground*5).astype(int).ravel().tolist(),b=[],r=[],t=[])
            corners[key]=(p[0],np.linalg.inv(np.column_stack([p[1]-p[0],p[2]-p[0]])),ground)
    def lookup(point):
        a,b=merc(*point)
        key=f"14-{math.floor((a+half)/CELL)}-{math.floor((half-b)/CELL)}"
        if key not in tiles:return None,0
        start,mat,h=corners[key]
        u,v=np.clip(mat@(point-start),0,.999999)*64
        x,y=int(u),int(v)
        du,dv=u-x,v-y
        if du+dv<=1:
            val=h[y,x]*(1-du-dv)+h[y,x+1]*du+h[y+1,x]*dv
        else:
            val=h[y+1,x+1]*(du+dv-1)+h[y,x+1]*(1-dv)+h[y+1,x]*(1-du)
        return tiles[key],round(float(val),2)
    all_roads={}
    for i in sorted(road_index.query_ball_point(center,517)):
        name,width,p,q=roads[i]
        t,ya=lookup(p)
        if t is None:continue
        _,yb=lookup(q)
        a,b=local(p),local(q)
        t['r'].append([width,a[0],round(ya+.39,2),a[1],b[0],round(yb+.39,2),b[1]])
        dist=np.linalg.norm((a+b)*.5)
        if name and dist<260 and width>=6:all_roads[name]=min(all_roads.get(name,1e4),dist)
        if i%3==0 and width>=8:
            seg=b-a
            shift=seg[::-1]*np.array([1,-1])*(width/2+1.5)/max(1,np.linalg.norm(seg))
            t['t'].append([*np.rint(a+shift),ya,5+i%4])
            x,z,y,h=t['t'][-1]
            t['t'][-1]=[x,y,z,h]
    count=0
    for i in sorted(footprint_index.query_ball_point(center,518)):
        middle,poly,height=footprints[i]
        t,level=lookup(middle)
        if t is None:continue
        count+=1
        t['b'].append([level,round(height,1),*local(poly).ravel().tolist()])
    outside=[]
    for ref,x,z,osm_id in s["exits"]:
        _,level=lookup(center+[x,-z])
        outside.append([ref,x,level,z])
    _,base=lookup(center)
    body=orjson.dumps({'tiles':tiles,'elevation':base,'exits':outside},option=orjson.OPT_SERIALIZE_NUMPY)
    (OUT/(str(s["index"])+'.gz')).write_bytes(gzip.compress(body,compresslevel=6,mtime=0))
    close_poi={}
    for j in poi_index.query_ball_point(center,495):
        dist=int(np.linalg.norm(center-landmarks[j]))
        name=labels[j]
        if len(name)>22 or name==s['name']:continue
        close_poi[name]=min(close_poi.get(name,1000),dist)
    places=[[name,close_poi[name]] for name in sorted(close_poi,key=close_poi.get)[:4]]
    return {'streets':sorted(all_roads,key=all_roads.get)[:4],'marks':places,'buildings':count,
            'exits':len(outside),'tiles':len(tiles),'roads':sum(len(t['r']) for t in tiles.values())}

result={}
for s in stations:
    if not s.get("center"):continue
    result[s['key']]=build(s)
    if len(result)%50==0:print("已处理",len(result),flush=True)
Path("areas-index.json").write_bytes(orjson.dumps(result))
print("车站、楼体、街道、出入口",len(result),*(sum(r[k] for r in result.values()) for k in ("buildings","roads","exits")))
