"""在鸟瞰图的道路下限制地面高差，避免道路直接越过新台地的陡边。"""
import argparse
from pathlib import Path
import orjson
import numpy as np
from scipy.ndimage import binary_dilation
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra
from scipy.spatial import cKDTree
from survey import (read, save, grid_delta, interpolate, tile_points, smooth, station_id)
from bake import pack, sew, keep_shore
import upper_streets


def road_distance(tiles,xy,omit_bridges=False):
    """以机动车道实际宽度计算路缘距离。步道和石阶可以沿山坡上行。"""
    detached=set()
    if omit_bridges:
        for _,_,indices,_,_ in upper_streets.PROFILES:
            detached.update((upper_streets.KEY,i) for i in indices)
    roads = np.asarray([r[:8] for key,t in tiles.items() for i,r in enumerate(t["r"])
                        if r[0]>=3.6 and r[7] and (key,i) not in detached])
    if not len(roads):
        return np.full(len(xy),np.inf)
    start = roads[:,[1,3]]
    vec = roads[:,[4,6]]-start
    length = np.linalg.norm(vec,axis=1)
    squared = np.maximum(1e-8,length**2)
    tree = cKDTree(start+vec*.5)
    result = np.full(len(xy),np.inf)
    for begin in range(0,len(xy),5000):
        points = xy[begin:begin+5000]
        dist,idx = tree.query(points,k=6,distance_upper_bound=30.)
        idx[~np.isfinite(dist)] = 0
        diff = points[:,None]-start[idx]
        fraction = np.clip(np.sum(diff*vec[idx],axis=2)/squared[idx],0,1)
        separation = np.linalg.norm(diff-vec[idx]*fraction[:,:,None],axis=2)-roads[idx,0]*.5
        result[begin:begin+len(points)] = np.min(np.where(np.isfinite(dist),separation,np.inf),axis=1)
    return result


def tuwan(tiles):
    # 土湾站东侧 OSM 1296069408 从洞顶上方绕行。保留山腰上的公路和临街两栋房。
    sample=tiles["14-13037-6783"]["r"][213]
    assert sample[0]==5.4 and sample[1]==93.63 and sample[3]==80.58
    for key in ["14-13037-6783","14-13038-6783"]:
        tile=tiles[key]
        step=512
        delta=grid_delta(tile) if "slopes" in tile else np.zeros((step+1,step+1),np.int16)
        u,v=(a.ravel() for a in np.meshgrid(np.arange(step+1)/step,np.arange(step+1)/step))
        x,z=tile_points(tile["c"],u,v).T
        center=np.interp(x,[-45,18,61,94,152,174,223,278,343,386,439,475,557],
                          [160,139,116,81,39,32,36,34,26,32,25,17,10])
        level=np.interp(x,[-45,0,45,95,137,185,225,279,345,386,440,473,540],
                         [326,325,325,328,331,331,328,322,315,310,302,296,282])
        w=smooth((x+44)/75)*smooth((550-x)/75)
        w*=smooth((z+46)/29)*smooth((57-np.abs(z-center))/36)
        w*=smooth((np.hypot(np.maximum(0,x-122),z+9)-24)/18)
        use=np.flatnonzero(w>0)
        raw=interpolate(np.asarray(tile["e"]).reshape(65,65),np.column_stack((u[use],v[use])))*.2
        old=raw+delta.flat[use]*.01
        goal=level[use]+np.clip(z[use]-center[use],-18,18)*.025
        delta.flat[use]=np.rint((old+(goal-old)*w[use]-raw)*100)
        keep_shore(tile,delta)
        pack(tile,delta,8)


def mall_access(tiles,patches):
    """锦辉北侧小街先沿后墙向东，再接北侧小区。原始大屋面的高值超出局部细格。"""
    key="14-13725-6266"
    tile=tiles[key]
    assert tile["surveyed"]["32"][0]==232926433
    delta=patches[key]
    size=len(delta)
    u,v=(a.ravel() for a in np.meshgrid(np.linspace(0,1,size),np.linspace(0,1,size)))
    x,z=tile_points(tile["c"],u,v).T
    weight=smooth((x-11)/22)*smooth((116-x)/24)*smooth((z+112)/32)*smooth((-20-z)/8)
    curb=17.65+.164*np.maximum(-z-24,0)+.005*(x-70)
    original=interpolate(np.asarray(tile["e"]).reshape(65,65),np.column_stack((u,v)))*.2
    current=original+delta.ravel()*.01
    change=np.minimum(0,curb-current)*weight
    delta+=np.rint(change.reshape(delta.shape)*100).astype(np.int16)


