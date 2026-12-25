"""牛角沱站外的渝澳大桥及上清寺一侧引道。站区按 OSM 的连接点分层。"""
import numpy as np
from scipy.interpolate import PchipInterpolator
import shapely
from shapely import LineString,Polygon,Point
from survey import elevations, grid_delta, tile_points, interpolate
from bake import pack, keep_shore

KEY="14-13040-6782"
# 名称、OSM way 编号、按行驶顺序排列的路段、里程和桥面标高、箱梁深度。
# 渝澳大桥从 2 号线上方、3 号线下方通过。桥高按地形、原驾驶道路及两条线的净空估算。
PROFILES=[
    ("渝澳大桥",[40541136,1480166319],[*range(48),*range(1494,1499)],
     [(0,196.94),(96,201.1),(350,207.5),(500,210.7),(558.92,211.62),(600,211.71)],1.9),
    ("渝澳大桥分流引道",[176482900],list(range(292,300)),
     [(0,211.62),(18,212.42),(70,216.14),(82.07,216.91)],1.5),
    ("上清寺匝道",[458579960,176512358,482914416],[*range(702,706),*range(344,350),*range(745,763)],
     [(0,235.94),(64,232.7),(120,231.1),(165,226.74),(200,222.67),(255,214.9),(279.13,211.71)],1.4),
]


def approach_ground(tiles):
    tile=tiles[KEY]
    delta=grid_delta(tile)
    width=len(delta)-1
    u,v=(a.ravel() for a in np.meshgrid(np.arange(width+1)/width,np.arange(width+1)/width))
    xy=tile_points(tile["c"],u,v)
    uv=np.column_stack((u,v))
    initial=interpolate(np.asarray(tile["e"]).reshape(65,65),uv)*.2
    grade=initial+delta.ravel()*.01
    # 接地点的路面中心与铺装相差约 12 厘米。转弯和分流处留出共同的接坡面。
    for x,z,base,inner,sx,sz in [(-494.42,-130.35,196.8,11.,0,0),(21.31,159.8,211.57,11.,0,0),
                           (24.39,144.84,211.57,7.,0,0),(34.85,202.94,216.75,13.,.035,.059),
                           (156.81,-40.15,235.8,7.,.06,.013)]:
        distance=np.linalg.norm(xy-[x,z],axis=1)
        grade_at_tip=base+(xy[:,0]-x)*sx+(xy[:,1]-z)*sz
        limit=np.maximum(0,distance-inner)*.47
        grade=np.clip(grade,grade_at_tip-limit,grade_at_tip+limit)
    grid=np.rint((grade-initial)*100).astype(np.int16).reshape(delta.shape)
    keep_shore(tile,grid)
    pack(tile,grid,8)


def prepare(area):
    tiles=area["tiles"]
    approach_ground(tiles)
    tile=tiles[KEY]
    decks=[]
    used=set()
    for title,ways,rows,knots,depth in PROFILES:
        selected=np.asarray([tile['r'][i][:8] for i in rows])
        width=selected[0,0]
        lanes=int(selected[0,7])
        assert (selected[:,0]==width).all() and (selected[:,7]==lanes).all()
        assert (selected[1:,[1,3]]==selected[:-1,[4,6]]).all()
        xy=np.vstack((selected[:,[1,3]],selected[-1,[4,6]]))
        stations=np.r_[0,np.cumsum(np.linalg.norm(np.diff(xy,axis=0),axis=1))]
        vertices=np.asarray(knots)
        assert abs(stations[-1]-vertices[-1,0])<.25
        vertices[-1,0]=stations[-1]
        height=PchipInterpolator(*vertices.T)(stations)
        # 保留梁板、护栏和离线避让的墩柱。站区不沿桥重复放行车视角的路牌。
        # 标记与 viaduct.ts 中的 NO_OVERHEAD、NO_ROAD_PIER 和 RAISED_DECK 对应。
        flags=np.full(len(stations),16+32+64)
        flags[[0,-1]]+=1
        if title=="渝澳大桥":
            # 分流处仅打开相应护栏。主桥的车道标线在弯道和上跨处仍然连续。
            flags[(stations>=536)&(stations<=584)] |= 128
        if title=="渝澳大桥分流引道":
            flags[stations<23] |= 129
        points=np.column_stack((np.rint(xy[:,0]*100),np.rint(height*100),np.rint(xy[:,1]*100),
                                np.rint(stations*100),flags))
        assert not used.intersection(rows)
        span={"way":ways[0],"at":round(stations[-1]*.5,2),"from":0,"to":round(float(stations[-1]),2),
              "depth":depth,"piers":[]}
        decks.append({"name":title,"ref":"","rank":3 if width>8 else 2,"lanes":lanes,"one":True,
                      "width":float(width),"speed":40,"dirt":False,"bridge":True,"overpass":span,
                      "points":points.astype(int).ravel().tolist(),"rows":rows,"sources":ways})
        used.update(rows)
    tile["stationDecks"]=decks
    supports(tiles,area,decks,used)


