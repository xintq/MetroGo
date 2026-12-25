"""对每条露天线路的每一个站次分别核查左右两侧，输出可复核的 CSV 和汇总。"""
import argparse
from collections import defaultdict
import csv
import os
from pathlib import Path
import subprocess
import numpy as np
import orjson
from survey import Axis, Terrain, read, origin, station_id, elevations


CITY = {"dl":"大连","cq":"重庆","sy":"沈阳","qd":"青岛"}
LATERAL = np.array([10,15,20,25,30,35,40,50,60,75,90,105,125,150,175,200])


def baseline(tiles):
    return {key:{"c":t["c"],"e":t["e"]} for key,t in tiles.items()}


def profiles(axis, frames, section, sign):
    """直接沿网页横断线取高。站台可伸入隧道分界，不能按最近的原始轨道点判断。"""
    centers = frames[:,None,1:3]
    vectors = frames[:,None,3:5]
    local = centers + vectors*(sign*LATERAL)[None,:,None]
    positions = {x:i for i,x in enumerate(section["x"])}
    matched = [(i, positions[-sign*x]) for i,x in enumerate(LATERAL) if -sign*x in positions]
    for i, row in enumerate(section["rows"]):
        assert row["d"] == frames[i,0]
    return local.reshape(-1,2)+axis.offset, matched


def footprints(axis, tiles, shift, previous=None):
    centers = []
    identifiers = []
    for key, tile in tiles.items():
        skip = set(tile.get("railBuildings", [])) | set(tile.get("waterPlots", []))
        for index, row in enumerate(tile["b"]):
            if index in skip:
                continue
            centers.append(np.asarray(row[2:]).reshape(-1, 2).mean(axis=0))
            identifiers.append((key,index))
    if not centers:
        return np.empty((0,10)), []
    local = np.array(centers)
    meter, side, _, distance, idx = axis.locate(local+shift)
    inside = axis.in_station_band(meter, distance, idx)
    local = local[inside]
    original = elevations(baseline(tiles), local)
    current = elevations(tiles, local)
    if not np.all(np.isfinite(current)):
        raise ValueError("地基中心未落在地面内")
    m = meter[inside]
    indices = [identifiers[i] for i in np.flatnonzero(inside)]
    spans = []
    entire = []
    old_spans = []
    for key,index in indices:
        tile = tiles[key]
        steps = tile.get("terraces", {}).get(str(index))
        if not steps:
            steps = [tile["footings"][2*index:2*index+2]]
        station = tile.get("crossingStation")
        if station and station["index"] == index:
            # 架空站房没有连续墙基，单段起伏按各支柱的实际占地核对。
            spans.append(station["bearingRange"])
        else:
            spans.append(max(step[1]-step[0] for step in steps)*.01)
        low,high = tile["footings"][2*index:2*index+2]
        entire.append((high-low)*.01)
        if previous is None:
            old_spans.append(np.nan)
            continue
        # 曾家岩旧图含一条重复的桥面。删除后序号会前移，用完整轮廓确认是同一栋。
        old = previous[key]
        ring = tile["b"][index][2:]
        match = index
        if index >= len(old["b"]) or old["b"][index][2:]!=ring:
            match = next((i for i,row in enumerate(old["b"]) if row[2:]==ring), None)
            if match is None:
                # 重分的街角、露天车库及站区边缘新增的房屋只比较同坐标地面。
                garage = tile.get("surveyed", {}).get(str(index), [0,""])[1] == "carpark"
                assert garage or index >= len(old["b"]) or axis.key in ("cq1", "cq2", "cq18")
                old_spans.append(np.nan)
                continue
        former = old["footings"][2*match:2*match+2]
        old_spans.append((former[1]-former[0])*.01)
    return np.column_stack((m,side[inside],original,current,current-original,local+shift,
                            spans,entire,old_spans)), indices


