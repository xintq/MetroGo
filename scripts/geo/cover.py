"""在 ESA WorldCover 确认的林地和灌丛布置不同密度的近景树冠。"""
from pathlib import Path
from functools import lru_cache
import sys
import gzip

import numpy as np
import rasterio
from rasterio.windows import Window
from scipy.spatial import cKDTree
import orjson
from shapely import contains_xy
from shapely.geometry import Polygon

from tilelist import tracks, outdoor
from relief import DEST,TO_LL

@lru_cache(maxsize=6)
def worldcover(key):
    return rasterio.open("landcover/"+key+".tif")

def classes(x,z,origin):
    lon,lat=TO_LL(origin[0]+x,origin[1]-z)
    return sample_lonlat(lon,lat)

def sample_lonlat(lon,lat):
    tile_y=np.floor(lat/3).astype(int)*3
    tile_x=np.floor(lon/3).astype(int)*3
    indices=tile_y*1000+tile_x
    out=np.zeros_like(lon,dtype=np.uint8)
    for k in np.unique(indices):
        y,i=divmod(k,1000)
        key=f"N{y}E{i:03}"
        mask=indices==k
        raster=worldcover(key)
        col=np.clip(((lon[mask]-i)*12000).astype(int),0,35999)
        row=np.clip(((y+3-lat[mask])*12000).astype(int),0,35999)
        c0,r0=col.min(),row.min()
        crop=raster.read(1,window=Window(c0,r0,col.max()-c0+1,row.max()-r0+1))
        out[mask]=crop[row-r0,col-c0]
    return out

def local_uv(tile, coords):
    """反解投影后的四边形网格。单纯的三点仿射变换会在右下角漏取一小条地面。"""
    pts = np.array(tile["c"]).reshape(4, 2)
    inverse = np.linalg.inv((pts[1:3]-pts[0]).T)
    base = inverse @ (coords-pts[0]).T
    skew = inverse @ (pts[3]-pts[2]-pts[1]+pts[0])
    uv = base
    for _ in range(3):
        uv = base-skew[:, None]*(uv[0]*uv[1])
    return uv


def sample(tile,coords):
    grid=round(np.sqrt(len(tile['e'])))-1
    values=np.array(tile['e']).reshape(grid+1,grid+1)*.2
    u,v=np.clip(local_uv(tile,coords),0,.999999999)*grid
    i,j=u.astype(int),v.astype(int)
    a,b=u-i,v-j
    return np.where(a+b<=1,values[j,i]*(1-a-b)+values[j,i+1]*a+values[j+1,i]*b,
                    values[j+1,i+1]*(a+b-1)+values[j+1,i]*(1-a)+values[j,i+1]*(1-b))

def wooded(tile,origin,tree,radius,dense):
    p=np.asarray(tile["c"]).reshape(4,2)
    rng=np.random.default_rng(int(abs(np.sum(p)*377)))
    step=13 if dense else 18
    w,z=(p[1]-p[0]),(p[2]-p[0])
    count=int(np.linalg.norm(w)/step)
    u,v=np.meshgrid(np.arange(count),np.arange(count))
    u=(u.ravel()+rng.uniform(.09,.91,count**2))/count
    v=(v.ravel()+rng.uniform(.09,.91,count**2))/count
    pts=p[0]+u[:,None]*w+v[:,None]*z
    dist=tree.query(pts,distance_upper_bound=radius)[0]
    keep=(dist>14)&(dist<radius)
    if not np.any(keep):return 0
    pts,dist=pts[keep],dist[keep]
    tag=classes(pts[:,0],pts[:,1],origin)
    test=rng.random(len(pts))
    candidates=(tag==10)|((tag==20)&(test<.67))|((tag==30)&(test<.08))
    if not np.any(candidates):return 0
    if tile['r']:
        rows=np.array(tile['r'])
        a,b=rows[:,[1,3]],rows[:,[4,6]]
        road=cKDTree(np.concatenate([a,(a+b)*.5,b]))
        candidates&=road.query(pts)[0]>9.7
    if tile['t']:
        candidates&=cKDTree(np.array(tile['t'])[:,[0,2]]).query(pts)[0]>6.8
    for house in tile['b']:
        if not np.any(candidates):break
        poly=np.asarray(house[2:]).reshape(-1,2)
        within=np.all((pts>poly.min(axis=0)-5)&(pts<poly.max(axis=0)+5),axis=1)&candidates
        if not np.any(within):continue
        region=Polygon(poly).buffer(4)
        candidates[within]&=~contains_xy(region,pts[within,0],pts[within,1])
    pos=pts[candidates]
    if not len(pos):return 0
    tree_type=tag[candidates]
    y=sample(tile,pos)
    h=np.where(tree_type==10,rng.uniform(5.5,12.8,len(y)),rng.uniform(1.7,4.35,len(y)))
    valid=y>.32
    tile['grove']=np.rint(np.column_stack([pos[:,0],y,pos[:,1],h])[valid]*10).astype(int).ravel().tolist()
    return int(np.sum(valid))

def pack(file_name,origin,tree,limit,dense):
    data=orjson.loads(gzip.decompress(file_name.read_bytes()))
    count=0
    for tile in data['tiles'].values():
        count+=wooded(tile,origin,tree,limit,dense)
    temp=file_name.with_suffix('.next')
    temp.write_bytes(gzip.compress(orjson.dumps(data),compresslevel=5,mtime=0))
    temp.replace(file_name)
    return count

def run(line):
    coords=np.array(tracks[line]['track'])
    origin=coords[0,1:]
    tree=cKDTree((coords[:,1:]-origin)*[1,-1])
    total=pack(DEST/'scenes'/(line+'.gz'),origin,tree,475 if line=='dl12' else 307,line=='dl12')
    print(line,total,flush=True)

if __name__ == "__main__":
    for line in sys.argv[1:] or outdoor:
        if line=='areas':
            total=0
            for record in orjson.loads(Path('station-refs.json').read_bytes()):
                if not record.get('center'):continue
                total+=pack(DEST/'places'/(str(record['index'])+'.gz'),np.array(record['center']),cKDTree([[0,0]]),466,False)
            print("站外植被",total,flush=True)
        else:run(line)