def supports(tiles,area,decks,used,owner=KEY):
    guards=[];margins=[]

    def avoid(gap,shape):
        guards.append(shape)
        margins.append(gap)

    for name,part in tiles.items():
        for i,row in enumerate(part['r']):
            if name==owner and i in used:continue
            if row[7]==0 and row[0]<2:continue
            avoid(row[0]*.5+1.6,LineString([[row[1],row[3]],[row[4],row[6]]]))
        for row in part["b"]:
            avoid(2.2,Polygon(np.asarray(row[2:]).reshape(-1,2)))
    for _,x,_,z in area['exits']:
        avoid(6,Point(x,z))
    for arm in [area['rail'],*area.get('connections',[])]:
        avoid(11.,LineString(np.asarray(arm["rows"])[:,[0,2]]))
    # 沿桥优先按常规跨距放墩。遇到下层路面、轨道和站口就沿桥移动，再尝试偏心墩。
    for index,deck in enumerate(decks):
        obstacles=shapely.STRtree(guards)
        points=np.asarray(deck["points"]).reshape(-1,5)*.01
        stations=points[:,3]
        xy=points[:,[0,2]]
        length=stations[-1]
        width=deck["width"]

        def site(m,shift):
            k=np.searchsorted(stations,m)-1
            r=(m-stations[k])/(stations[k+1]-stations[k])
            a,b=xy[k:k+2]
            tangent=b-a
            normal=tangent[[1,0]]*[-1,1]/np.linalg.norm(tangent)
            return a+(b-a)*r+shift*normal

        spacing=45 if index==0 else 31
        last=-10.
        for nominal in np.linspace(0,length,round(length/spacing)+1)[1:-1]:
            chosen=None
            for offset in [0,*[a*j for a in range(2,22,2) for j in (1,-1)]]:
                m=round(float(nominal+offset),2)
                if m<13 or m-last<18 or m>length-12:continue
                for shift in [0,1.3,-1.3,2.4,-2.4,3.8,-3.8]:
                    if abs(shift)>width*.5-1.25:continue
                    p=site(m,shift)
                    point=Point(p)
                    if any(guards[k].distance(point)<margins[k] for k in obstacles.query(point,predicate='dwithin',distance=13)):
                        continue
                    floor=elevations(tiles,p+np.array([[0,0],[1,1],[-1,1],[1,-1],[-1,-1]])).min()
                    if np.interp(m,stations,points[:,1])-floor<4:continue
                    chosen=[m,shift,round(float(floor)-.7,2)]
                    break
                if chosen:break
            if chosen:
                last=chosen[0]
                deck["overpass"]["piers"].append(chosen)
                avoid(4.5,Point(site(last,chosen[1])))
        avoid(width*.5+1.7,LineString(xy))
