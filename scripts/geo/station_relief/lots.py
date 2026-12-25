"""对完整地块重新拟合地坪。优先整栋住宅及低矮建筑，不让已分段的基础掩盖整栋的高差。"""
import argparse
from collections import defaultdict
import math
import os
from pathlib import Path
import subprocess
import numpy as np
import orjson
import shapely
from scipy.spatial import cKDTree
from survey import (Axis,Terrain,read,save,origin,station_id,elevations,smooth,
                    grid_delta,interpolate,tile_points,tile_uv)
from bake import keep_shore,sew,pack
from campus import Campus,PROFILES
from bounded import constrain
import roadbed


class StreetEdges:
    """离路缘比一个细网格的对角线还近的顶点不动。步道和独立高架也要保护。"""
    def __init__(self, data, school):
        ways = []
        widths = []
        if "roads" in data:
            for i,road in enumerate(data["roads"]):
                if (school and i==school.route) or road.get("retired"):
                    continue
                points = np.array(road["points"]).reshape(-1,5)
                if len(points)<2:
                    continue
                ways.append(shapely.LineString(points[:,[0,2]]*.01))
                widths.append(max([road["width"]*.5]+[s["half"] for s in road.get("transitions",{}).values()]))
        else:
            for key,tile in data["tiles"].items():
                for i,row in enumerate(tile["r"]):
                    if school and (key,i) in school.lanes:
                        continue
                    if school and row[7]==0:
                        # 临崖步道是架空步道。它不能把山顶道路压到江边的车道上。
                        p = np.array([row[1],row[3]])-school.origin
                        if -125<p[0]<235 and -190<p[1]<105:
                            continue
                    ways.append(shapely.LineString([[row[1],row[3]],[row[4],row[6]]]))
                    widths.append(row[0]*.5)
        self.tree = shapely.STRtree(ways)
        self.width = np.asarray(widths)

    def setback(self,xy,step):
        edge = np.full(len(xy),np.inf)
        if len(self.width):
            pts = shapely.points(xy)
            j,k = self.tree.query(pts,predicate="dwithin",distance=self.width.max()+18)
            gap = shapely.distance(pts[j],self.tree.geometries[k])-self.width[k]
            np.minimum.at(edge,j,gap)
        return smooth((edge-1.42*step-.18)/6.7)


def parcels(tiles,offset,axes,aerial,outer=False):
    plots = []
    levels = []
    for tile in tiles.values():
        skip = set(tile.get("railBuildings",()))
        for i,row in enumerate(tile["b"]):
            if i in skip or str(i) in tile.get("surveyed",{}):
                continue
            low,high = tile["footings"][2*i:2*i+2]
            delta = (high-low)*.01
            if delta<4.2 or (delta<5.6 and row[1]>9):
                continue
            ring = np.asarray(row[2:]).reshape(-1,2)
            center = ring.mean(axis=0)
            if aerial and np.linalg.norm(center)>501:
                continue
            extent = np.ptp(ring,axis=0).max()
            # 长厂房和商业综合体可能随两端街面自然错层。总坡度平缓时保留原地势。
            if extent>(520 if outer else 215) or (not outer and extent>115 and delta<extent*.047):
                continue
            poly = shapely.Polygon(ring)
            if poly.area<20 or not poly.is_valid:
                continue
            plots.append(poly)
            levels.append([*center,delta,row[1]])
    if not plots:
        return [],np.empty((0,4))
    info = np.array(levels)
    active = np.zeros(len(info),bool)
    for axis in axes:
        distance,index = axis.tree.query(info[:,:2]+offset)
        if outer:
            # 横向 200 米外的第二排住宅仍可能处在站台和车窗视野内。弯道按站心圆选取，
            # 也包括投影点落在相邻隧道里的房屋，不对轨道本身做任何调整。
            stations = axis.meters[axis.stops]
            centers = axis.normal_points(stations,np.zeros(len(stations)))
            station_gap = cKDTree(centers).query(info[:,:2]+offset)[0]
            inner = (distance<=200)&(axis.gap[index]<=450)&axis.visible[index]
            active |= (station_gap<=490)&~inner
            continue
        near = (distance<216)&(axis.gap[index]<488)
        if aerial:
            # 站区里还包括洞口上方和侧面的建筑。
            near |= np.linalg.norm(info[:,:2],axis=1)<265
        else:
            near &= axis.visible[index]
        active |= near
    return np.array(plots)[active],info[active]


