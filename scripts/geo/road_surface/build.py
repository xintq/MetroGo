"""独立生成驾驶路面和路床。输入场景、道路原始中心线、地形及地图包只读。"""
from argparse import ArgumentParser
from pathlib import Path
from time import perf_counter

import numpy as np
import orjson

from sources import save
from survey import Terrain
from streets import StreetMap
from topology import Terminals, Intersections
from profile_fit import adjust
from junction_mesh import JunctionMesh
from surfaces import Paving, profile_stats
from cuttings import roadbed
from publication import plan
from balance import balance
from avenues import fit_aprons
from obstacles import obstacles
from continuity import route_segments
from finish_grade import finish
from vertical_curves import relax
from join_checks import align_lanes, joins, route_cover
from node_checks import pack_nodes
from end_grades import approaches
from fringe_relief import balance_hills


def run(api, source, dem, output, line):
    begin = perf_counter()
    net = StreetMap(api,source,line)
    hills = balance_hills(net)
    ends = Terminals(net)
    junctions = Intersections(net,ends)
    before = junctions.stats()
    limitations, flat = adjust(net,ends,junctions,dem)
    mesh = JunctionMesh(net,ends,junctions)
    settled = balance(net,ends,mesh)
    tram = fit_aprons(net,mesh,source)
    detail = finish(net,ends,mesh)
    detail["verticalCurves"] = relax(net, ends, mesh)
    paving = Paving(net,mesh)
    index = align_lanes(net,ends,mesh,paving)
    # 合流口用实铺三角面校准过旧的中线后，才可精确量取路口两侧的纵坡差。
    # 将仍需调整的短坡与相邻断面共同求解，不在输出文件中单独抬高某个点。
    slope = (net.y[net.start+1]-net.y[net.start])/np.maximum(net.len,.05)
    neighbors = np.diff(net.start)==1
    a,b,sign = approaches(net,mesh)
    approach_turns = abs(slope[a]+sign*slope[b])
    if np.any(abs(slope)>.168) or np.any(abs(np.diff(slope)[neighbors])>.091) or np.any(approach_turns>.091):
        del index, paving
        detail["junctionCurves"] = relax(net,ends,mesh,refine=True)
        paving = Paving(net,mesh)
        index = align_lanes(net,ends,mesh,paving)
    linked = joins(net,ends,paving,index)
    coverage = route_cover(net,mesh,paving,index)
    continuous = route_segments(net,mesh,paving,index)
    grades = junctions.gap()
    stacked = [[int(net.sid[junctions.first[k]]),int(net.sid[junctions.second[k]]),way1,way2,
                first,second,round(float(grades[k]),3),round(float(net.rail_tree.query(junctions.xz[k])[0]),2)]
               for k,_,sign,way1,way2,first,second in junctions.source_crossings
               if sign and grades[k]*sign<4.96]
    del index
    results, details = profile_stats(net,mesh,paving)
    layer, cutting = roadbed(net,paving,source)
    model, sheltered, furniture = plan(net,ends,mesh,junctions,paving,layer)
    recovered = pack_nodes(net,junctions)
    if recovered:
        model["junctionNodes"] = recovered
    model["sites"], sites = obstacles(api,source,line,net.tiles,paving)
    target = output / "paving" / (line+".gz")
    save(target,model)
    height = net.y[net.start+1]-net.y[net.start]
    old = net.input[net.start+1]-net.input[net.start]
    grade = np.abs(height)/np.maximum(.001, net.len)
    prior = np.abs(old)/np.maximum(.001, net.len)
    delta = net.y-net.input
    reference_offsets = []
    for join in ends.joins:
        error = net.y[join.node]-net.projected_height(join.target,join.along)
        contact = net.a[join.target]*(1.-join.along)+net.b[join.target]*join.along
        length = np.linalg.norm(net.xy[join.node]-contact)
        # 合并后保留的旧中心线主要用于里程。记录它与支路投影的参考偏差，
        # 车轮和台阶检查都以实际三角面为准。
        if abs(error) > .04+.19*length:
            reference_offsets.append(abs(error))
    a,b,area,low,high = details
    close = np.flatnonzero(np.maximum(low,-high)<4.65)
    pairs = []
    for k in close:
        first = net.start[paving.owner[a[k]]]
        second = net.start[paving.owner[b[k]]]
        pairs.append([round(net.exposed[first],1),int(net.owner[first]),int(net.local[first]),
                      int(net.owner[second]),int(net.local[second]),round(area[k],5),round(low[k],3),round(high[k],3)])
    shared = sum(row[2]>=0 for row in model["vaults"])
    report = dict(geometry=results, roads=int(net.enabled.sum()), segments=len(net.start), sourceEndpoints=len(net.ends),
                  connected=len(ends.joins), originalMouths=len(ends.portal),
                  portals=len(model["portals"])+len(model["vaults"])+shared,shared=shared,
                  recessed=len(model["vaults"])-shared,
                  sheltered=sheltered, outer=len(ends.outer), turns=len(ends.turn), loops=len(ends.loop),
                  joinedGaps=sum(1 for s in ends.joins if s.gap>.005), folds=int(net.folded.sum()),
                  hillProfiles=hills,
                  unmatched=[int(net.owner[s]) for s in ends.unresolved], removed=sorted(ends.hidden),
                  duplicateReturns=list(net.truncated.items()), closedSpurs=model.get("closedSpurs", []),
                  clipped=int(mesh.changed.sum()), modified=int((np.abs(delta)>.001).sum()), reference=len(flat),
                  before20=int((prior>.2).sum()),after20=int((grade>.2).sum()), grade=round(float(grade.max()),4),
                  before=before, after=junctions.stats(), limitations=limitations, settled=settled, cutting=cutting,
                  supports=furniture, finish=detail, links=linked, coverage=coverage,tram=tram,sites=sites,
                  continuous=continuous,stacks=len(junctions.source_crossings),shortStacks=stacked,
                  referenceOffsets=len(reference_offsets), maxReferenceDifference=round(max(reference_offsets,default=0.),4),
                  junctionNodes=recovered,low=pairs, bytes=target.stat().st_size)
    (output / "reports" / (line+".json")).write_bytes(orjson.dumps(report,option=orjson.OPT_INDENT_2|orjson.OPT_SERIALIZE_NUMPY))
    # 分组重建时也必须核对老中线的首、末点与段中点。不能等到整包汇总才发现漏面。
    if coverage["missing"] or coverage["profileOffset"]:
        raise ValueError(
            f"{line} 原中线未落在铺装内 {coverage['missing'][:8]}，"
            f"标高偏差过大 {coverage['profileOffset']} 处"
        )
    print(line, "耗时", round(perf_counter()-begin,1), "秒", round(report["bytes"]/1e6,2),"MB",
          "路口",mesh.groups,"接线缺口",linked["continuous"]["missing"],"叠面",results["overlap"],
          "路床干涉",cutting["missed"],"洞口",report["portals"],"/",len(ends.portal), flush=True)


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("api",type=Path)
    parser.add_argument("source",type=Path)
    parser.add_argument("heights",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("lines",nargs="*")
    args = parser.parse_args()
    for folder in ("paving","reports"):
        (args.output/folder).mkdir(exist_ok=True,parents=True)
    heights = Terrain(args.heights)
    all_lines = sorted(f.stem for f in (args.api/"scenes").glob("*.gz"))
    for name in args.lines or all_lines:
        if name not in all_lines:
            raise ValueError(f"没有这条露天线路的底图 {name}")
        run(args.api,args.source,heights,args.output,name)
