"""独立复核交付给 Three.js 的单精度路面、路肩、地形、桥墩与路灯。单位为米。"""
from argparse import ArgumentParser
from pathlib import Path
from frame_levels import verify_frames
from time import perf_counter

import numpy as np
import orjson
import shapely as sh

from sources import read
from traffic_signs import verify_signs
from road_abutments import verify_foundations
from continuity import continuous
from divider_checks import trim_coverage
from cuttings import queries
from rendered import Rendered, intersect, models, rails
from solids import railworks
from lane_space import obstructions
from lane_contact import contact
from streets import norm
from surfaces import compare, face_pairs, heights_at, oriented
from wall_checks import check_walls
from node_checks import check_nodes
from bore_checks import exterior_clearance, verify_bents
from end_grades import continuations
from water_checks import waterfront


def centerlines(roads, plan, paving):
    """从实际下发的增量恢复纵断面。与路口三角形的生成器相互独立。"""
    rows = [np.asarray(r["points"]).reshape(-1,5) for r in roads]
    for index,last in plan.get("truncated",()):
        record = rows[index]
        if len(record)!=2*(last+1) or not np.array_equal(record[:,:3],record[::-1,:3]):
            raise ValueError("合并折返段的原始坐标并不重合")
        rows[index] = record[:last+1]
    begin = np.cumsum([0]+[len(row) for row in rows])
    owner = np.repeat(np.arange(len(rows)),np.diff(begin))
    local = np.arange(len(owner))-begin[owner]
    xyz = np.vstack(rows)[:,:3]*.01
    for i,road in enumerate(roads):
        for key,profile in road.get("transitions",{}).items():
            xyz[begin[i]+int(key),1] = profile["y"]
    enabled = np.array([not r.get("retired") for r in roads])
    enabled[plan["omit"]] = False
    use = np.flatnonzero(enabled[owner[:-1]] & (owner[:-1]==owner[1:]))
    run = norm(xyz[use+1][:,[0,2]]-xyz[use][:,[0,2]])
    if np.any(run<.001):
        raise ValueError("道路存在零长度的中心线段")
    before = (xyz[use+1,1]-xyz[use,1])/run
    xyz[:,1] += np.asarray(plan["delta"])*.001
    nodes = check_nodes(plan.get("junctionNodes",[]),begin,xyz,paving)
    after = (xyz[use+1,1]-xyz[use,1])/run
    grade = abs(after)
    # 只比较同一条路中相邻的完整断面。坡度带方向，上坡 6% 转下坡 5% 相差 11 个百分点。
    connected = (np.diff(use)==1) & (run[:-1]>=1.) & (run[1:]>=1.)
    prior_turns = np.abs(np.diff(before)[connected])
    turns = np.abs(np.diff(after)[connected])
    profile = np.stack((xyz[use],xyz[use+1]),axis=1)
    result = continuous(profile,owner[use],local[use],paving,paving.tree)
    result.update(roads=int(enabled.sum()),length=round(float(run.sum()),2),
                  maximumGrade=round(float(grade.max()),6),over20=int((grade>.2).sum()),
                  previousOver20=int((abs(before)>.2).sum()),kilometersWithGrade=round(float(run[grade>=.002].sum())/1000.,3),
                  gradePairs=len(turns),priorAbrupt=int((prior_turns>.10).sum()),abrupt=int((turns>.10).sum()),
                  priorPeak=round(float(prior_turns.max(initial=0.)),6),peak=round(float(turns.max(initial=0.)),6))
    result["junctionNodes"] = nodes
    result["trim"] = trim_coverage(paving, plan, xyz, begin, enabled)
    oneway = np.asarray([bool(road.get("one")) for road in roads])
    a,b,sign = continuations(xyz[:,[0,2]],xyz[:,1],use,owner,oneway)
    old_difference = abs(before[a] + sign*before[b])
    difference = abs(after[a] + sign*after[b])
    result["continuations"] = dict(
        count=len(difference),priorAbrupt=int((old_difference>.10).sum()),abrupt=int((difference>.10).sum()),
        priorPeak=round(float(old_difference.max(initial=0.)),6),peak=round(float(difference.max(initial=0.)),6),
        samples=[[int(owner[use[a[k]]]),int(owner[use[b[k]]]),round(float(difference[k]),6)]
                 for k in np.flatnonzero(difference>.10)[:16]])
    return result