class Pads:
    def __init__(self, shapes, info, tiles, offset, axes, terrain):
        self.tree = shapely.STRtree(shapes)
        self.center = info[:,:2]
        self.known = []
        if not len(shapes):
            return
        edges = shapely.get_exterior_ring(shapes)
        rings = shapely.line_interpolate_point(edges[:,None],np.arange(20)/20,normalized=True)
        border = shapely.get_coordinates(rings).reshape(-1,20,2)
        xy = np.concatenate((border,.5*(border+self.center[:,None]),self.center[:,None]),axis=1)
        points = xy.reshape(-1,2)
        bare,_ = terrain.reference(points+offset,axes[0].epsg)
        ground = elevations(tiles,points)
        ref = bare.reshape(xy.shape[:2])
        local = ground.reshape(xy.shape[:2])
        current = np.median(local,axis=1)
        reference = np.median(ref,axis=1)
        # 将近似水平的室外地坪和周围自然坡面分开。保留院子和长楼的缓坡。
        centered = xy-self.center[:,None]
        trend = np.linalg.pinv(centered)@(ref-reference[:,None])[:,:,None]
        gradient = trend[:,:,0]
        self.grade = gradient/np.maximum(1.,np.linalg.norm(gradient,axis=1)[:,None]/.038)
        self.level = reference+np.clip((current-reference)*.25,-2.1,2.1)
        self.reach = np.clip(info[:,2]*.74+1.6,4.,24.)
        self.strength = .97*smooth((info[:,2]-3.2)/2.75)
        self.strength *= smooth((reference-1.)/4)
        self.strength *= 1.-.35*smooth((np.ptp(ref,axis=1)-12)/17)
        self.small = (info[:,3]<10)&(shapely.area(shapes)<1800)&(info[:,2]>6.8)
        if axes[0].epsg==32648:
            # 曾家岩的 OSM 704025021 至 704025023 都是单层楼。各自按外环和
            # 约 30 米的裸地高度确定一片台地，在两栋楼之间过渡到下一侧坡面。
            for x,z,h in [(649981.57,-3272016.78,213.6),(650042.5,-3272012.7,218.8),
                          (649911.37,-3272031.18,207.5)]:
                near = np.linalg.norm(self.center+offset-[x,z],axis=1)<1.
                for k in np.flatnonzero(near & (info[:,3]<4)):
                    self.known.append((shapes[k],self.center[k],h))


    def reshape(self, xy, original, ref, step):
        points = shapely.points(xy)
        halo = 14.
        i,k = self.tree.query(points,predicate="dwithin",distance=halo)
        if not len(i):
            return original.copy()
        gap = shapely.distance(points[i],self.tree.geometries[k])
        weight = self.strength[k]*smooth((halo-gap)/(halo-step*.86))
        # 邻楼裙房的退距重合时，较近的那座楼占优，楼间小院平滑过渡。
        influence = weight/(1.+(.34*gap)**4)
        desired = self.level[k]+np.sum((xy[i]-self.center[k])*self.grade[k],axis=1)
        value = np.bincount(i,(desired-original[i])*influence,minlength=len(xy))
        total = np.bincount(i,influence,minlength=len(xy))
        change = value/np.maximum(total,1.e-10)
        strength = np.zeros(len(xy))
        reach = np.zeros(len(xy))
        small = np.zeros(len(xy))
        np.maximum.at(small,i,self.small[k]*weight)
        np.maximum.at(strength,i,weight)
        np.maximum.at(reach,i,self.reach[k])
        diff = ref-original
        lower = np.maximum(-reach,np.minimum(diff-3.1,-2.2)-3.4*small)
        upper = np.minimum(reach,np.maximum(diff+3.1,2.2)+3.4*small)
        # 楼外只保留顺向的自然接坡，不把院内平台继续延伸到已有低地。
        edge = np.full(len(xy),halo)
        np.minimum.at(edge,i,gap)
        correction = np.clip(change,lower,upper)*strength
        shoulder = smooth((edge-step*.84)/5.8)
        toward = np.clip(correction,np.minimum(0.,diff),np.maximum(0.,diff))
        return original+correction+(toward-correction)*shoulder


