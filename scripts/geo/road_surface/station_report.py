"""汇总正式站图的路面、桥隧、临街物件和嵌轨检查，同时提供逐站明细。"""

from argparse import ArgumentParser
import csv
from collections import Counter
from pathlib import Path
import numpy as np

from station_grade import measurements
from station_build import stations, emit
from station_verify import paths
from survey import read


def grades(site):
    plans = next((t["stationPaving"] for t in site["tiles"].values() if t.get("stationPaving")), [])
    result = Counter()
    longitudinal = 0.0
    camber = 0.0
    for layer, group in paths(site, plans).items():
        _, _, delta, length, _, _ = measurements(site, plans, group, layer)
        tests = (abs(delta) / length).reshape(-1, 17)
        longitudinal = max(longitudinal, float(tests[:, :8].max()))
        camber = max(camber, float(tests[:, 8:].max()))
        result.update(
            sampledSegments=len(tests),
            observations=len(tests) * 27,
            gradeOver20=int((tests[:, :8] > 0.20).any(axis=1).sum()),
            crossfallOver20=int((tests[:, 8:] > 0.20).any(axis=1).sum()),
        )
    return dict(result), dict(grade=round(longitudinal, 6), crossfall=round(camber, 6))


def structures(site):
    result = Counter()
    for entry in site.get("streetEntries", []):
        result["entranceModels" if entry else "entranceMarkersOnly"] += 1
    for rail in [site["rail"], *site.get("connections", [])]:
        if hall := rail.get("streetHall"):
            result.update(
                raisedHalls=1,
                hallStairs=len(hall["cores"]) // 5,
                hallPiers=len(hall["legs"]) // 3,
                hallFrames=len(hall["frames"]) // 4,
            )
    for tile in site["tiles"].values():
        details = tile.get("streetSites", {})
        result.update(
            roadRows=len(tile["r"]),
            boreSegments=len(tile.get("stationBores", {})),
            approachSegments=len(tile.get("stationApproaches", {})),
            ruralSections=len(tile.get("stationAccess", {})),
            frontageAdjustments=len(details.get("plots", {})),
            removedAprons=len(details.get("aprons", [])),
            treesInRoad=sum(len(indices) for indices in details.get("trees", {}).values()),
            ties=sum(len(x) // 2 for x in tile.get("stationTies", [])),
            mappedLocalEnds=len(tile.get("stationEnds", [])),
        )
        for ground in details.get("grounds", []):
            result["parkingAreas" if ground["kind"] == "parking" else "sportsAreas"] += 1
            result["destinationPaths"] += len(ground.get("walks", []))
        for marker in tile.get("stationEnds", []):
            if marker.get("sign"):
                label = "constructionSigns" if marker.get("works") else "deadEndSigns"
                result["parkingSigns" if marker["kind"] == "parking_aisle" else label] += 1
        for walk in tile.get("walkAccess", []):
            name = {"station": "stationPaths", "building": "doorPaths", "footway": "walkLinks"}
            result[name[walk["target"]]] += 1
        for track in tile.get("stationTrams", []):
            result.update(
                tramViews=1,
                tramIslands=sum(not p.get("mark") for p in track["platforms"]),
                boardingZones=sum(bool(p.get("mark")) for p in track["platforms"]),
                shelters=sum(bool(p.get("shelter")) for p in track["platforms"]),
            )
            for a, b in zip(track["rows"], track["rows"][1:]):
                result["embeddedPanels" if a[5] is None and b[5] is None else "raisedPanels"] += 1
        for plan in tile.get("stationPaving", []):
            if plan.get("sources"):
                result.update(
                    bridgeGroups=1, fittedSegments=sum(len(rows) for rows in plan["rows"].values())
                )
            result.update(
                columns=len(plan.get("columns", [])) // 4,
                frames=len(plan.get("frames", [])) // 7,
                sharedFaces=len(plan.get("joins", [])),
            )
        for deck in tile.get("stationDecks", []):
            if deck["overpass"]["way"] in (907042296, 907042301):
                result["customEntrances"] += 2
        for mouth in tile.get("stationPassages", []):
            if mouth.get("sharedWith"):
                result["sharedEntrances"] += 1
            elif mouth["mode"] == "guide":
                row = tile["r"][mouth["row"]]
                end = 1 + 3 * mouth["end"]
                far = np.hypot(row[end], row[end + 2]) >= 695
                result["distantGuides" if far else "limitedGuides"] += 1
            else:
                result["modeledEntrances"] += 1
            if mouth.get("through"):
                result["throughEnds"] += 1
            if mouth.get("gallery"):
                result["galleries"] += 1
            if mouth.get("bank"):
                result["banks"] += 1
    return dict(result)


def source_report(api, output, codes):
    """路口追溯只在有原始 OSM 数据的构建阶段生成，日常验收无需下载地图。"""
    file_name = output.parent / "lift" / "terminals.json"
    if not file_name.exists():
        return
    records = read(file_name)
    if set(map(int, records)) != set(codes):
        raise ValueError("缺少逐站的 OSM 路端调查")
    totals = Counter()
    additions = []
    for key, survey in records.items():
        totals.update({k: survey[k] for k in ("local", "tunnels", "border", "access", "segments")})
        if not survey["segments"]:
            continue
        if survey["connected"]["access"]:
            raise ValueError(f"{key} 仍有未接回的道路")
        n = int(key)
        station = read(api / "places" / f"{n}.gz")
        rows = sum(len(t.get("stationAccess", {})) for t in station["tiles"].values())
        additions.append(dict(point=n, station=codes[n], gravel=rows, **survey))
    totals["meters"] = round(sum(s["meters"] for s in additions), 2)
    totals["gravel"] = sum(s["gravel"] for s in additions)
    report = dict(sites=len(codes), totals=totals, additions=additions, stations=records)
    emit(output, "station-terminals", report)


def main():
    parser = ArgumentParser()
    parser.add_argument("api", type=Path)
    parser.add_argument("verified", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    checked = read(args.verified / "stations.json")
    codes = stations(args.api)
    if set(codes) != set(map(int, checked)) or len(codes) != 226:
        raise ValueError("缺少露天站区")
    source_report(args.api, args.output, codes)
    records = []
    totals = Counter()
    maxima = Counter()
    failures = []
    for n in sorted(codes):
        data = checked[str(n)]
        site = read(args.api / "places" / f"{n}.gz")
        if data["station"] != codes[n] or not data["railObjects"] or "scenery" not in data:
            raise ValueError(f"{n} 未完整检测车道、轨道及街边物件")
        counts, peak = grades(site)
        counts.update(structures(site))
        if n in (461, 462, 463):
            if (
                counts["boreSegments"] != 64
                or counts.get("galleries") != 1
                or counts.get("throughEnds") != 2
            ):
                raise AssertionError(f"{n} 河口双幅公路没有完整接通")
        for field in (
            "lines",
            "intervals",
            "roadJoints",
            "roadFaces",
            "crossings",
            "interruptions",
            "edgeFaces",
            "wallFaces",
            "wallPairs",
            "wallConflicts",
            "edgeConflicts",
            "objects",
            "intrusions",
            "railObjects",
            "railConflicts",
            "outsideSurfaces",
            "streetObjects",
            "streetConflicts",
            "sceneryConflicts",
            "steepSections",
        ):
            counts[field] = data[field]
        counts.update(
            frontagePieces=data["scenery"]["lots"].get("pieces", 0),
            checkedTrees=data["scenery"]["trees"]["checked"],
            clippedAtBorder=len(data["endsAtMapBorder"]),
        )
        for field in ("maximumGap", "maximumStep", "maximumJointStep", "surfacePeak"):
            peak[field] = data[field]
        walking = data["walking"]
        if walking:
            counts.update(
                walkSegments=walking["segments"],
                walkIntervals=walking["pieces"],
                walkFaces=walking["surfaceFaces"],
            )
            peak.update(zip(["walkGap", "walkStep", "walkGrade"], walking["maximum"]))
        tram = data["trams"]
        if tram:
            counts.update(
                tramSegments=tram["segments"],
                tramIntervals=tram["pieces"],
                tramFaces=tram["deckFaces"],
            )
            peak.update(zip(["tramGap", "tramStep", "tramGrade"], tram["maximum"]))
        issues = sum(
            counts[k]
            for k in [
                "crossings",
                "interruptions",
                "edgeConflicts",
                "intrusions",
                "railConflicts",
                "streetConflicts",
                "sceneryConflicts",
                "steepSections",
                "gradeOver20",
                "crossfallOver20",
            ]
        )
        if issues:
            failures.append((n, issues))
        totals.update(counts)
        for key, v in peak.items():
            maxima[key] = max(maxima[key], v)
        records.append(
            dict(
                point=n,
                station=codes[n],
                lines=[p["line"] for p in [site["rail"], *site.get("connections", [])]],
                counts=counts,
                maxima=peak,
            )
        )
    if failures:
        raise ArithmeticError(f"尚有断面未通过 {failures}")
    entries = sum(
        totals[k]
        for k in (
            "modeledEntrances",
            "customEntrances",
            "sharedEntrances",
            "limitedGuides",
            "distantGuides",
        )
    )
    if (
        entries != 434
        or totals["tramViews"] != 36
        or totals["throughEnds"] != 2 + 2 * totals["galleries"]
    ):
        raise AssertionError("站区洞门或电车路段未装齐")
    if totals["galleries"] != 3 or totals["boreSegments"] != 192:
        raise AssertionError("双幅通道路段或两侧门楣数量有误")
    if totals["limitedGuides"] or totals["distantGuides"] != 99:
        raise AssertionError("站区非渐隐范围内有公路洞口缺失")
    emit(
        args.output,
        "station-network",
        dict(sites=len(records), totals=totals, maxima=maxima, stations=records),
    )
    with (args.output / "station-network.csv").open(
        "w", encoding="utf-8-sig", newline=""
    ) as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(
            [
                "站区",
                "线路",
                "站名",
                "车行路段含渐隐区",
                "测点",
                "最大纵坡(%)",
                "最大横坡(%)",
                "实绘断面线",
                "公共节点",
                "路口最大错台(mm)",
                "最大缺口(mm)",
                "最大错台(mm)",
                "桥面分组",
                "实体洞门",
                "共用洞门的另一幅路",
                "贯通洞内路段",
                "进洞接坡调整段",
                "停车场",
                "球场",
                "路端接道",
                "进洞标线",
                "远景导向",
                "街角退让",
                "接往站门",
                "接往楼前",
                "接往原步道",
                "停车标志",
                "尽端标志",
                "施工提示",
                "实体侵入",
                "轮迹超限区段",
            ]
        )
        for row in records:
            c, m = row["counts"], row["maxima"]
            writer.writerow(
                [
                    row["point"],
                    "/".join(row["lines"]),
                    row["station"],
                    c["sampledSegments"],
                    c["observations"],
                    round(m["grade"] * 100, 4),
                    round(m["crossfall"] * 100, 4),
                    c["lines"],
                    c["roadJoints"],
                    round(m["maximumJointStep"] * 1000, 3),
                    round(m["maximumGap"] * 1000, 3),
                    round(m["maximumStep"] * 1000, 3),
                    c.get("bridgeGroups", 0),
                    c.get("modeledEntrances", 0) + c.get("customEntrances", 0),
                    c.get("sharedEntrances", 0),
                    c["boreSegments"],
                    c["approachSegments"],
                    c.get("parkingAreas", 0),
                    c.get("sportsAreas", 0),
                    c.get("destinationPaths", 0),
                    c.get("limitedGuides", 0),
                    c.get("distantGuides", 0),
                    c["frontageAdjustments"],
                    c.get("stationPaths", 0),
                    c.get("doorPaths", 0),
                    c.get("walkLinks", 0),
                    c.get("parkingSigns", 0),
                    c.get("deadEndSigns", 0),
                    c.get("constructionSigns", 0),
                    c["intrusions"]
                    + c["streetConflicts"]
                    + c["railConflicts"]
                    + c["sceneryConflicts"],
                    c["steepSections"],
                ]
            )
    print("露天站区实绘复核", len(records), dict(totals), dict(maxima))


if __name__ == "__main__":
    main()
