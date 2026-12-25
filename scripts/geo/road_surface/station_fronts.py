"""对站外三维视图的实际车行面、沿街楼层和树干复测；保留原始轮廓和楼号。"""

from argparse import ArgumentParser
from pathlib import Path

from station_build import emit, stations
from station_finish import get_mesh
from station_halls import halls
from station_entries import entries
from station_access import add_access
from station_verify import scenery
from survey import read, save


def correct(api, no, site):
    if any(t.get("streetSites") for t in site["tiles"].values()):
        raise ValueError(f"{no} 请从尚未调整临街建筑的站区图生成")
    trams = any(t.get("stationTrams") for t in site["tiles"].values())
    mesh = get_mesh(site, models=True, plots=True, railwork=trams)
    changes, report = scenery(api, no, site, mesh)
    report["halls"] = halls(site, mesh)
    for key, update in changes.items():
        tile = site["tiles"][key]
        tile["streetSites"] = update
        if update.get("aprons"):
            removed = set(update["aprons"])
            tile["aprons"] = [a for i, a in enumerate(tile["aprons"]) if i not in removed]
    ready = None
    has_ends = any(t.get("stationEnds") for t in site["tiles"].values())
    with_doors = site.get("exits")
    if has_ends or with_doors or mesh["tracks"][0]["hall"]["deck"]:
        # 退让楼角、确定站厅落脚后再接人行道，避免靠旧楼角生成一条悬空便道。
        ready = get_mesh(site, plots=True, railwork=True, gardens=api / "parks" / f"{no}.gz")
    report["entries"] = entries(site, ready) if with_doors else []
    report["access"] = add_access(api, no, site, ready) if ready else {}
    return report


def main():
    parser = ArgumentParser()
    parser.add_argument("api", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("only", type=int, nargs="*")
    args = parser.parse_args()
    folder = args.output / "places"
    folder.mkdir(parents=True, exist_ok=False)
    codes = stations(args.api)
    results = {}
    for no in args.only or sorted(codes):
        file_name = args.api / "places" / f"{no}.gz"
        site = read(file_name)
        result = correct(args.api, no, site)
        results[no] = result
        lots = result["lots"]
        b = lots.get("buildings", 0)
        t = sum(result["trees"]["adjusted"].values())
        ap = lots.get("aprons", 0)
        if b or t or ap or result["halls"] or result["entries"] or result["access"]:
            save(folder / file_name.name, site)
        print(
            no, codes[no], b, len(lots.get("absorbed", ())), ap, t, len(result["halls"]), flush=True
        )
    emit(args.output, "fronts", results)


if __name__ == "__main__":
    main()