def fit(data,key,axes,terrain,outer=False):
    aerial = isinstance(key,int)
    tiles = data["tiles"]
    zone = axes[0].epsg
    offset = origin(tiles,zone)
    school = Campus(data,key,offset) if not outer and (key in PROFILES or key in (492,493)) else None
    shapes,info = parcels(tiles,offset,axes,aerial,outer)
    if not len(shapes) and not school:
        return
    pads = Pads(shapes,info,tiles,offset,axes,terrain)
    if key==642:
        # 土湾站东侧和西侧的低层房。楼号按地图轮廓核对，地坪按附近裸地和洞口坡向估计。
        tile = tiles["14-13037-6783"]
        assert tile["b"][3][1]==3.7 and tile["b"][5][1]==3.3
        for i,level in [(3,274.7),(5,274.2),(7,263.1),(9,261.4),(10,269.7)]:
            ring = np.asarray(tile["b"][i][2:]).reshape(-1,2)
            pads.known.append((shapely.Polygon(ring),ring.mean(axis=0),level))
    locked = [shapely.Polygon(np.asarray(tile["b"][int(i)][2:]).reshape(-1,2))
              for tile in tiles.values() for i,props in tile.get("surveyed",{}).items() if outer or props[1]!="school"]
    edges = StreetEdges(data,school)
    boxes = list(shapely.bounds(np.asarray(shapes))) if len(shapes) else []
    if school:
        boxes.append(np.tile(school.origin,2)+[-110,-165,295,123])
    footprints = np.asarray(boxes).reshape(-1,2,2)
    if aerial:
        arms = [data["rail"],*data.get("connections",[])]
        positions = np.vstack([np.asarray(arm["rows"])[:,[0,2]] for arm in arms])
        rails = cKDTree(positions)
        entrances = np.array([entry[1::2] for entry in data["exits"]])
    changed = {}
    count = 0
    peak = 0.
    for name,tile in tiles.items():
        n = math.isqrt(len(tile["e"]))-1
        factor = tile.get("slopes",{}).get("divisions",8 if aerial else 256//n)
        width = n*factor
        candidate = tile_uv(tile["c"],footprints.reshape(-1,2)).reshape(footprints.shape)*width
        lower = np.floor(candidate.min(axis=1)-6).astype(int).clip(0,width+1)
        upper = np.ceil(candidate.max(axis=1)+6).astype(int).clip(0,width+1)
        mask = np.zeros((width+1,width+1),bool)
        for (x,z),(u,v) in zip(lower,upper):
            mask[z:v,x:u] = True
        if not mask.any():
            continue
        j,i = np.nonzero(mask)
        uv = np.column_stack((i,j))/width
        xy = tile_points(tile["c"],*uv.T)
        keep = np.zeros(len(xy),bool)
        if len(shapes):
            near = pads.tree.query(shapely.points(xy),predicate="dwithin",distance=14.)[0]
            keep[near] = True
        if school:
            x,z = (xy-school.origin).T
            keep |= (x> -110)&(x<295)&(z> -165)&(z<123)
        if not keep.any():
            continue
        j,i,uv,xy = j[keep],i[keep],uv[keep],xy[keep]
        corners = np.asarray(tile["c"]).reshape(4,2)
        step = np.linalg.norm(corners[1]-corners[0])/width
        safety = edges.setback(xy,step)
        for protected in locked:
            gap = shapely.distance(protected,shapely.points(xy))
            safety *= smooth((gap-1.45*step)/6.)
        for axis in axes:
            meter,side,_,distance,nearest = axis.locate(xy+offset)
            if not aerial:
                safety *= smooth((distance-16.)/8.)
                if outer:
                    # 近处已按站口、车道和实拍校准，原取样断面全部保留。
                    safety *= np.where(axis.visible[nearest],smooth((distance-207.)/10.),1.)
                if axis.parallel is not None:
                    safety *= smooth((axis.parallel.query(xy+offset)[0]-12.)/9.)
                if axis.key in ("dl201","dl202"):
                    # 折返时，车尾及两侧路缘延伸到首末测点外。最近点距离会在端头
                    # 变成圆形，改沿真实端头切线保护整幅车道，包含站台和路缘的过渡格。
                    beyond = np.maximum(-meter,meter-axis.end)
                    terminal = smooth((beyond+82.)/27.)*smooth((116.-beyond)/30.)
                    safety *= 1.-terminal*(1.-smooth((abs(side)-28.)/10.))
            if axis.key=="dl202":
                safety[(meter>6790)&(meter<7850)&(abs(side)<145)] = 0.
        if aerial:
            safety *= smooth((rails.query(xy)[0]-15.)/8.)
            if len(entrances):
                safety *= smooth((cKDTree(entrances).query(xy)[0]-9.)/8.)
        reference,_ = terrain.reference(xy+offset,zone)
        grid = grid_delta(tile) if "slopes" in tile else np.zeros_like(mask,dtype=np.int16)
        raw = interpolate(np.asarray(tile["e"]).reshape(n+1,n+1),uv)*.2
        old = raw+grid[j,i]*.01
        proposal = pads.reshape(xy,old,reference,step)
        now = old+(proposal-old)*smooth(safety/.71)
        for shape,center,level in pads.known:
            gap = shapely.distance(shape,shapely.points(xy))
            inner = smooth((17-gap)/(17-1.23*step))
            grade = level+(xy-center)@[.011,.023]
            # 这些窄地块紧邻陡崖。链接到已留出的道路保护带，实际路缘不参与移动。
            retreat = smooth(safety/.027)
            now += (grade-now)*inner*retreat
        if school:
            school.surface(xy,now,reference,safety)
        delta = np.rint((now-old)*100).astype(np.int16)
        if not np.any(delta):
            continue
        if outer:
            # 保留已按半格校准的岸边地坪。只保护本轮变化量，不能再清空已烘焙的数据。
            movement = np.zeros_like(grid)
            movement[j,i] = delta
            keep_shore(tile,movement,lots=True)
            grid += movement
        else:
            grid[j,i] += delta
            keep_shore(tile,grid,lots=True)
        changed[name] = grid
        peak = max(peak,float(np.max(abs(delta)))*.01)
        count += int(np.sum(np.abs(delta)>=25))
    if not changed:
        return
    patches = {name:(changed[name] if name in changed else grid_delta(tile))
               for name,tile in tiles.items() if name in changed or "slopes" in tile}
    sew(patches)
    guarded = constrain(tiles,patches)
    for name,grid in patches.items():
        tile = tiles[name]
        n = math.isqrt(len(tile["e"]))-1
        pack(tile,grid,(len(grid)-1)//n)
    return dict(map=key,plots=len(shapes),proposedNodes=count,largestProposal=round(peak,2),guarded=guarded)


def run(api,terrain,only=(),outer=False):
    tracks = read(api/"tracks.json")
    places = read(api/"places.json")["places"]
    script = Path(__file__).with_name("parallel.ts")
    parallel = orjson.loads(subprocess.check_output(
        ["bun",str(script)],env={**os.environ,"METRO_DIR":str(api)}))
    areas = defaultdict(list)
    report = []
    def update(data,key,axes,file_name):
        result = fit(data,key,axes,terrain,outer)
        if isinstance(key,int) and axes[0].epsg==32648:
            # 先完成楼基，再检查保护范围以外的沿坡街道。只在离线阶段求道路横坡。
            streets = roadbed.adjust(data,key)
            if streets is not None:
                if result is None:
                    result = dict(map=key,plots=0,proposedNodes=0,largestProposal=0,guarded=0)
                result["streets"] = streets
        if result is not None:
            save(file_name,data)
            report.append(result)
            print(key,flush=True)
    for line in read(api/"network.json"):
        key = line["id"]
        stops = [i for i,s in enumerate(line["stations"]) if s["type"]!="tunnel"]
        if not stops:
            continue
        file_name = api/"scenes"/f"{key}.gz"
        scene = read(file_name)
        axis = Axis(key,tracks[key],scene["tiles"],stops)
        if key in parallel:
            axis.parallel = cKDTree(np.array(parallel[key])+axis.offset)
        for i in stops:
            point = station_id(places,line,line["stations"][i])
            areas[point].append(axis)
        if not only or key in only:
            update(scene,key,[axis],file_name)
    if outer:
        return report
    for point,axes in areas.items():
        if only and str(point) not in only:
            continue
        file_name = api/"places"/f"{point}.gz"
        update(read(file_name),point,axes,file_name)
    return report


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api",type=Path,required=True)
    parser.add_argument("--reference",type=Path,required=True)
    parser.add_argument("--report",type=Path,required=True)
    parser.add_argument("--only",nargs="*")
    parser.add_argument("--outer",action="store_true",help="补充核对行车图里站旁第二排远景建筑")
    args=parser.parse_args()
    api=args.api.resolve()
    if api in (Path("public/api").resolve(),Path("dist/api").resolve()):
        parser.error("必须传入未发布的独立工作副本")
    results=run(api,Terrain(args.reference),args.only,args.outer)
    args.report.write_bytes(orjson.dumps(results,option=orjson.OPT_INDENT_2)+b"\n")
