import json,sys,os
from pathlib import Path
import numpy as np
from pyproj import Transformer
import shapely
from shapely.geometry import LineString,Point
from scipy.ndimage import gaussian_filter1d
import osmium as osm
import orjson
net={l['id']:l for l in orjson.loads(Path('network.json').read_bytes())}
direct=Transformer.from_crs(4326,32651,always_xy=True).transform
to_merc=Transformer.from_crs(32651,3857,always_xy=True).transform
to_ll=Transformer.from_crs(32651,4326,always_xy=True).transform
def make_paths():
    atlas={}
    for region in ['liaoning','shandong']:
        raw=orjson.loads(Path(region+'.geo').read_bytes())
        ways={i[1][0]:i[1:] for i in raw['tracks']}
        ids=set(m[1] for l in raw['routes'].values() for m in l if m[0]=='n')
        points={n.id:direct(n.location.lon,n.location.lat) for n in osm.FileProcessor(region+'.osm.pbf',osm.osm.NODE).with_filter(osm.filter.IdFilter(list(ids))) if n.location.valid()}
        for k,data in raw['routes'].items():
            seq=[(i,r) for t,i,r in data if t=='w']
            names=[a['name'] for a in net[k]['stations']]
            stations=[points[i] for t,i,r in data if t=='n']
            if k in ['sy4','qd6']:
                stations.reverse()
                seq.reverse()
            pts=[]
            labels=[]
            lens=[]
            errors=[]
            cum=0
            for id,role in seq:
                meta,geo=ways[id]
                coords=list(zip(*direct(*zip(*geo))))
                ref=pts[-1] if pts else stations[0]
                if np.linalg.norm(np.subtract(ref,coords[0]))>np.linalg.norm(np.subtract(ref,coords[-1])):coords.reverse()
                if pts and np.linalg.norm(np.subtract(ref,coords[0]))>10:errors.append(int(np.linalg.norm(np.subtract(ref,coords[0]))))
                seg=LineString(([pts[-1]] if pts else [])+coords)
                tunnel=meta[2] is not None and meta[2] not in ('no','false')
                bridge=meta[3] is not None and meta[3] not in ('no','false')
                value=0 if tunnel else 1 if bridge else 2
                if not labels or labels[-1][1]!=value:labels.append([cum,value])
                cum+=seg.length
                pts.extend(coords)
            rail=LineString(pts)
            ds=np.array([rail.project(Point(p)) for p in stations])
            offset=np.array([rail.distance(Point(p)) for p in stations])
            ats=np.array([s['at'] for s in net[k]['stations']])
            assert len(stations)==len(ats)
            ratios=np.diff(ds)/np.diff(ats)
            print(k,'gaps',errors,'max offset',round(offset.max(),1),'length',int(ds[-1]-ds[0]),'ratios',[(names[i+1],round(ratio,2)) for i,ratio in enumerate(ratios) if ratio<.8 or ratio>1.2], 'env',len(labels), labels[:2])
            if np.any(np.diff(ds)<100):continue
            if any(s.get('estimated') for s in net[k]['stations']):
                # 区间长度优先使用沿轨道中心线量得的长度。
                current=0
                for i,s in enumerate(net[k]['stations']):
                    if i==0:continue
                    current+=round(ds[i]-ds[i-1]) if s.get('estimated') else int(ats[i]-ats[i-1])
                    s['at']=current
                ats=np.array([s['at'] for s in net[k]['stations']])
            # 通过等距采样和高斯核将制图折线连续化。
            geom_s=np.linspace(ds[0],ds[-1],1+int((ds[-1]-ds[0])/5))
            geom_pts=shapely.get_coordinates(shapely.line_interpolate_point(rail,geom_s))
            geom_pts=gaussian_filter1d(geom_pts,5,axis=0,mode='nearest')
            # 端部原点处理，避免头 20m 的曲率异常。
            center_s=np.interp(geom_s,ds,ats)
            ft=np.array([np.interp(center_s,ats,ds),np.zeros(len(geom_s))])
            min_d=0
            for i,(l,r) in enumerate(zip(ats[:-1],ats[1:])):
                mask=(center_s>=l)&(center_s<=r)
                u=(center_s[mask]-l)/(r-l)
                dt=(ds[i+1]-ds[i])-(r-l)
                ft[0,mask]=ds[i]+(center_s[mask]-l)+dt*u*u*(3-2*u)
            smoothed=np.stack([np.interp(ft[0],geom_s,geom_pts[:,j]) for j in range(2)],axis=1)
            for s in ats:
                local=(np.abs(center_s-s)<120)
                fit=(np.abs(center_s-s)<43)
                t=center_s[local]-s
                coefs=np.polyfit(center_s[fit]-s,smoothed[fit],1)
                coefs[0]/=np.linalg.norm(coefs[0])
                u=np.clip((np.abs(t)-69)/51,0,1)
                v=(u*u*(3-2*u))[:,None]
                smoothed[local]=(1-v)*(coefs[1]+coefs[0]*t[:,None])+v*smoothed[local]
            atlas[k]={'at':ats.tolist(),'track':np.column_stack([center_s,smoothed]).round(2).tolist(),'sections':[[round(np.interp(st,ds,ats),1),kind] for st,kind in labels],'start':list(stations[0]),'city':k[:2]}
    Path('tracks.json').write_bytes(orjson.dumps(atlas,option=orjson.OPT_SERIALIZE_NUMPY))
    Path('live-network.json').write_bytes(orjson.dumps(list(net.values())))
if __name__=='__main__':make_paths()