def crossings(paving, corridor):
    """只以有面积的交集计数。分层检验要同时看交叠多边形上的最大和最小高差。"""
    _,_,area,low,high = face_pairs(paving)
    clearance = np.maximum(low,-high)
    stack = clearance>=.01
    summary = dict(faces=len(paving.faces),degenerate=int((paving.area<1.e-8).sum()),
                   overlaps=int((~stack).sum()),overlapArea=round(float(area[~stack].sum()),6),
                   tooClose=int((stack & (clearance<5.30)).sum()),
                   minSeparation=round(float(clearance.min(initial=1000.)),4))
    track,meta = rails(corridor)
    i,j,area,low,high = intersect(track,paving)
    kind = meta[i,0].astype(int)
    # 普通地铁、单轨、街行电车、专有车道、接街坡口与步道。后四类在平交处由专用铺装覆盖。
    bottom = np.array([-6.85,-6.85,-.052,-.052,.01,.01])[kind]
    bad = (low<8.15) & (high>bottom)
    samples = [[*meta[i[k]],int(j[k]),round(float(low[k]),4),round(float(high[k]),4)]
               for k in np.flatnonzero(bad)[:12]]
    below = high[(kind<2)&(high<0.)]
    above = low[(kind<2)&(low>0.)]
    summary.update(minBelow=round(float(-below.max()),4) if len(below) else None,
                   minAbove=round(float(above.min()),4) if len(above) else None,
                   corridorFaces=len(track),compared=len(i),rail=int((bad&(kind<3)).sum()),
                   tramStreet=int((bad&(kind>=3)).sum()),samples=samples)
    return summary


def terrain(filename, tiles, plan, paving):
    # 复核所有地块而不仅仅是切坡区。先剔除整个面都在路面下 15 厘米以外的地形。
    count = revised = inverted = contacts = hidden = 0
    tightest = 100.
    samples = []
    with filename.open("rb") as stream:
        for name in tiles:
            n,m = map(int,np.fromfile(stream,"<u4",2))
            xyz = np.fromfile(stream,"<f4",3*n).reshape(n,3).astype(float)
            tri = np.fromfile(stream,"<u4",3*m).reshape(m,3)
            count += m
            cut = plan["cuts"].get(name)
            if cut and cut["faces"]:
                size = len(cut["faces"])//3
                a,b,c = xyz[tri[-size:]].transpose(1,0,2)
                revised += size
                inverted += int((np.cross(b-a,c-a)[:,1]<=0.).sum())
            result = queries(paving,paving.tree,xyz,tri,.15)
            if result is None:
                continue
            _,i,j,area,gap,_ = result
            # 5 平方毫米以下的交叠只可能发生在远端取整的路缘尖角。
            keep = area>.000005
            contacts += int(keep.sum())
            tightest = min(tightest,float(gap[keep].min(initial=100.)))
            bad = keep & (gap<.035)
            hidden += int(bad.sum())
            for k in np.flatnonzero(bad)[:max(0,12-len(samples))]:
                samples.append([name,int(i[k]),int(j[k]),round(float(area[k]),6),round(float(gap[k]),5)])
        if stream.read(1):
            raise ValueError("实际地形与原地图的瓦片数量不一致")
    return dict(triangles=count,newFaces=revised,inverted=inverted,contacts=contacts,
                buried=hidden,minimum=round(tightest,6),samples=samples)


def edges(filename, paving):
    """检查路缘、桥底和挡墙压顶是否侵入其他路面上方 4.2 米的车行区。"""
    count = encounters = collisions = 0
    wall_pairs = wall_conflicts = 0
    wall_samples = []
    total = 0.
    samples = []
    for _,tile,batch in models(filename,(1,)):
        count += len(batch)
        faces = batch.astype(float)
        tests, walls, roads, limits = check_walls(faces,paving)
        wall_pairs += tests
        wall_conflicts += len(walls)
        for n in range(min(len(walls),12-len(wall_samples))):
            wall_samples.append([tile,int(walls[n]),int(roads[n]),*limits[n].round(5).tolist()])
        active = np.flatnonzero(oriented(faces)>.0002)
        faces = faces[active]
        lo,hi = faces.min(axis=1),faces.max(axis=1)
        i,j = paving.tree.query(sh.box(lo[:,0],lo[:,2],hi[:,0],hi[:,2]))
        use = (hi[i,1]>paving.lo[j,1]+.04) & (lo[i,1]<paving.hi[j,1]+4.2)
        i,j = i[use],j[use]
        encounters += len(i)
        area,low,high = compare(faces,paving.faces,i,j)
        # 保留小于 20 平方厘米的分段压边误差，正常共边相接面积应为 0。
        hit = (area>.002) & (high>.04) & (low<4.2)
        collisions += int(hit.sum())
        total += area[hit].sum()
        for k in np.flatnonzero(hit)[:max(0,12-len(samples))]:
            samples.append([tile,int(active[i[k]]),int(j[k]),round(float(area[k]),6),
                            round(float(low[k]),3),round(float(high[k]),3)])
    return dict(faces=count,pairs=encounters,intrusions=collisions,area=round(float(total),6),samples=samples,
                wallPairs=wall_pairs,wallConflicts=wall_conflicts,wallSamples=wall_samples)


