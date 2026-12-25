"""把道路、山坡和街区联成同一张高程网，为门口和楼体留出平整基底。"""
import gzip
import sys
import math
import orjson
import numpy as np
from pathlib import Path
from scipy.ndimage import map_coordinates
from scipy.spatial import cKDTree
from shapely import contains_xy
from shapely.geometry import Polygon
from relief import DEST
from tilelist import outdoor

def plane_surface(tile,grid):
    west,north,east,ny,wx,south,ex,sy=tile["c"]
    old=np.array(tile["e"]).reshape(33,33)*.2
    v,u=np.meshgrid(np.linspace(0,1,grid+1),np.linspace(0,1,grid+1),indexing='ij')
    x=west+(east-west)*u+(wx-west)*v
    z=north+(ny-north)*u+(south-north)*v
    values=map_coordinates(old,[v*32,u*32],mode='nearest',order=3)
    values[values<.12]=0
    values[::grid//32,::grid//32]=old
    return x,z,values

def slope_color(x):
    v=np.clip(x,0,1)
    return v*v*(3-2*v)

def civil(line):
    dest=DEST/'scenes'/(line+'.gz')
    # 只在地图导入的临时工作目录保留原始采样，允许再次校正。
    src=Path("earth-input")/(line+'.gz')
    src.parent.mkdir(exist_ok=True)
    if not src.exists():src.write_bytes(dest.read_bytes())
    info=orjson.loads(gzip.decompress(src.read_bytes()))
    tiles=info['tiles']
    grid=128 if line=='dl12' else 64
    road_pts=[]
    for tile in tiles.values():
        for width,x,y,z,xx,yy,zz in tile['r']:
            for ratio in np.linspace(0,1,6):
                road_pts.append((x+(xx-x)*ratio,z+(zz-z)*ratio,y+(yy-y)*ratio,width))
    road_pts=np.array(road_pts)
    roads=cKDTree(road_pts[:,:2])
    keys=[]
    for key,tile in tiles.items():
        x,z,values=plane_surface(tile,grid)
        pts=np.stack([x,z],axis=-1).reshape(-1,2)
        e=values.ravel()
        if tile['b']:
            tree=cKDTree(pts)
            for house in tile['b']:
                levels=np.array(house[2:]).reshape(-1,2)
                center=levels.mean(axis=0)
                region=tree.query_ball_point(center,np.max(np.linalg.norm(levels-center,axis=1))+12)
                if not region:continue
                region=np.array(region)
                mask=contains_xy(Polygon(levels).buffer(4),pts[region,0],pts[region,1])
                ind=region[mask]
                if len(ind)==0:continue
                base=np.percentile(e[ind],35)
                level=np.clip(base,house[0]-3.,house[0]+2.5)
                e[ind]=np.minimum(e[ind],level+.25)
                house[0]=round(level,1)
        dist,ii=roads.query(pts,distance_upper_bound=24)
        valid=np.where(np.isfinite(dist))[0]
        if len(valid):
            width=road_pts[ii[valid],3]
            straight=road_pts[ii[valid],2]-.42
            influence=1-slope_color((dist[valid]-width*.5-2)/11)
            e[valid]=(1-influence)*e[valid]+influence*straight
        values=np.round(e.reshape(grid+1,grid+1)*5)*.2
        tile['e']=np.rint(values.ravel()*5).astype(int).tolist()
        keys.append(key)

    # 相邻块共享同一边界。施工去掉的地形要在接缝另一侧同步。
    for key in keys:
        x,y=map(int,key.split('-'))
        for destkey,upto,fromside in [(f'{x+1}-{y}',np.s_[:,-1],np.s_[:,0]),(f'{x}-{y+1}',np.s_[-1,:],np.s_[0,:])]:
            if destkey not in tiles:continue
            a=np.array(tiles[key]["e"]).reshape(grid+1,grid+1)
            b=np.array(tiles[destkey]["e"]).reshape(grid+1,grid+1)
            border=np.minimum(a[upto],b[fromside])
            a[upto]=b[fromside]=border
            tiles[key]["e"]=a.ravel().tolist()
            tiles[destkey]["e"]=b.ravel().tolist()

    for tile in tiles.values():
        c=tile['c']
        S=np.array(c[:2])
        inv=np.linalg.inv(np.array([c[2:4],c[4:6]]).T-S[:,None])
        data=np.array(tile['e']).reshape(grid+1,grid+1)*.2
        def getlevel(x,z):
            u,v=np.clip(inv@([x,z]-S),0,.9999999)*grid
            a,b=int(u),int(v)
            u-=a
            v-=b
            if u+v<=1:return data[b,a]*(1-u-v)+data[b,a+1]*u+data[b+1,a]*v
            return data[b+1,a+1]*(u+v-1)+data[b+1,a]*(1-u)+data[b,a+1]*(1-v)
        for t in tile['t']:
            t[1]=round(float(getlevel(t[0],t[2])),1)
    result=orjson.dumps(info,option=orjson.OPT_SERIALIZE_NUMPY)
    compressed=gzip.compress(result,compresslevel=5,mtime=0)
    dest.write_bytes(compressed)
    print(line,grid,len(compressed),flush=True)

for name in sys.argv[1:] or outdoor:civil(name)
