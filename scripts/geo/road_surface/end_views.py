"""独立读取最终站区或行车图，核对真实路端并补充附近有明确边界的使用场地。"""

from argparse import ArgumentParser
from collections import Counter
from pathlib import Path
import shutil

import numpy as np
import shapely as sh

from end_grounds import Roadside
from end_sites import EndSites, driving_ends, station_ends, trace_terminals
from end_walks import add_paths, connections, lower_curbs
from obstacles import polygons
from rendered import models
from road_abutments import foundations
from station_build import stations, emit
from station_clearance import independent
from station_finish import get_mesh
from station_verify import triangles
from streets import StreetMap
from surfaces import oriented
from survey import read, save
from topology import Terminals


def protected(tiles, houses, tracks, members):
    shapes = list(polygons(houses)) if houses else []
    # 不把停车位或运动场铺在轨道下方，明线两侧也完整预留轨道限界。
    for rail in tracks:
        if len(rail) >= 2:
            shapes.append(sh.LineString(rail[:, [0, 2]]).buffer(5.15))
    # 架空道路已经由整幅桥板预留，另处理地面立柱、灯具和标志。
    for transforms in members:
        xz = transforms[:, 3, [0, 2]]
        radius = np.linalg.norm(transforms[:, :3, [0, 2]], axis=2).sum(axis=1) * 0.5
        use = (radius < 4.2) & (radius > 0.02)
        shapes.extend(sh.buffer(sh.points(xz[use]), radius[use] + 0.15, quad_segs=3))
    for tile in tiles.values():
        for end in tile.get("stationEnds", []):
            if end.get("sign"):
                x, _, z, _ = end["sign"]
                shapes.append(sh.Point(x, z).buffer(0.52))
        for p in tile.get("stationPassages", []):
            if p.get("gallery"):
                rows = np.asarray(p["gallery"]["rows"]).reshape(-1, 9) * 0.001
                shapes.append(sh.LineString(rows[:, :2]).buffer(32.0))
    return shapes


def station_context(site, terrain):
    mesh = get_mesh(site, models=True, plots=True, railwork=True, terrain=terrain)
    groups = (
        [triangles(t) for t in mesh["groups"]]
        + independent(site, mesh)
        + [triangles(t) for t in mesh["ramps"]]
    )
    groups.extend(triangles(t) for t in mesh["tramPlates"])
    roads = np.vstack(groups)
    tracks = [np.asarray(b["rows"]) for b in mesh["tracks"]]
    members = [
        np.asarray(obj)[:, 1:].reshape(-1, 4, 4)
        for obj in (mesh["railwork"], mesh["members"], mesh["streetside"])
        if obj
    ]
    fixed = protected(site["tiles"], mesh["footprints"], tracks, members)
    # 洞口、路堤和电车站台侧面同样不能覆盖人行接道。
    for obj in mesh["sides"] + mesh["boundaries"]:
        faces = triangles(obj)
        if not len(faces):
            continue
        flat = faces[oriented(faces) > 0.002]
        fixed.extend(sh.polygons(flat[:, :, [0, 2]]))
    return dict(roads=roads[oriented(roads) > 1e-8], fixed=fixed)


def drive_context(net, source, drawn):
    filename = drawn / (net.line + ".rendered")
    roads = np.concatenate([f for _, _, f in models(filename)]).astype(float)
    buildings = read(source / (net.line + ".sites.gz"))
    members = [m.reshape(-1, 4, 4) for _, _, m in models(filename, (2, 3, 4))]
    fixed = protected(net.tiles, buildings, [net.rails], members)
    return dict(roads=roads[oriented(roads) > 1e-8], fixed=fixed, avenue=net.avenue)


def write_view(args, key, catalog):
    line = key if args.drive else None
    original = args.input / (str(key) + ".gz")
    target = args.output / (str(key) + ".gz")
    data = read(original)
    paths = []
    walking = {}
    if line:
        net = StreetMap(args.api, args.source, line)
        tiles = net.tiles
        for label, entry in data.get("sites", {}).items():
            tiles[label]["streetSites"] = entry
        road_ends = Terminals(net)
        terminals = trace_terminals(net, road_ends)
        ends = list(driving_ends(net, road_ends))
        paths = list(connections(net, ends))
    else:
        tiles = data["tiles"]
        line = data["rail"]["line"]
        ends = station_ends(data)
    if any(t.get("streetSites", {}).get("grounds") for t in tiles.values()):
        raise ValueError(f"{key} 已有场地，请从原路网重新生成")
    city = line[:2]
    if city not in catalog:
        catalog[city] = EndSites(args.amenities, city)
    matches = list(catalog[city].match(ends, tiles, line))
    skipped = Counter()
    installed = []
    if matches or paths:
        if args.drive:
            terrain = args.drawn / (line + ".ground")
            context = drive_context(net, args.source, args.drawn)
        else:
            terrain = args.output / (str(key) + ".ground")
            context = station_context(data, terrain)
        roadside = Roadside(args.api, key, tiles, context, terrain, matches, paths)
        for match in matches:
            message = roadside.place(*match)
            if message:
                skipped[message] += 1
        if paths:
            walking = add_paths(roadside, data, paths)
        roadside.finish()
        installed = roadside.report
        if not args.drive:
            terrain.unlink()
    changed = bool(installed or walking.get("connections"))
    if args.drive and changed:
        for label, tile in tiles.items():
            if tile.get("streetSites"):
                data.setdefault("sites", {})[label] = tile["streetSites"]
        walking["curbCuts"] = lower_curbs(net, data)
    if args.drive:
        foundation = foundations(net, args.drawn, data, args.api)
        changed = changed or foundation["abutments"] > 0 or foundation["feet"] > 0
    if changed:
        save(target, data)
    elif args.drive:
        shutil.copyfile(original, target)
    print(
        key,
        len(matches),
        len(installed),
        sum(len(place["access"]) for place in installed),
        dict(skipped),
        flush=True,
    )
    result = dict(candidates=len(matches), ignored=dict(skipped), places=installed, **walking)
    if args.drive:
        result["terminals"] = terminals
        result["foundations"] = foundation
    return result


def main():
    parser = ArgumentParser()
    for arg in ("api", "amenities", "input", "output"):
        parser.add_argument(arg, type=Path)
    parser.add_argument("keys", nargs="*")
    parser.add_argument("--drive", action="store_true")
    parser.add_argument("--source", type=Path)
    parser.add_argument("--drawn", type=Path)
    args = parser.parse_args()
    args.output.mkdir(exist_ok=False)
    if args.drive:
        if not args.source or not args.drawn:
            parser.error("行车图需要 --source 与 --drawn")
        keys = args.keys or sorted(f.stem for f in args.input.glob("*.gz"))
    else:
        keys = list(map(int, args.keys)) or sorted(stations(args.api))
    results = {}
    catalog = {}
    for key in keys:
        results[str(key)] = write_view(args, key, catalog)
    if args.drive:
        rows = {key: view.pop("terminals") for key, view in results.items()}
        tips = {(way, end) for row in rows.values() for _, _, way, end in row["references"]}
        emit(
            args.output.parent,
            "driving-terminals",
            dict(
                count=sum(row["count"] for row in rows.values()),
                unique=len(tips),
                fields=["道路索引", "场景首端0或末端1", "OSM way", "原图首端0或末端1"],
                useFields=["道路索引", "场景首端0或末端1", "OSM way", "OSM node", "节点用途"],
                lines=rows,
            ),
        )
    emit(
        args.output.parent,
        "driving-destinations" if args.drive else "station-destinations",
        results,
    )


if __name__ == "__main__":
    main()