def restore(area,num):
    tiles=area["tiles"]
    if num==642:
        tuwan(tiles)
    divisions=max((tile["slopes"]["divisions"] for tile in tiles.values() if tile.get("slopes")),default=0)
    if not divisions:
        return
    step=64*divisions
    keys = np.array([list(map(int,k.split("-"))) for k in tiles])
    relative=(keys[:,1:]-keys[:,1:].min(axis=0))*step
    stride=1+int(relative[:,0].max())+step
    patches={}
    touched={}
    records=[]
    for (key,tile),(x,y) in zip(tiles.items(),relative):
        if not tile.get("slopes"):continue
        assert tile["slopes"]["divisions"]==divisions
        delta=grid_delta(tile)
        patches[key]=delta
        j,i = np.nonzero(binary_dilation(delta!=0,structure=np.ones((3,3),bool)))
        if not len(i):continue
        uv=np.column_stack((i,j))/step
        xyz=tile_points(tile["c"],*uv.T)
        raw=interpolate(np.asarray(tile["e"]).reshape(65,65),uv)*.2
        ids=(j+y)*stride+(i+x)
        touched[key]=(j,i,ids)
        records.append(np.column_stack((ids,xyz,raw,delta[j,i]*.01)))
    if not records:return
    data=np.vstack(records)
    ids,first=np.unique(data[:,0].astype(int),return_index=True)
    table=data[first]
    xy=table[:,1:3]
    original=table[:,3]
    inc=table[:,4]
    step_m=2120/step
    gap=road_distance(tiles,xy)
    if gap.min()>step_m*2:
        return
    # 两个相邻顶点的高程差受路面纵横坡限制。每个方向的不等式都作为一条有向边。
    # 额外的一行顶点从相邻地块取得，同一位置共用一个标高。
    n=len(inc)
    rows=[]
    cols=[]
    for shift in [stride,1,stride+1,stride-1]:
        nxt=ids+shift
        next_id=np.searchsorted(ids,nxt)
        valid=(next_id<n) & (ids[np.minimum(next_id,n-1)]==nxt)
        rows.append(np.flatnonzero(valid))
        cols.append(next_id[valid])
    first=np.concatenate(rows)
    second=np.concatenate(cols)
    span=np.linalg.norm(xy[first]-xy[second],axis=1)
    diff=original[second]-original[first]
    now=diff+inc[second]-inc[first]
    # 路缘以外再保护一个细格，紧接道路的半格不能突然抬升。
    distance=np.maximum(gap[first],gap[second])
    margin=step_m*.88
    clear=smooth((distance-margin)/2.8)
    safe=np.maximum(.165*span,np.abs(diff))
    outside=np.maximum.reduce([.92*span,np.abs(diff),np.abs(now)])
    allowed=safe+clear*(outside-safe)
    if (abs(now)-allowed).max(initial=0)<.1:return
    source=np.r_[first,second,np.full(n,n)]
    destination=np.r_[second,first,np.arange(n)]

    def envelope(sign):
        # 虚拟源点给出原来允许的填土或挖方量。最短路径将所有相邻上限一起传播。
        upper=np.maximum(0,inc*sign)
        limits=np.maximum(0,np.r_[allowed-diff*sign,allowed+diff*sign,upper])
        graph=csr_matrix((limits,(source,destination)),shape=(n+1,n+1))
        return dijkstra(graph,indices=n)[:n]

    upper=envelope(1)
    lower=-envelope(-1)
    corrected=np.clip(inc,lower,upper)
    result=inc+(corrected-inc)*smooth((12.5-gap)/(12.5-1.42*step_m))
    if num==493:
        # 这三个入口在上层引道东面，下层车道的标高不能直接传到出入口。
        lowgap=road_distance(tiles,xy,True)
        x,z=xy.T
        access=np.array([[62.3,74.8],[74.7,-14.9],[102.2,-42.2]])
        clearance=cKDTree(access).query(xy)[0]
        edge=np.interp(z,[-74,-49,-38,-20,24,66,79,115,147],[155,110,85,73,71,62,60,44,72])
        east=smooth((x-edge+2)/7)*smooth((z+97)/30)*smooth((160-z)/60)
        safe=smooth((lowgap-3.65)/3.8)*np.maximum(east,smooth((8.4-clearance)/4.1))
        safe*=1-smooth((z-42)/17)*smooth((103-z)/17)*smooth((62.5-x)/6.)
        result+=(inc-result)*safe
    shift=np.abs(inc-result)
    if shift.max(initial=0)<.02:return
    out=np.rint(result*100).astype(np.int16)
    for key,(j,i,subset) in touched.items():
        patches[key][j,i]=out[np.searchsorted(ids,subset)]
    if num==446:
        mall_access(tiles,patches)
    sew(patches)
    for key,delta in patches.items():
        if np.any(delta):pack(tiles[key],delta,divisions)
        else:del tiles[key]["slopes"]
    if num==493:
        upper_streets.prepare(area)
    return {"site":num,"adjustedNodes":int(np.sum(shift>.1)),"peakAdjustment":round(float(shift.max()),2)}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api",type=Path,required=True)
    parser.add_argument("--report",type=Path,required=True)
    args=parser.parse_args()
    api=args.api.resolve()
    if api in (Path("public/api").resolve(),Path("dist/api").resolve()):
        parser.error("必须传入未发布的独立工作副本")
    points=set()
    places=read(api/"places.json")["places"]
    for line in read(api/"network.json"):
        for station in line["stations"]:
            if station["type"]!="tunnel":
                points.add(station_id(places,line,station))
    assert len(points)==226
    records=[]
    for num in sorted(points):
        file_name=api/f"places/{num}.gz"
        area=read(file_name)
        result=restore(area,num)
        if result is None:
            continue
        save(file_name,area)
        records.append(result)
        print(num,flush=True)
    args.report.write_bytes(orjson.dumps(records,option=orjson.OPT_INDENT_2)+b"\n")


if __name__=="__main__":
    main()
