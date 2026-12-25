"""把高架、地面站及相邻轨道转到各站的站外局部坐标。"""
from pathlib import Path
import orjson
import gzip
import argparse

import numpy as np
from shapely.geometry import LineString,Polygon
from relief import DEST
from tilelist import network,tracks

parser=argparse.ArgumentParser()
parser.add_argument("--refresh-line", help="只重新投影已有场景中这条线路的轨道")
refresh=parser.parse_args().refresh_line
stations=orjson.loads(Path("station-refs.json").read_bytes())
compiled=orjson.loads((DEST/"tracks.json").read_bytes())
outdoor_count=0
for record in stations:
    if not record.get("center"):continue
    for line_id,stop in record["links"]:
        if refresh and line_id!=refresh:continue
        line=network[line_id]
        location=line["stations"][stop]
        if location["type"]=="tunnel":continue
        model=DEST/"places"/(str(record["index"])+".gz")
        data=orjson.loads(gzip.decompress(model.read_bytes()))
        if data.get("rail") and data["rail"]["line"]!=refresh:continue
        center=np.array(record["center"])
        survey=compiled[line_id]
        coords=np.vstack(([0,0],np.cumsum(np.array(survey["d"]).reshape(-1,2),axis=0)))*.01
        origin=np.array(tracks[line_id]["track"][0][1:])
        coords+=(origin-center)*[1,-1]
        height=np.array(survey["h"])*.01
        length=survey["at"][-1]
        pos=survey["at"][stop]
        chainage=np.linspace(0,length,len(coords))
        segments=np.array(survey["sections"])
        d=np.arange(-504,505,6)
        select=(d+pos>=-87)&(d+pos<=length+87)
        samples=d[select]+pos
        def value(arr):
            left=arr[0]+(arr[0]-arr[5])*np.maximum(0,-samples)/50
            right=arr[-1]+(arr[-1]-arr[-6])*np.maximum(0,samples-length)/50
            return np.where(samples<0,left,np.where(samples>length,right,np.interp(samples,chainage,arr)))
        x,z=value(coords[:,0]),value(coords[:,1])
        valid=segments[np.maximum(0,np.searchsorted(segments[:,0],samples,side='right')-1),1]!=0
        below=max([i for i in np.where(~valid)[0] if samples[i]<pos]+[-1])
        above=min([i for i in np.where(~valid)[0] if samples[i]>pos]+[len(x)])
        span=slice(below+1,above)
        structure=LineString(np.stack([x,z],axis=1)[span])
        corridor=structure.buffer(6)
        half_length=line['cars']*line.get('carLength', 19.2)*.5
        width=5.8 if line.get('kind')=='tram' else 11
        building=LineString(np.stack([x,z],axis=1)[np.abs(samples-pos)<half_length+7]).buffer(width,cap_style='square')
        row=np.stack([x,value(height),z,samples-pos],axis=1)[span]
        data["rail"]=dict(line=line_id,station=stop,rows=np.round(row,2).tolist())
        for tile in data["tiles"].values():
            kept=[]
            for house in tile["b"]:
                p=Polygon(np.array(house[2:]).reshape(-1,2))
                if not p.is_valid:p=p.buffer(0)
                if p.intersects(building) or p.intersects(corridor):continue
                kept.append(house)
            tile["b"]=kept
        model.write_bytes(gzip.compress(orjson.dumps(data),compresslevel=5,mtime=0))
        outdoor_count+=1
        break
print("补入站房及地面轨段",outdoor_count)
