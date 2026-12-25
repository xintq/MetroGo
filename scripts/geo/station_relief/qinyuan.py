"""大连 201 路绿城·沁园。下层按车道和地形放样，上层十栋住宅共用两片屋顶庭院。"""
import argparse
from pathlib import Path

import numpy as np
import orjson
import shapely
from shapely.ops import split

from bake import pack
from survey import elevations, grid_delta, origin, read, save, smooth, tile_points, tile_uv
import upper_streets


NORTH = 1356081791
SOUTH = 1356081792
WALK = 1356081793
# 以穿过院区的三春街、北侧下层车道以及南北两段上层便道为控制点。
# 项目临街图和鸟瞰图用于判断层级，不能把层数当作逐栋测量值。
LEVELS = {NORTH: 36.96, SOUTH: 34.60, WALK: 36.96}
STOREYS = {NORTH: [(1794, 8), (1795, 8), (1801, 7), (1802, 7), (1803, 7)],
           SOUTH: [(1796, 8), (1797, 8), (1798, 5), (1799, 5), (1800, 5)]}
# 已被道路切开的下层旧楼、被压在其内部的住宅和跨界的旧航片碎片。
OLD = {"dl201": [*range(177,196), 201], 430: [3,258,259], 431: [1,*range(124,143)], 432: list(range(7,15))}
THICKNESS = .48


# 按便道方向列出站区路段。两个相邻站使用不同的分块顺序。
AERIAL_ROADS = {
    430: [list(range(3529,3541)), [*range(1421,1426),*range(3541,3545)]],
    431: [list(range(788,800)), list(range(800,809))],
    432: [[*range(981,988),*range(83,88)], list(range(88,97))],
}
AREA_TILE = "14-13725-6266"


def ramp_landing(tile, start, tangent):
    """把首段桥面落到同一条横坡上。两侧路缘采用同一标高，纵向仍随原有街面起伏。"""
    grid = grid_delta(tile)
    n = len(grid)-1
    center = np.rint(tile_uv(tile["c"],start[None])[0]*n).astype(int)
    i,j = np.meshgrid(np.arange(center[0]-5,center[0]+6),np.arange(center[1]-5,center[1]+6))
    i,j = i.ravel(),j.ravel()
    assert i.min()>0 and j.min()>0 and i.max()<n and j.max()<n
    xy = tile_points(tile["c"],i/n,j/n)
    distance = np.linalg.norm(xy-start,axis=1)
    local = {"road":tile}
    height = elevations(local,start[None])[0]
    axis = tangent/np.linalg.norm(tangent)
    samples = elevations(local,np.array([start-6*axis,start+6*axis]))
    incline = np.clip((samples[1]-samples[0])/12,-.051,.045)
    target = height+((xy-start)@axis)*incline
    movement = (target-elevations(local,xy))*smooth((14.-distance)/7.)
    grid[j,i] += np.rint(movement*100).astype(np.int16)
    pack(tile,grid,tile["slopes"]["divisions"])
    return elevations(local,start[None])[0]+.12


def aerial_ramps(key, area):
    """把原来铺在地面上的 1356081807 和 1356081808 接到院内高处。"""
    tile = area["tiles"][AREA_TILE]
    assert not tile.get("stationDecks")
    decks = []
    for order, rows in enumerate(AERIAL_ROADS[key]):
        way = 1356081807+order
        court = tile["courts"][order]
        lane = np.asarray([tile["r"][i][:8] for i in rows])
        assert (lane[:,0]==3.9).all() and (lane[:,7]==-1).all()
        assert (lane[:-1,[4,6]]==lane[1:,[1,3]]).all()
        xy = np.vstack([lane[:,[1,3]], lane[-1,[4,6]]])
        end = np.asarray(court["entrances"][0])
        assert np.linalg.norm(end-xy[-1])<.08
        xy[-1] = end
        length = np.r_[0,np.cumsum(np.linalg.norm(np.diff(xy,axis=0),axis=1))]
        fraction = length/length[-1]
        height = ramp_landing(tile,xy[0],xy[1]-xy[0])
        level = height + (court["top"]-height) * (fraction-.045*np.sin(fraction*2*np.pi)/(2*np.pi))
        assert np.max(np.diff(level)/np.diff(length))<.145
        flags = np.full(len(length),16+32+64)
        flags[[0,-1]] += 1
        points = np.column_stack((np.rint(xy[:,0]*100), np.rint(level*100), np.rint(xy[:,1]*100),
                                  np.rint(length*100), flags)).astype(int)
        title = "沁园北院上层便道" if order==0 else "沁园南院上层便道"
        span = {"way":way, "at":round(float(length[-1])*.5,2), "from":0,
                "to":round(float(length[-1]),2), "depth":1.1, "piers":[]}
        decks.append(dict(name=title,ref="",rank=1,lanes=-1,one=False,width=3.9,speed=15,dirt=False,
                          bridge=True,overpass=span,points=points.ravel().tolist(),rows=rows,sources=[way]))
    tile["stationDecks"] = decks
    upper_streets.supports(area["tiles"],area,decks,set(sum(AERIAL_ROADS[key],[])),AREA_TILE)
    return [dict(way=d["sources"][0],segments=len(d["rows"]),piers=len(d["overpass"]["piers"])) for d in decks]


