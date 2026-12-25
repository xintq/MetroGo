"""把桥面、引道和隧道依次接回原路网，最后按实际铺装导出共边和柱位。"""

from argparse import ArgumentParser
from pathlib import Path
from collections import defaultdict
from math import dist

from station_build import emit
from station_contacts import shared_polygons
from station_furniture import furnish
from station_approaches import fit_approaches
from station_passages import TunnelWays, layout, mouths
from station_seams import reinforce
from station_walks import court_entries, footpaths
from survey import read, save


def tunnel_shoulders(site, no, records):
    """洞口和邻路争用路肩时，按车道数缩回路缘，沿同一支路平滑恢复原宽。"""
    # 东北路、磁器口隧道、人民路、铜元局匝道和金渝大道。同一处洞口可能跨多个站区。
    sources = {
        25: (1231691857, 1),
        481: (782682708, 1),
        491: (59161369, 1),
        492: (59161369, 1),
        527: (176684561, 1),
        538: (773885633, None),
        539: (773885633, None),
    }
    if no not in sources:
        return
    way, side = sources[no]
    entries = [m for m in records if m["way"] == way and (side is None or m["end"] == side)]
    if len(entries) != (2 if side is None else 1):
        raise ValueError(f"{no} 的洞口端点已改变，需复核路缘")
    plans = next(t["stationPaving"] for t in site["tiles"].values() if t.get("stationPaving"))
    widths = plans[0].setdefault("widths", {})
    raised = {(k, i) for p in plans[1:] for k, ids in p.get("rows", {}).items() for i in ids}
    incident = defaultdict(list)
    segments = {}
    for key, tile in site["tiles"].items():
        for i, row in enumerate(tile["r"]):
            if not row[7]:
                continue
            start, end = (row[1], row[3]), (row[4], row[6])
            incident[start].append((key, i))
            incident[end].append((key, i))
            segments[key, i] = row[0], abs(row[7]), (start, end)

    for entry in entries:
        key, index = entry["key"], entry["index"]
        width, lanes, nodes = segments[key, index]
        target = min(width, max(3.92, 3.10 * lanes))
        node = nodes[entry["end"]]
        offset = 0.0
        # 保留距洞门最近的六米，随后在二十一米内接回原路。到分岔或桥头就停止。
        while offset < 27.0 and (key, index) not in raised:
            width, count, ends = segments[key, index]
            if count != lanes or width < target:
                break
            taper = 1.0 - max(0.0, offset - 6.0) / 21.0
            widths.setdefault(key, {})[str(index)] = round(width + (target - width) * taper, 3)
            other = ends[0] if ends[1] == node else ends[1]
            offset += dist(node, other)
            if len(incident[other]) != 2 or other == node:
                break
            first, second = incident[other]
            key, index = second if first == (key, index) else first
            node = other


def yuanjiagang_shoulders(site, records):
    """长江二路四车道紧邻双车道的下穿入口，先沿来路收窄路肩再安装侧墙。"""
    entry = next(m for m in records if m["way"] == 150598038 and m["end"] == 0)
    key = entry["key"]
    block = site["tiles"][key]
    plans = next(t["stationPaving"] for t in site["tiles"].values() if t.get("stationPaving"))
    widths = plans[0].setdefault("widths", {}).setdefault(key, {})
    for start, lanes, taper in (
        (entry["index"], 2, [6.06, 6.42, 7.10, 7.85]),
        (1134, 4, [12.55, 12.26, 12.04, 12.04, 12.50]),
    ):
        for index, width in enumerate(taper, start):
            row = block["r"][index]
            if row[7] != lanes or row[0] < width:
                raise ValueError("袁家岗洞口的车道划分已改变")
            widths[str(index)] = width


def finish(site, no, ways):
    court_entries(site)
    footpaths(site, no)
    records = mouths(site, ways)
    tunnel_shoulders(site, no, records)
    if no == 496:
        yuanjiagang_shoulders(site, records)
    fit_approaches(site, records)
    portals = layout(site, records)
    conflicts = shared_polygons(site)
    if conflicts:
        raise ArithmeticError(f"{no} 桥面未完全分离 {conflicts[:2]}")
    furniture = None
    if any(t.get("stationPaving") for t in site["tiles"].values()):
        furniture = furnish(site)
    ties = reinforce(site)
    return dict(passages=portals, edges=ties, furniture=furniture)


def main():
    parser = ArgumentParser()
    parser.add_argument("base", type=Path)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("only", type=int, nargs="*")
    parser.add_argument("--spans", type=Path)
    args = parser.parse_args()
    bases = read(args.base / "base.json")
    groups = defaultdict(list)
    for no in args.only or list(map(int, bases)):
        f = args.base / "places" / f"{no}.gz"
        if args.spans and (args.spans / "places" / f.name).is_file():
            f = args.spans / "places" / f.name
        groups[read(f)["rail"]["line"][:2]].append((no, f))
    folder = args.output / "places"
    folder.mkdir(parents=True, exist_ok=False)
    results = {}
    failures = []
    for city, items in groups.items():
        ways = TunnelWays(args.source, city)
        for no, original in items:
            site = read(original)
            try:
                stats = finish(site, no, ways)
            except ArithmeticError as error:
                failures.append(no)
                print("未通过", no, error, flush=True)
                continue
            save(folder / original.name, site)
            results[no] = stats
            print(no, bases[str(no)]["station"], len(stats["passages"]), stats["edges"], flush=True)
    if failures:
        raise ArithmeticError(f"以下站区未通过，禁止发布 {failures}")
    emit(args.output, "assembly", results)


if __name__ == "__main__":
    main()
