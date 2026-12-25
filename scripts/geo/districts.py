"""合并 OpenStreetMap、GlobalBuildingAtlas、Copernicus DEM 与每条线的坐标。"""
from region_profile import EPSG, PROVINCES, CITIES
from tilelist import *
from relief import Surface, mountain_bounds, DEST as dest
from scipy.spatial import cKDTree
from shapely.geometry import Polygon,LineString
from shapely import contains_xy
import gzip,sys

(dest/'scenes').mkdir(exist_ok=True)
compiled=orjson.loads((dest/'tracks.json').read_bytes())
world=Transformer.from_crs(4326,EPSG,always_xy=True).transform

def transform_xy(x,z,ox,oy):
    return [int(round(x-ox)),int(round(oy-z))]
def make_atlas():
    files=list(Path('atlas').glob('*.near'))
    data=[]
    for f in files:
        for h,poly in orjson.loads(f.read_bytes()):
            pts=np.array(poly).reshape((-1,2))
            if len(pts)<3:continue
            data.append((pts.mean(axis=0),h,pts))
    return data
gba=make_atlas()
gba_tree=cKDTree([a[0] for a in gba])
def building_layer(city,raw):
    data=[]
    for area,meta,poly in raw['houses']:
        if city!=area:continue
        if meta[3] in ('roof','shed','garage','garages','hut'): continue
        coords=np.column_stack(world(*np.array(poly).T))
        if len(coords)<4:continue
        c=coords[:-1].mean(axis=0)
        if gba_tree.query(c)[0]<9:continue
        p=Polygon(coords)
        if p.area<38:continue
        try:h=float(str(meta[1]).split(' ')[0]) if meta[1] else float(meta[2])*3.04 if meta[2] else None
        except:h=None
        h=h or (9 if meta[3] in ('industrial','warehouse','house') else min(48,6+3*int(math.sqrt(p.area)/5)))
        if not p.is_valid:p=p.buffer(0)
        if p.geom_type!='Polygon':continue
        data.append((c,h,np.array(p.simplify(1.0).exterior.coords)[:-1]))
    data.extend(gba)
    return data
