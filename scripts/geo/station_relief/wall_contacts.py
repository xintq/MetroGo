"""对外墙附近坡面升高的记录，返回同一处实际墙脚复查首层与地面。"""
import argparse
from copy import copy
from pathlib import Path

import numpy as np
import orjson
import shapely

from survey import Axis, elevations, origin, read, station_id
from wall_edges import samples


def review(tiles, axis, name, station, visited, steep, details):
    raised, walls, count = samples(tiles, axis)
    visited.update((name, tile, index) for tile, index, _, _ in walls)
    for position, xy, floor, heights in raised:
        key, index, stop, shape = walls[position]
        label = (name, key, index)
        steep.add(label)
        if heights[1] <= 2:
            continue
        if label in details and details[label]["outsideRise"] >= heights[1]:
            continue
        probe = shapely.Point(xy)
        foot = shapely.get_coordinates(shapely.shortest_line(probe, shape))[-1]
        height = elevations(tiles, foot[None])[0]
        margin = floor - height
        assert np.isfinite(height) and margin >= .19, (label, margin)
        other = min((probe.distance(polygon) for i, (_, _, _, polygon) in enumerate(walls)
                     if i != position), default=None)
        details[label] = dict(map=name, line=axis.key, station=station[stop]["name"], tile=key, index=index,
                              xy=np.round(xy, 3).tolist(), outsideRise=float(heights[1]),
                              distanceToWall=round(probe.distance(shape), 3),
                              wallMargin=round(float(margin), 3),
                              nearestOtherWall=round(other, 2) if other is not None else None)
    return count


def check(api, aerial):
    plots, steep, sites = set(), set(), set()
    details = {}
    total = 0
    tracks = read(api/"tracks.json")
    places = read(api/"places.json")["places"]
    for route in read(api/"network.json"):
        key = route["id"]
        stops = [i for i, stop in enumerate(route["stations"]) if stop["type"]!="tunnel"]
        if not stops:
            continue
        tiles = read(api/f"scenes/{key}.gz")["tiles"]
        drive = Axis(key, tracks[key], tiles, stops)
        if not aerial:
            total += review(tiles, drive, key, route["stations"], plots, steep, details)
            sites.add(key)
            continue
        for stop in stops:
            point = station_id(places, route, route["stations"][stop])
            sites.add(point)
            area = read(api/f"places/{point}.gz")["tiles"]
            # 保留线路的绝对测绘坐标，改用当前站区的本地坐标和单站范围。
            axis = copy(drive)
            axis.offset = origin(area, axis.epsg)
            axis.stops = [stop]
            total += review(area, axis, point, route["stations"], plots, steep, details)
    assert len(sites)==(226 if aerial else 26)
    rows = sorted(details.values(), key=lambda item:-item["outsideRise"])
    for row in rows:
        row["outsideRise"] = round(row["outsideRise"], 3)
    return dict(maps=len(sites), plots=len(plots), samples=total,
                wallsOver80cm=len(steep), wallsOver2m=len(rows), review=rows)


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", type=Path, default=Path("public/api"))
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    output = {"drive":check(args.api, False), "aerial":check(args.api, True)}
    for view, result in output.items():
        print(view, {key:value for key, value in result.items() if key!="review"})
    args.report.write_bytes(orjson.dumps(output, option=orjson.OPT_INDENT_2)+b"\n")