def columns(filename, paving):
    """Three.js 的圆柱为十二边形。对每一根的完整截面和实际柱高核对铺装。"""
    count = piers = poles = 0
    samples = []
    for _,tile,batch in models(filename,(3,)):
        matrices = batch.astype(float).reshape(-1,4,4)
        count += len(batch)
        centers = matrices[:,3,:3]
        width = np.linalg.norm(matrices[:,0,:3],axis=1)
        half = np.sum(abs(matrices[:,:3,1]),axis=1)*.5
        low,top = centers[:,1]-half,centers[:,1]+half
        region = sh.buffer(sh.points(centers[:,[0,2]]),width*.5,quad_segs=3)
        idx,f = paving.tree.query(region)
        use = (low[idx]<paving.hi[f,1]+4.2) & (top[idx]>paving.lo[f,1]+.065)
        idx,f = idx[use],f[use]
        cover = sh.intersection(region[idx],sh.polygons(paving.faces[f][:,:,[0,2]]))
        mask = sh.area(cover)>.00008
        xy,owner = sh.get_coordinates(cover[mask],return_index=True)
        position = idx[mask][owner]
        road = heights_at(paving.faces[f[mask][owner]],xy)
        inside = (road+.065<top[position]) & (road+4.2>low[position])
        hits = np.unique(position[inside])
        piers += int((width[hits]>=1.3).sum())
        poles += int((width[hits]<1.3).sum())
        for k in hits[:max(0,12-len(samples))]:
            samples.append([tile,*centers[k].round(3).tolist(),round(float(width[k]),3)])
    return dict(count=count,piers=piers,fixtures=poles,samples=samples)


def inspect(api, source, plans, drawn, name):
    scene = read(api/"scenes"/(name+".gz"))
    plan = read(plans/(name+".gz"))
    file = drawn/(name+".rendered")
    paving = Rendered(file)
    profile = centerlines(scene["roads"],plan,paving)
    separation = crossings(paving,source/(name+".corridor"))
    land = terrain(drawn/(name+".ground"),scene["tiles"],plan,paving)
    water = waterfront(api, name, paving, plan, drawn)
    rims = edges(file,paving)
    rims["foundations"] = verify_foundations(plan,scene,drawn,name,source)
    posts = columns(file,paving)
    posts["crossbeams"] = verify_frames(file,paving,plan.get("frames",[]))
    posts["bents"] = verify_bents(file,paving,plan.get("bents",[]))
    posts["railVolume"] = exterior_clearance(file,source/(name+".corridor"))
    signs = verify_signs(scene,plan,drawn,name,paving)
    structures = railworks(drawn/(name+".substructure"),paving)
    wheel_contact,heights = contact(paving,drawn/(name+".lanes"))
    del paving
    lanes = obstructions(file,drawn/(name+".lanes"),heights)
    if wheel_contact["points"] != lanes["samples"] * 3:
        raise ValueError(f"{name} 车道断面和轮迹样本数不一致")
    traces = wheel_contact["traces"]
    if traces["segments"] != 3 * (lanes["samples"] - lanes["lanes"]):
        raise ValueError(f"{name} 车道之间有意外连线或漏测")
    failures = (profile["missing"]+profile["steps"]+profile["over20"]+profile["sharp"]+
                profile["junctionNodes"]["failed"]+profile["trim"]["failed"]+
                separation["degenerate"]+separation["overlaps"]+separation["tooClose"]+
                separation["rail"]+separation["tramStreet"]+land["inverted"]+land["buried"]+
                rims["intrusions"]+rims["wallConflicts"]+rims["foundations"]["failures"]+
                posts["piers"]+posts["fixtures"]+posts["crossbeams"]["failures"]+
                posts["bents"]["missing"]+posts["bents"]["conflicts"]+
                posts["railVolume"]["conflicts"]+
                structures["obstacles"]+structures["soil"]+lanes["blocked"]+signs["conflicts"]+
                water["failures"]+wheel_contact["missing"]+traces["missing"]+traces["steps"]+traces["sharp"])
    return dict(line=name,failures=failures,profile=profile,separation=separation,
                terrain=land,edges=rims,columns=posts,signs=signs,railworks=structures,traffic=lanes,
                wheelContact=wheel_contact,water=water)


if __name__=="__main__":
    parser = ArgumentParser()
    for arg in ("api","source","plans","drawn","reports"):
        parser.add_argument(arg,type=Path)
    parser.add_argument("lines",nargs="*")
    args = parser.parse_args()
    args.reports.mkdir(exist_ok=True,parents=True)
    total = 0
    for line in args.lines or sorted(f.stem for f in (args.api/"scenes").glob("*.gz")):
        start = perf_counter()
        report = inspect(args.api,args.source,args.plans,args.drawn,line)
        content = orjson.dumps(report,option=orjson.OPT_INDENT_2|orjson.OPT_SERIALIZE_NUMPY)
        (args.reports/(line+".json")).write_bytes(content+b"\n")
        total += report["failures"]
        print(line,round(perf_counter()-start,1),"秒",report["profile"]["segments"],"段",
              "异常",report["failures"],"共点",report["profile"]["junctionNodes"]["failed"],
              "路床",report["terrain"]["buried"],
              "侧面",report["edges"]["intrusions"],"墙体",report["edges"]["wallConflicts"],
              "立柱",report["columns"]["piers"]+
              report["columns"]["fixtures"],"车道",report["traffic"]["blocked"],flush=True)
    if total:
        raise SystemExit(f"发现 {total} 处道路模型问题，详见 {args.reports}")