def road_masks(key, data, shift, site):
    """车道在车场顶板以下通过。上层便道与庭院齐平，不必为其切断下层车库。"""
    masks = []
    if "roads" in data:
        for road in data["roads"]:
            if road.get("retired") or road["bridge"]:
                continue
            xy = np.array(road["points"]).reshape(-1,5)[:,[0,2]]*.01 + shift
            line = shapely.LineString(xy)
            if line.distance(site)<road["width"]*.5+1:
                masks.append(line.buffer(road["width"]*.5+.68))
    else:
        raised = set(sum(AERIAL_ROADS[key],[]))
        for name, tile in data["tiles"].items():
            for i, (width,x,_,z,u,_,v,*_lanes) in enumerate(tile["r"]):
                if name==AREA_TILE and i in raised:
                    continue
                p = np.array([[x,z],[u,v]]) + shift
                if abs(p[0,0])>150 or abs(p[0,1]+75)>180:
                    continue
                line = shapely.LineString(p)
                if line.distance(site)<width*.5+1:
                    masks.append(line.buffer(width*.5+.68))
    return masks


def support_rings(shape):
    # 穿过人行通道的街角可能留下封闭内圈，按内圈中点分成两段实墙，不能把洞填回去。
    for part in shapely.get_parts(shape):
        if part.area < 50:
            continue
        if part.interiors:
            x = shapely.Polygon(part.interiors[0]).representative_point().x
            cut = shapely.LineString([(x,-250),(x,75)])
            pieces = split(part, cut)
            assert len(pieces.geoms)>1
            yield from support_rings(pieces)
        else:
            ring = np.array(part.simplify(.075).exterior.coords)[:-1]
            assert shapely.Polygon(ring).is_valid
            yield ring


def ramps(scene, shift, rings):
    """将两条上层便道接到屋面。地面一端的原路口、里程和实际平面线形保留。"""
    results = []
    for index, way in [(1318,NORTH),(1319,SOUTH)]:
        road = scene["roads"][index]
        points = np.array(road["points"]).reshape(-1,5)
        end = points[-1,[0,2]]*.01+shift
        assert road["bridge"] and road["width"]==4
        assert shapely.Point(end).distance(rings[way].boundary)<.05
        distance = points[:,3]*.01
        fraction = distance/distance[-1]
        grade = (LEVELS[way] - points[0,1]*.01)/distance[-1]
        assert 0<grade<.115
        # 接口处逐渐放缓，避免上桥和到达平台时出现折角。
        profile = fraction - .18*np.sin(fraction*2*np.pi)/(2*np.pi)
        points[:,1] = np.rint(points[0,1]+profile*(LEVELS[way]*100-points[0,1]))
        road["points"] = points.ravel().tolist()
        peak = np.max(np.abs(np.diff(points[:,1])/np.diff(points[:,3])))
        assert peak<.125
        results.append(dict(road=index,way=way,top=LEVELS[way],peak=round(float(peak),4)))
    return results


