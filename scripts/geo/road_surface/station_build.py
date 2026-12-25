"""从上一步地形包离线重建露天站区道路。先解全站地面和各层桥面，再布置构件。"""

from argparse import ArgumentParser
from pathlib import Path

import numpy as np
import orjson

from survey import read, save, station_id
from station_decks import jurenba
from station_fill import fill
from station_finish import get_mesh, smooth_road
from station_grid import motor_sections, Grid, survey, fit
from station_layers import separate, restore_rows
from station_profile import approach
from station_seams import seal
from station_underpass import clear_monorail
from station_trams import add_trams


def stations(api):
    index = read(api / "places.json")["places"]
    result = {}
    for line in read(api / "network.json"):
        for station in line["stations"]:
            if station["type"] != "tunnel":
                point = station_id(index, line, station)
                result.setdefault(point, station["name"])
    return result


def normalized(data):
    # pack 以整数为网格键。与从 JSON 读取的同一地块合并前统一为字符串，
    # 避免局部增量和原始网格有同名键而读到不同高程。
    return orjson.loads(
        orjson.dumps(data, option=orjson.OPT_NON_STR_KEYS | orjson.OPT_SERIALIZE_NUMPY)
    )


def original(site):
    tiles = site["tiles"]
    roads, _ = motor_sections(tiles, 520.0)
    if not len(roads):
        return dict(count=0, peak=0.0, over20=0, over35=0)
    change, length, _ = survey(Grid(tiles), roads)
    grades = np.max(np.abs(change) / length, axis=1)
    return dict(
        count=len(roads),
        peak=float(grades.max()),
        over20=int((grades > 0.2).sum()),
        over35=int((grades > 0.35).sum()),
    )


def roadbed(site, no):
    if any(
        "stationPaving" in t or "stationTies" in t or "stationPassages" in t
        for t in site["tiles"].values()
    ):
        raise ValueError(f"{no} 请使用尚未铺路的原地形包")
    before = original(site)
    if no == 553:
        jurenba(site)
    groups = separate(site, no)
    step = fit(site, integrated=no == 493)
    if step and step["over"]:
        step = fit(site, refine=True, integrated=no == 493) or step
    site = normalized(site)
    result = dict(before=before, terrain=step is not None or no == 553, layers=[], fit=step)
    if not groups and (not step or not step["over"]):
        return site, result
    tracks = get_mesh(site)["tracks"] if groups else []
    surface = fill(site, no, groups, 240.0 if groups else 248.0)
    plans = [{"name": "地面街道", "surfaces": surface or {}}]
    for k, (name, key, indices, _) in enumerate(groups, 1):
        layer = approach(site, no, groups, k, tracks)
        plans.append({"name": name, "rows": {key: indices}, "surfaces": layer})
    restore_rows(site, groups)
    if not groups and not surface:
        return site, result
    plans = normalized(plans)
    next(iter(site["tiles"].values()))["stationPaving"] = plans
    dense = get_mesh(site, dense=True)["groups"]
    for number, (plan, mesh) in enumerate(zip(plans, dense, strict=True)):
        stats = smooth_road(site, no, mesh, plan, number)
        result["layers"].append({"name": plan["name"], "surface": stats})
    site = normalized(site)
    if groups:
        seal(site, no)
    if no == 493:
        site = normalized(site)
        clear_monorail(site)
    return normalized(site), result


def emit(folder, name, data):
    raw = orjson.dumps(data, option=orjson.OPT_NON_STR_KEYS | orjson.OPT_INDENT_2)
    (folder / (name + ".json")).write_bytes(raw + b"\n")


def main():
    parser = ArgumentParser()
    parser.add_argument("api", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("only", type=int, nargs="*")
    args = parser.parse_args()
    points = stations(args.api)
    order = [493, 527, 553, 573, 619]
    folder = args.output / "places"
    folder.mkdir(parents=True, exist_ok=False)
    results = {}
    for no in args.only or dict.fromkeys(order + sorted(points)):
        name = points[no]
        site = read(args.api / "places" / f"{no}.gz")
        site, stats = roadbed(site, no)
        if site["rail"]["line"] in ("dl201", "dl202"):
            stats["trams"] = add_trams(site)
            stats["terrain"] |= bool(stats["trams"]["deltaCm"])
        results[no] = {"station": name, **stats}
        save(folder / f"{no}.gz", site)
        print(
            no, name, stats["before"]["over20"], stats["terrain"], len(stats["layers"]), flush=True
        )
    emit(args.output, "base", results)
    for field in ("count", "over20", "over35"):
        print(field, sum(row["before"][field] for row in results.values()))


if __name__ == "__main__":
    main()