def inspect_site(sample, group, seen, at, sign, data, tiles, shift, coords):
    rows, labels = data
    near = (abs(rows[:,0]-at)<=450) & ((rows[:,1]>=0) if sign>0 else (rows[:,1]<0))
    for i in np.flatnonzero(near):
        seen[labels[i]] = (rows[i,4],rows[i,7],rows[i,8],rows[i,9])
    different = rows[near,4]
    sample[group+"楼栋数"] = int(near.sum())
    sample[group+"抬升楼栋"] = int((different>=.25).sum())
    sample[group+"降低楼栋"] = int((different<=-.25).sum())
    sample[group+"最大抬升米"] = round(float(np.max(different, initial=0.)),2)
    sample[group+"最大降低米"] = round(float(abs(np.min(different, initial=0.))),2)
    sample[group+"单段地基最大起伏米"] = round(float(np.max(rows[near,7],initial=0.)),2)
    sample[group+"单段地基起伏超过8米的楼栋"] = int((rows[near,7]>8).sum())
    sample[group+"整栋地基最大起伏米"] = round(float(np.max(rows[near,8],initial=0.)),2)
    sample[group+"整栋地基起伏超过8米的楼栋"] = int((rows[near,8]>8).sum())
    previous = rows[near,9]
    comparable = previous[np.isfinite(previous)]
    sample[group+"原整栋地基最大起伏米"] = round(float(comparable.max()),2) if len(comparable) else ""
    old = elevations(baseline(tiles), coords-shift)
    new = elevations(tiles, coords-shift)
    valid = np.isfinite(old) & np.isfinite(new)
    sample[group+"地面取样数"] = int(valid.sum())
    sample[group+"高差变化至少25厘米的点数"] = int((abs(new-old)>=.25).sum())
    return old, new, valid, rows[near]


def compare_views(sample, houses, area, offset):
    """只比较同一平面坐标。一个楼栋可能同时落在两个相邻站的核查范围内。"""
    xy = houses[:,5:7]-offset
    old = elevations(baseline(area),xy)
    now = elevations(area,xy)
    valid = np.isfinite(old) & np.isfinite(now)
    delta = np.column_stack((np.abs(houses[valid,2]-old[valid]), np.abs(houses[valid,3]-now[valid])))
    sample["同坐标楼栋中心取样数"] = len(delta)
    sample["原行车与鸟瞰平均绝对高差米"] = round(float(delta[:,0].mean()),2) if len(delta) else ""
    sample["现行车与鸟瞰平均绝对高差米"] = round(float(delta[:,1].mean()),2) if len(delta) else ""
    return delta