def writegeo(line,buildings,raw):
    surface=Surface(line,compiled)
    tracktree=surface.tree
    origin=surface.origin
    targets=surface.centers
    deck=surface.immersion
    elevation=surface.elevation
    tiles={}
    corners={}
    for x,y in get_tiles(line):
        X=x*size-half
        Y=half-y*size
        p=np.array([utm(X,Y),utm(X+size,Y),utm(X,Y-size),utm(X+size,Y-size)])
        center=p.mean(axis=0)
        offsets=p-origin
        offsets[:,1]*=-1
        g=np.linspace(0,1,33)
        u,v=np.meshgrid(g,g)
        pts=(p[0]+u.ravel()[:,None]*(p[1]-p[0])+v.ravel()[:,None]*(p[2]-p[0]))
        heights=elevation(pts).reshape(33,33)
        key=f'{x}-{y}'
        tiles[key]=dict(c=offsets.round(2).ravel().tolist(),e=np.rint(heights*5).astype(int).ravel().tolist(),b=[],r=[],t=[])
        corners[key]=(p[0],np.linalg.inv(np.column_stack([p[1]-p[0],p[2]-p[0]])),heights)
    def lookup(x,y):
        a,b=merc(x,y)
        tileid=f'{math.floor((a+half)/size)}-{math.floor((half-b)/size)}'
        if tileid not in tiles:return None,0
        start,mat,heights=corners[tileid]
        tx,ty=np.clip(mat @ ([x,y]-start),0,.99999)*32
        u,v=int(tx),int(ty)
        dx,dy=tx-u,ty-v
        z=(heights[v,u]*(1-dx)+heights[v,u+1]*dx)*(1-dy)+(heights[v+1,u]*(1-dx)+heights[v+1,u+1]*dx)*dy
        return tiles[tileid],round(z,1)
    centers=np.array([b[0] for b in buildings])
    dd,ii=tracktree.query(centers,distance_upper_bound=745)
    for i in np.where(np.isfinite(dd)&(dd>11))[0]:
        center,height,poly=buildings[i]
        t,base=lookup(*center)
        if not t:continue
        p=Polygon(poly) if len(poly)>2 else None
        if p is None or p.area<41 or p.area>55000:continue
        if dd[i]<76:
            j=ii[i]
            if p.distance(LineString(targets[max(j-36,0):j+36]))<11.2: continue
        if dd[i]>430 and p.area<90 and height<7:continue
        poly=poly-origin
        poly[:,1]*=-1
        t['b'].append([base,round(min(320,max(3.2,height)),1)]+poly.round(1).ravel().tolist())
    # 按路网抽取道路中心线以及沿街树木。
    widths={'residential':5.4,'service':3.7,'motorway':13,'trunk':12,'primary':10,'primary_link':6,'secondary':7.4,'tertiary':6.1,'unclassified':5}
    for area,meta,pts in raw['roads']:
        if area!=line[:2] or meta[2] or len(pts)<2:continue
        mid=world(*pts[len(pts)//2])
        if tracktree.query(mid)[0]>800:continue
        xy=np.column_stack(world(*np.array(pts).T))
        road=LineString(xy).simplify(.9)
        samples=int(road.length//14)+2
        if samples>650: continue
        points=[road.interpolate(j/(samples-1),normalized=True).coords[0] for j in range(samples)]
        dist,indices=tracktree.query(points)
        last=None
        for j,(pt,d) in enumerate(zip(points,dist)):
            if d>275 or (d<6 and deck[indices[j]]<4):last=None;continue
            t,y=lookup(*pt)
            if t is None:last=None;continue
            px,pz=transform_xy(*pt,*origin)
            node=[px,round(y+.15,1),pz]
            if last:
                width=widths[meta[0]]
                t['r'].append([width]+last+node)
                if width>6 and d>21 and j%2==0:
                    length=max(1,math.hypot(last[0]-px,last[2]-pz))
                    t['t'].append([int(px+(last[2]-pz)/length*(width*.5+2)),int(y),int(pz-(last[0]-px)/length*(width*.5+2)),5+j%5])
            last=node
    rng=np.random.default_rng(128)
    for area,meta,pts in raw['trees']:
        if area!=line[:2] or len(pts)<4:continue
        center=world(*pts[0])
        if tracktree.query(center)[0]>1000:continue
        p=Polygon(np.column_stack(world(*np.array(pts).T)))
        x0,y0,x1,y1=p.bounds
        count=min(460,round(p.area/66))
        x=rng.uniform(x0,x1,count)
        y=rng.uniform(y0,y1,count)
        dist,_=tracktree.query(np.asarray([x,y]).T)
        for i in np.where(contains_xy(p,x,y)&(dist>13)&(dist<260))[0]:
            t,e=lookup(x[i],y[i])
            if t is None:continue
            px,pz=transform_xy(x[i],y[i],*origin)
            t['t'].append([px,round(e,1),pz,int(rng.integers(4,11))])
    rows=orjson.dumps({'tiles':tiles,'mountains':mountain_bounds(line,origin)},option=orjson.OPT_SERIALIZE_NUMPY)
    (dest/'scenes'/(line+'.gz')).write_bytes(gzip.compress(rows,compresslevel=6,mtime=0))
    print(line,len(tiles),sum(len(t['b']) for t in tiles.values()),sum(len(t['t']) for t in tiles.values()),sum(len(t['r']) for t in tiles.values()),len(rows),flush=True)
targets=sys.argv[1:] or outdoor
for region in PROVINCES:
    if region=='liaoning' and all(name.startswith('qd') for name in targets):continue
    if region=='shandong' and all(not name.startswith('qd') for name in targets):continue
    raw=orjson.loads(Path(region+'.geo').read_bytes())
    for city in CITIES[region]:
        group=building_layer(city,raw)
        for line in targets:
            if line.startswith(city):writegeo(line,group,raw)
