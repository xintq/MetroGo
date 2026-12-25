import numpy as np
from pathlib import Path
import orjson,gzip
from shapely.geometry import LineString
from shapely import get_parts
from relief import DEST
for name,t in orjson.loads((DEST/'tracks.json').read_bytes()).items():
    xy=np.vstack(([0,0],np.cumsum(np.array(t['d']).reshape(-1,2),axis=0)))*.01
    rail=LineString(xy)
    s=np.linspace(0,t['at'][-1],len(xy))
    dl=np.r_[0,np.cumsum(np.linalg.norm(np.diff(xy,axis=0),axis=1))]
    groups=[]
    for road in orjson.loads(gzip.decompress((DEST/'scenes'/(name+'.gz')).read_bytes()))['roads']:
        if road['rank']<1 or road['bridge']:continue
        pos=np.asarray(road['points']).reshape(-1,5)[:,[0,2]]*.01
        lane=LineString(pos)
        for pt in get_parts(rail.intersection(lane)):
            if pt.geom_type!='Point':continue
            u,v=rail.project(pt),lane.project(pt)
            a=np.array(rail.interpolate(u+6).coords[0])-np.array(rail.interpolate(max(0,u-6)).coords[0])
            b=np.array(lane.interpolate(v+6).coords[0])-np.array(lane.interpolate(max(0,v-6)).coords[0])
            if abs(a@b)>.675*np.linalg.norm(a)*np.linalg.norm(b):continue
            station=np.interp(u,dl,s)
            if np.min(np.abs(np.array(t["at"])-station))<25:continue
            if [kind for at,kind in t['sections'] if at<=station][-1]==1:continue
            groups.append((round(station),road['name']))
    found=[]
    for u,road in sorted(groups):
        if not found or found[-1][0]<u-32:found.append([u,road])
        else:found[-1][0]=int((found[-1][0]+u)/2)
    print(name,len(found),[n[0] for n in found])
    print([x[1] for x in found])