def summary(values):
    changes, spans, whole, before = np.asarray(list(values)).reshape(-1,4).T
    result = {"buildings":len(changes),"raised":int((changes>=.25).sum()),"lowered":int((changes<=-.25).sum()),
              "maxFootingSpan":round(float(np.max(spans,initial=0.)),2),"spansOver8":int((spans>8).sum()),
              "maxPlotSpan":round(float(np.max(whole,initial=0.)),2),"plotsOver8":int((whole>8).sum())}
    comparable = np.isfinite(before)
    if comparable.any():
        old = before[comparable]
        current = whole[comparable]
        if not comparable.all():
            result.update(comparablePlots=len(old),additionalPlots=len(whole)-len(old))
        result.update(originalMaxPlotSpan=round(float(old.max()),2),originalPlotsOver8=int((old>8).sum()),
                      meanPlotSpan=[round(float(row.mean()),3) for row in (old,current)],
                      plotsFlatterByOneMetre=int((old-current>=1.).sum()),
                      plotsSteeperByOneMetre=int((current-old>=1.).sum()))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api",type=Path,default=Path("public/api"))
    parser.add_argument("--baseline",type=Path,help="修复前的原始地图，用完整建筑轮廓比较整栋地坪起伏")
    parser.add_argument("--reference",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--lines",nargs="+")
    args = parser.parse_args()
    args.output.mkdir(exist_ok=True,parents=True)
    terrain = Terrain(args.reference)
    lines = read(args.api / "network.json")
    tracks = read(args.api / "tracks.json")
    places = read(args.api / "places.json")["places"]
    frames_script = Path(__file__).with_name("frames.ts")
    slices = orjson.loads(subprocess.check_output(
        ["bun",str(frames_script)],env={**os.environ,"METRO_DIR":str(args.api.resolve())}))
    report = []
    line_stats = []
    line_views = {}
    station_views = {}
    visible_sites = set()
    compare = []
    paired = []
    counts = defaultdict(int)
    for line in lines:
        key = line["id"]
        stops = [i for i,s in enumerate(line["stations"]) if s["type"]!="tunnel"]
        if not stops or args.lines and key not in args.lines:
            continue
        scene = read(args.api / f"scenes/{key}.gz")["tiles"]
        sections = read(args.api / f"ground-sections/{key}.gz")
        axis = Axis(key, tracks[key], scene, stops)
        original_scene = read(args.baseline/f"scenes/{key}.gz")["tiles"] if args.baseline else None
        houses = footprints(axis,scene,axis.offset,original_scene)
        del original_scene
        seen = {}
        for i in stops:
            stop = line["stations"][i]
            point = station_id(places,line,stop)
            area = read(args.api / f"places/{point}.gz")["tiles"]
            offset = origin(area,axis.epsg)
            original_area = read(args.baseline/f"places/{point}.gz")["tiles"] if args.baseline else None
            site_houses = footprints(axis,area,offset,original_area)
            visible_sites.add(point)
            at = axis.meters[i]
            frames = np.asarray(slices[key][str(i)])
            rows = sections["stationRows"][str(i)]
            assert 0 < len(frames) == len(rows), (key, stop["name"])
            station_seen = {}
            counts[line["city"]] += 1
            for sign in [1,-1]:
                sample = {"城市":CITY[line["city"]],"线路":line["name"],"线路代码":key,"站序":i+1,
                          "站名":stop["name"],"站区":point,"正向终点":line["stations"][-1]["name"],
                          "方位":"左侧" if sign>0 else "右侧","断面数":len(frames)}
                coords, matched = profiles(axis, frames, {"x":sections["x"],"rows":rows}, sign)
                ref, dsm = terrain.reference(coords,axis.epsg)
                sample["去地物高程10分位米"] = round(float(np.percentile(ref,10)),2)
                sample["去地物高程90分位米"] = round(float(np.percentile(ref,90)),2)
                sample["地表与去地物高程中位差米"] = round(float(np.median(dsm-ref)),2)
                old,new,valid,near = inspect_site(sample,"行车",seen,at,sign,houses,scene,axis.offset,coords)
                for heights, field in [(old,"before"),(new,"after")]:
                    expected = np.asarray([row[field] for row in rows])[:,[j for _,j in matched]]*.1
                    actual = heights.reshape(len(rows),-1)[:,[j for j,_ in matched]]-frames[:,5,None]
                    assert np.max(np.abs(expected-actual)) <= .051, (key, stop["name"], field)
                inspect_site(sample,"站外",station_seen,at,sign,site_houses,area,offset,coords)
                paired.append(compare_views(sample,near,area,offset))
                if valid.sum()<len(LATERAL):
                    raise ValueError(f"{key} {stop['name']} 断面覆盖不足")
                chosen = valid & (abs(new-old)>=.25)
                if chosen.any():
                    before = abs(ref[chosen]-old[chosen])
                    after = abs(ref[chosen]-new[chosen])
                    compare.append(np.column_stack((before,after)))
                    sample["变动点原地面与去地物高程平均绝对差米"] = round(float(before.mean()),2)
                    sample["变动点新地面与去地物高程平均绝对差米"] = round(float(after.mean()),2)
                else:
                    sample["变动点原地面与去地物高程平均绝对差米"] = ""
                    sample["变动点新地面与去地物高程平均绝对差米"] = ""
                report.append(sample)
            station_views.update({(point,*idx):v for idx,v in station_seen.items()})
        line_views.update({(key,*idx):v for idx,v in seen.items()})
        info = {"id":key,"city":line["city"],"line":line["name"],"stops":len(stops),
                "sides":len(stops)*2,**summary(seen.values())}
        line_stats.append(info)
        print(key,info["stops"],info["buildings"],info["raised"],info["lowered"],flush=True)
    if not args.lines:
        assert len(line_stats)==26 and len(report)==476 and len(visible_sites)==226
    with (args.output/"stations.csv").open("w",encoding="utf-8-sig",newline="") as stream:
        writer = csv.DictWriter(stream,fieldnames=list(report[0]))
        writer.writeheader()
        writer.writerows(report)
    errors = np.vstack(compare) if compare else np.zeros((0,2))
    gaps = np.vstack(paired) if paired else np.zeros((0,2))
    results = {"lines":len(line_stats),"stops":len(report)//2,"sites":len(visible_sites),
               "sides":len(report),"cityStops":dict(counts),
               "drive":summary(line_views.values()),"area":summary(station_views.values()),
               "driveSamples":sum(row["行车地面取样数"] for row in report),
               "areaSamples":sum(row["站外地面取样数"] for row in report),
               "driveAdjustedSamples":len(errors),
               "sidesWithDriveChanges":sum(row["行车高差变化至少25厘米的点数"]>0 for row in report),
               "sidesWithAreaChanges":sum(row["站外高差变化至少25厘米的点数"]>0 for row in report),
               "meanAbsDeltaToReferenceMetres":errors.mean(axis=0).round(3).tolist() if len(errors) else [],
               "crossViewSamples":len(gaps),
               "meanAbsCrossViewMetres":gaps.mean(axis=0).round(3).tolist() if len(gaps) else [],
               "crossViewOver10":(gaps>10).sum(axis=0).tolist(),
               "perLine":line_stats}
    print({k:v for k,v in results.items() if k!="perLine"})
    (args.output/"survey.json").write_bytes(orjson.dumps(results,option=orjson.OPT_INDENT_2)+b"\n")


if __name__=="__main__":
    main()