def generate(api):
    source = read(Path(__file__).with_name("qinyuan.json"))
    rings = {int(way):shapely.Polygon(np.asarray(values).reshape(-1,2)) for way,values in source["ways"].items()}
    complex_area = shapely.union_all([rings[way] for way in LEVELS])
    masks = []
    views = {}
    for key in OLD:
        file_name = api/("scenes" if key=="dl201" else "places")/f"{key}.gz"
        data = read(file_name)
        shift = origin(data["tiles"],32651)-np.asarray(source["utm"])
        masks.extend(road_masks(key,data,shift,complex_area))
        views[key] = (file_name,data,shift)
    # OSM 1356081823 的东北直角弯采用斜接路缘，墙脚需再让出外弯角和墙柱宽度。
    # 两个分块版本的外角均在这 8 厘米长的线段上，不削弱弯后两条车道之间的纵墙。
    masks.append(shapely.LineString([(38.24,-158.10),(38.31,-158.09)]).buffer(.62))
    street = shapely.union_all(masks)
    report = {}
    for key,(file_name,data,shift) in views.items():
        tile = data["tiles"]["27451-12532" if key=="dl201" else AREA_TILE]
        assert not any(tile.get(k) for k in ("surveyed","railBuildings","waterPlots","courts"))
        removed = OLD[key]
        for i in removed:
            old = shapely.Polygon(np.asarray(tile["b"][i][2:]).reshape(-1,2)+shift)
            assert old.intersection(complex_area).area>old.area*.7, (key,i)
        keep = [i for i in range(len(tile["b"])) if i not in removed]
        tile["b"] = [tile["b"][i] for i in keep]
        tile["footings"] = [v for i in keep for v in tile["footings"][2*i:2*i+2]]
        previous = tile.pop("terraces",{})
        if previous:
            tile["terraces"] = {str(n):previous[str(i)] for n,i in enumerate(keep) if str(i) in previous}
        tile.pop("aprons",None)
        # 振工街的鸟瞰只有一张底图。南院东角在它的东边界外，连同对应车库、住宅一起裁切。
        land = shapely.union_all([shapely.Polygon(np.asarray(t["c"]).reshape(-1,2)[[0,1,3,2]] + shift)
                                  for t in data["tiles"].values()])
        tile["courts"] = []
        tile["surveyed"] = {}
        def local(coords):
            return np.round(coords-shift,3).ravel().tolist()
        for way, height in LEVELS.items():
            shape = rings[way]
            if not land.covers(shape):
                assert key == 430 and way == SOUTH
                shape = shape.intersection(land.buffer(-.24))
                assert shape.area > .99*rings[way].area
            if way==SOUTH:
                # 南侧三条短支路终止于停车位。顶板随车库一起在泊位前收进，
                # 避免低处不足一米的伸出檐口盖到车道尽头。
                shape = shape.difference(street)
                assert shape.geom_type == "Polygon" and not shape.interiors
            access = 11.07 if way==NORTH else 36.68
            contour = np.array(shape.exterior.coords)[:-1]
            court = dict(way=way,top=height,thickness=THICKNESS,outline=local(contour),
                         pads=[],towers=[],gardens=[],entrances=[])
            footing = shape if way==SOUTH else shape.difference(street)
            for ring in support_rings(footing):
                index = len(tile["b"])
                center = ring.mean(axis=0)-shift
                y = round(float(elevations(data["tiles"],center[None])[0]),2)
                assert np.isfinite(y)
                tile["b"].append([y,round(height-THICKNESS-y,2),*local(ring)])
                tile["footings"].extend([0,0])
                tile["surveyed"][str(index)]=[way,"carpark"]
                court["pads"].append(index)
            court["entrances"] = [local(p) for p in contour if abs(p[0]-access)<.01]
            towers = []
            for suffix, floors in STOREYS.get(way,[]):
                building = 1356080000+suffix
                outline = rings[building]
                if not shape.covers(outline):
                    assert key==430 and suffix==1799, (key, suffix, outline.difference(shape).area)
                    outline = outline.intersection(shape.buffer(-.08))
                    assert outline.area>.93*rings[building].area
                towers.append(outline)
                court["towers"].append(dict(way=building,storeys=floors,
                    outline=local(np.array(outline.exterior.coords)[:-1])))
            if towers:
                planted = shape.buffer(-3.2).difference(shapely.union_all(towers).buffer(4.4))
                # 两片院落中间留出人行轴。门口、连廊台阶和各楼采光面不种树。
                for z in np.arange(-163.,24.,8.5):
                    for x in np.arange(-85.,73.,9.2):
                        pos = np.array([x+.63*np.sin(z),z-.103*x+1.24*np.cos(x)])
                        if abs(pos[0]+5)<8 or not planted.contains(shapely.Point(pos)):
                            continue
                        court["gardens"].append(local(pos))
            tile["courts"].append(court)
        info = dict(removed=len(removed),supports=sum(len(c["pads"]) for c in tile["courts"]),
                    homes=sum(len(c["towers"]) for c in tile["courts"]),
                    gardens=sum(len(c["gardens"]) for c in tile["courts"]))
        if key=="dl201":
            info["ramps"]=ramps(data,shift,rings)
        else:
            info["ramps"]=aerial_ramps(key,data)
        report[str(key)]=info
        save(file_name,data)
        print(key,flush=True)
    return report


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api",type=Path,required=True)
    parser.add_argument("--report",type=Path,required=True)
    args=parser.parse_args()
    api=args.api.resolve()
    if api in (Path("public/api").resolve(),Path("dist/api").resolve()):
        parser.error("请使用独立地图副本")
    args.report.write_bytes(orjson.dumps(generate(api),option=orjson.OPT_INDENT_2)+b"\n")
