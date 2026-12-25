"""对比两档铺装的每个单精度位置，独立复核低画质侧墙、防撞栏与立柱。"""

from argparse import ArgumentParser
from collections import Counter
from pathlib import Path

import numpy as np
import orjson

from bore_checks import exterior_clearance
from rendered import Rendered, models
from verify import columns, edges


def check_line(high, low, source, line):
    name = line + ".rendered"
    count = 0
    for primary, simple in zip(models(high / name), models(low / name), strict=True):
        if primary[:2] != simple[:2] or not np.array_equal(primary[2], simple[2]):
            raise ValueError(f"{line} 第 {primary[1]} 个地块在切换画质后路面位置不同")
        count += len(simple[2])
    if not count:
        raise ValueError(f"{line} 未导出有效的路面")
    model = Rendered(low / name)
    sides = edges(low / name, model)
    supports = columns(low / name, model)
    track = exterior_clearance(low / name, source / (line + ".corridor"))
    failures = (
        sides["intrusions"]
        + sides["wallConflicts"]
        + supports["piers"]
        + supports["fixtures"]
        + track["conflicts"]
    )
    result = dict(
        triangles=count,
        sides=sides["faces"],
        horizontal=sides["pairs"],
        wallPairs=sides["wallPairs"],
        columns=supports["count"],
        trackTests=track["tested"],
        intrusions=sides["intrusions"],
        wallConflicts=sides["wallConflicts"],
        postConflicts=supports["piers"] + supports["fixtures"],
        trackConflicts=track["conflicts"],
        failures=int(failures),
    )
    if failures:
        print(
            line,
            sides["samples"][:2],
            sides["wallSamples"][:2],
            supports["samples"][:2],
            flush=True,
        )
    return result


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("reference", type=Path)
    parser.add_argument("low", type=Path)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    records = {}
    total = Counter()
    reference = args.reference / "drawn"
    files = sorted(args.low.glob("*.rendered"))
    if not files or {file.name for file in files} != {
        file.name for file in reference.glob("*.rendered")
    }:
        raise ValueError("高低画质导出的线路清单不同或为空")
    for file in files:
        key = file.stem
        record = check_line(reference, args.low, args.reference / "source", key)
        total.update(record)
        records[key] = record
        print(key, record["triangles"], "片铺装相同，低画质干涉", record["failures"], flush=True)
    result = dict(lines=len(records), totals=dict(total), records=records)
    with args.report.open("xb") as stream:
        stream.write(
            orjson.dumps(result, option=orjson.OPT_INDENT_2 | orjson.OPT_SERIALIZE_NUMPY) + b"\n"
        )
    if total["failures"]:
        raise ValueError("发现低画质道路干涉")
