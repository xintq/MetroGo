"""用实绘路口最远顶点检查行驶中的地块切换。只模拟已进入露天区间后的稳定行车。"""

from argparse import ArgumentParser
from pathlib import Path

import numpy as np
import orjson

from rendered import models
from streets import norm
from survey import read

# 与 Horizon.update 一致。当前地块多保留 140 米，每次绘图最多补一个地块。
RADII = {"low": 725.0, "high": 1060.0}
HOLD = 140.0
REFRESH = 64.0
# 按车道最远车流半径统一要求两档画质，低画质本身只显示 172 米内的车辆。
NEAR = 380.0


def geometry(filename, tiles):
    coordinates = np.array([tile["c"] for tile in tiles.values()]).reshape(-1, 4, 2)
    lo, hi = coordinates.min(axis=1), coordinates.max(axis=1)
    margin = np.zeros(len(tiles))
    occupied = np.zeros(len(tiles), bool)
    for _, index, faces in models(filename):
        xz = faces.reshape(-1, 3)[:, [0, 2]]
        extension = norm(np.maximum(0, np.maximum(lo[index] - xz, xz - hi[index])))
        margin[index] = max(margin[index], extension.max(initial=0.0))
        occupied[index] = True
    return lo, hi, margin, occupied, coordinates[:, [0, 3]].mean(axis=1)


def sections(rows):
    # bounds 每两米导出正反向可见轨道。隧道留空，进入下一段时从预加载完成的状态开始。
    delta = np.diff(rows[:, 4])
    breaks = (np.abs(delta) > 2.01) | (np.abs(delta) < 1.99)
    breaks[1:] |= delta[1:] * delta[:-1] < 0
    for part in np.split(rows, np.flatnonzero(breaks) + 1):
        ids = np.unique(np.r_[np.arange(0, len(part), 7), len(part) - 1])
        yield part[ids][:, [0, 2]]


def run(bounds, data, radius):
    lo, hi, margin, occupied, centers = data
    checks = frames = added = removed = faults = segments = 0
    closest = np.inf
    for piece in sections(bounds):
        if not len(piece):
            continue
        segments += 1
        gaps = np.maximum(0, np.maximum(lo - piece[:, None], piece[:, None] - hi))
        gap = np.linalg.norm(gaps, axis=2)
        loaded = gap[0] < radius
        previous = piece[0]
        pending = []
        available = np.empty_like(gap, dtype=bool)
        for k, point in enumerate(piece):
            displacement = point - previous
            if displacement @ displacement > REFRESH**2:
                previous = point
                active = gap[k] < radius + HOLD * loaded
                removed += int(np.sum(loaded & ~active))
                loaded &= active
                missing = np.flatnonzero(active & ~loaded)
                order = np.lexsort((norm(centers[missing] - point), gap[k, missing]))
                pending = missing[order].tolist()
            if pending:
                loaded[pending.pop(0)] = True
                added += 1
            available[k] = loaded
        # 用地块包围盒和路面伸出量估算最近可能的缺口，比只测地块中心更保守。
        limit = gap - margin
        wanted = occupied & (limit < NEAR)
        faults += int(np.sum(wanted & ~available))
        frames += len(piece)
        checks += int(wanted.sum())
        closest = min(closest, float(limit[occupied & ~available].min(initial=np.inf)))
    return dict(
        sections=segments,
        positions=frames,
        checks=checks,
        loaded=added,
        removed=removed,
        missing=faults,
        nearestUnloaded=round(closest, 3) if np.isfinite(closest) else None,
    )


def main():
    parser = ArgumentParser()
    parser.add_argument("api", type=Path)
    parser.add_argument("source", type=Path)
    parser.add_argument("drawn", type=Path)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    records = []
    for filename in sorted((args.api / "scenes").glob("*.gz")):
        line = filename.stem
        tiles = read(filename)["tiles"]
        limits = geometry(args.drawn / (line + ".rendered"), tiles)
        refs = read(args.source / (line + ".bounds.gz"))
        bounds = np.asarray(refs["rails"]) * 0.001
        row = dict(line=line, tiles=len(tiles), overhang=round(float(limits[2].max()), 3))
        for mode, radius in RADII.items():
            row[mode] = run(bounds, limits, radius)
        records.append(row)
        print(line, row["overhang"], row["low"]["missing"], row["high"]["missing"], flush=True)
    stats = dict(
        lines=len(records),
        tiles=sum(row["tiles"] for row in records),
        maxOverhang=max(row["overhang"] for row in records),
        stepMeters=14,
        nearMeters=NEAR,
    )
    for mode in RADII:
        stats[mode] = {
            key: sum(row[mode][key] for row in records)
            for key in ("sections", "positions", "checks", "loaded", "removed", "missing")
        }
        stats[mode]["nearestUnloaded"] = min(
            row[mode]["nearestUnloaded"]
            for row in records
            if row[mode]["nearestUnloaded"] is not None
        )
    with args.report.open("xb") as file:
        file.write(orjson.dumps(dict(**stats, records=records), option=orjson.OPT_INDENT_2) + b"\n")
    print(stats)
    if any(stats[mode]["missing"] for mode in RADII):
        raise AssertionError("有地块在近景道路离开视野前已被移除")


if __name__ == "__main__":
    main()
