"""对照游戏的水域外环、岛屿及有明确地图编号的码头。保留源楼号，仅标记落入水面的普通轮廓。"""
import argparse
from pathlib import Path
import numpy as np
import orjson
import shapely
from survey import elevations, origin, read, save, tile_uv


def water_areas(profile):
    for level, rings in profile.get("water", []):
        outer, *islands = [np.asarray(ring).reshape(-1,2) for ring in rings]
        shape = shapely.Polygon(outer,islands)
        if not shape.is_valid:
            shape = shapely.make_valid(shape)
        yield level,shape


def berths(tiles, waters, key, features):
    if not any(key in entry["lines"] for entry in features.values()):
        return []
    offset = origin(tiles,32648)
    built = []
    for way, entry in features.items():
        if key not in entry["lines"]:
            continue
        coords = np.array(entry["points"]) - offset
        kind = entry["type"]
        curve = shapely.LineString(coords) if kind == "walk" else shapely.Polygon(coords)
        mid = np.asarray(curve.centroid.coords)
        level, water = max(waters, key=lambda pair: pair[1].intersection(curve).length)
        assert level > 0 and curve.intersects(water)
        high = elevations(tiles,coords)
        assert np.isfinite(high).all()
        surface = np.full(len(coords), level+1.2)
        if kind == "pontoon":
            assert water.covers(curve)
        elif kind == "walk":
            # 连接步道的水上端与浮码头齐平。岸边较高时，从上一折点开始顺坡上岸。
            onshore = ~shapely.contains(water,shapely.points(coords))
            surface[onshore] = np.maximum(surface[onshore],high[onshore]+.18)
        else:
            # 880880828 的长岸桥沿斜坡接入堆场。高桩承台取九个陆侧桥口的中位数。
            assert int(way)==880880828 and len(coords)==51
            heads = high[high>level+11]
            assert len(heads)>=16
            surface[:] = np.median(heads)+.25
            surface[high>level+11] = heads+.25
        rows = np.round(np.column_stack((coords[:,0],surface,coords[:,1])),2)
        for tile in tiles.values():
            uv = tile_uv(tile["c"],mid)[0]
            if ((uv>=0)&(uv<1)).all():
                tile.setdefault("berths",[]).append(dict(way=int(way),kind=kind,level=level,points=rows.tolist()))
                built.append(int(way))
                break
        else:
            raise ValueError(f"{key} 码头 {way} 缺少地面")
    return built


def run(api):
    features = read(Path(__file__).with_name("berths.json"))
    report = []
    for key, profile in read(api/"tracks.json").items():
        if not profile.get("water"):
            continue
        waters = list(water_areas(profile))
        water = shapely.union_all([poly for _,poly in waters])
        shapely.prepare(water)
        file_name = api/"scenes"/f"{key}.gz"
        scene = read(file_name)
        rows = []
        tiles = scene["tiles"]
        for name,tile in tiles.items():
            assert "waterPlots" not in tile and "berths" not in tile
            if not tile.get("shore"):
                continue
            for i,b in enumerate(tile["b"]):
                if str(i) in tile.get("surveyed",{}) or tile.get("crossingStation",{}).get("index")==i:
                    continue
                ring = np.array(b[2:]).reshape(-1,2)
                poly = shapely.Polygon(ring)
                if not shapely.intersects(water,poly):
                    continue
                overlap = water.intersection(poly).area
                dry = poly.area-overlap
                if dry>1.e-5 and (overlap/poly.area<.95 or dry>18.):
                    continue
                # 岸边两条记录是同一轮廓在 2、6 号线上分别生成的版本，陆侧仅剩不足 18 平方米。
                if dry>1.e-5:
                    assert (key,name,i) in (("cq2","26084-13564",37),("cq6","26084-13564",58))
                tile.setdefault("waterPlots",[]).append(i)
                rows.append(dict(tile=name,index=i,height=b[1],area=round(poly.area,2),
                                 wetFraction=round(overlap/poly.area,5)))
        docks = berths(tiles,waters,key,features)
        if rows or docks:
            save(file_name,scene)
        report.append(dict(line=key,offshore=rows,berths=docks))
    return report


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api",type=Path,required=True)
    parser.add_argument("--report",type=Path,required=True)
    args=parser.parse_args()
    api=args.api.resolve()
    if api in (Path("public/api").resolve(),Path("dist/api").resolve()):
        parser.error("必须传入未发布的独立工作副本")
    report=run(api)
    print("沿江线路",len(report),"水面重复轮廓",sum(len(item["offshore"]) for item in report),
          "码头及栈桥",sum(len(item["berths"]) for item in report))
    args.report.write_bytes(orjson.dumps(report,option=orjson.OPT_INDENT_2)+b"\n")
