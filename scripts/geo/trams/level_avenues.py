"""让已烘焙的街道、地形和门口在地面电车两侧相接。跨桥段按桥下原始标高处理。"""
import gzip
import numpy as np
import orjson
from scipy.spatial import cKDTree
from relief import DEST
from cover import sample


def blend(x):
    t = np.clip(x, 0, 1)
    return t*t*(3.-2*t)


class Avenue:
    def __init__(self, track):
        length=track["at"][-1]
        rows=np.vstack(([0,0],np.cumsum(np.array(track["d"]).reshape(-1,2),axis=0)))*.01
        nodes=np.linspace(0,length,len(rows))
        meters=np.arange(0,length+.1)
        self.center=np.column_stack([np.interp(meters,nodes,r) for r in rows.T])
        self.height=np.interp(meters,nodes,track["h"])*.01
        self.tree=cKDTree(self.center)
        sections=np.array(track['sections'])
        kinds=sections[np.searchsorted(sections[:,0],meters,side='right')-1,1]
        self.mask=(kinds==2).astype(float)
        # 过渡区使用连续的接坡。保留桥下原有道路和水系。
        for end,_ in sections[1:]:
            self.mask*=blend((np.abs(meters-end)-2)/46)

    def adjust(self, coords, initial, road=False):
        gap,i=self.tree.query(coords)
        factor=(1.-blend((gap-30.)/68.))*self.mask[i]
        # 人行道标高比钢轨高 12.6 厘米。原路面置于电车道下，外侧逐渐过渡到道路高程。
        margin=.242-.153*blend((gap-12.)/5.) if road else .32
        target=self.height[i]-margin
        return initial+factor*(target-initial)

    def corridor(self):
        road=[]
        for i in range(0,len(self.height)-4,4):
            if self.mask[i+2]<.5:continue
            road.append([*self.center[i],*self.center[i+4],self.height[i+2]])
        return np.array(road)


tracks=orjson.loads((DEST/"tracks.json").read_bytes())
for service in ["dl201","dl202"]:
    avenue=Avenue(tracks[service])
    dest=DEST/"scenes"/(service+".gz")
    data=orjson.loads(gzip.decompress(dest.read_bytes()))
    tiles=data["tiles"]
    for tile in tiles.values():
        level=np.asarray(tile["e"])*.2
        n=round(len(level)**.5)
        u,v=np.meshgrid(np.linspace(0,1,n),np.linspace(0,1,n))
        u,v=u.ravel()[:,None],v.ravel()[:,None]
        a,b,c,d=np.array(tile['c']).reshape(4,2)
        xy=a*(1-u)*(1-v)+b*u*(1-v)+c*(1-u)*v+d*u*v
        tile['e']=np.rint(avenue.adjust(xy,level)*5.).astype(int).tolist()
        for row in tile['b']:
            center=np.array(row[2:]).reshape(-1,2).mean(axis=0)
            row[0]=round(float(sample(tile,center[None,:])[0]),2)
        tile.pop('frontages',None)
    for road in data['roads']:
        points=np.asarray(road['points']).reshape(-1,5)
        coords=points[:,[0,2]]*.01
        layer=avenue.adjust(coords,points[:,1]*.01,True)
        distances=points[:,3]*.01
        # 坡度约束不移动道路的平面位置和转弯中心。
        budget=distances*(.098 if road["rank"]>=3 else .155)
        layer=np.minimum.accumulate(layer-budget)+budget
        layer=np.minimum.accumulate((layer+budget)[::-1])[::-1]-budget
        points[:,1]=np.rint(layer*100)
        road['points']=points.ravel().tolist()
    # 清除道路冲突时的附加检查带，允许两个方向共用同一组三维街区。
    data["tramClearance"]=np.round(avenue.corridor(),2).tolist()
    tmp=dest.with_suffix(".grade")
    tmp.write_bytes(gzip.compress(orjson.dumps(data),compresslevel=5,mtime=0))
    tmp.replace(dest)
    print(service,len(tiles),'块地面',len(data['roads']),'条相邻道路')
