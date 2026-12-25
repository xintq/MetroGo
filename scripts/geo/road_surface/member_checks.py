"""检查道路上方 4.2 米空间内的站房、轨道结构与真实隧道拱面。"""

from argparse import ArgumentParser
from pathlib import Path

import numpy as np
import orjson

from sources import read
from rendered import Rendered, intersect, models
from solids import instances
from surfaces import oriented


def lining_conflicts(file, paving):
    rows = []
    sections = []
    total = 0

    def inspect():
        faces = np.vstack(rows).astype(float)
        batches = np.concatenate(sections)
        active = np.flatnonzero(oriented(faces) > 1.0e-8)
        i, j, area, low, high = intersect(faces[active], paving)
        # 这里的高差为沥青减洞壁。上跨道路须在拱外，下穿道路须在拱壳以下。
        bad = (low < -0.045) & (high > -4.2) & (area > 0.00008)
        return [
            [
                int(batches[active[i[k]]]),
                int(j[k]),
                round(float(-high[k]), 4),
                round(float(-low[k]), 4),
                round(float(area[k]), 5),
            ]
            for k in np.flatnonzero(bad)
        ]

    failures = []
    for _, section, faces in models(file, (1,)):
        rows.append(faces)
        sections.append(np.full(len(faces), section))
        total += len(faces)
        if len(rows) == 16:
            failures.extend(inspect())
            rows.clear()
            sections.clear()
    if rows:
        failures.extend(inspect())
    return total, failures


def track_members(drawn, name):
    info = read(drawn / (name + ".members.json"))
    file = drawn / (name + ".members")
    paving = Rendered(drawn / (name + ".rendered"))
    stats = info["stats"]
    if stats["id"] != name or len(paving.faces) != stats["faces"]:
        raise ValueError(f"{name} 路面和轨旁结构并非同一次导出")
    obstacles = []
    compared = 0
    for kind in (2, 3, 4):
        count, issues = instances(file, paving, kind, 4.2)
        compared += count
        obstacles.extend(issues)
    if compared != stats["near"]:
        raise ValueError(f"{name} 铁路实体数量不一致")
    count, contacts = lining_conflicts(file, paving)
    samples = [
        dict(**info["catalog"][index], face=face, low=low, high=high, area=area, bounds=box)
        for index, face, low, high, area, *box in (obstacles[:16] + contacts[:16])
    ]
    return dict(
        **stats, lining=count, conflicts=len(obstacles), crossings=len(contacts), samples=samples
    )


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("drawn", type=Path)
    parser.add_argument("reports", type=Path)
    parser.add_argument("lines", nargs="*")
    args = parser.parse_args()
    args.reports.mkdir(exist_ok=True, parents=True)
    total = 0
    selected = args.lines or sorted(f.name.split(".")[0] for f in args.drawn.glob("*.members.json"))
    for line in selected:
        if line in ("dl201", "dl202"):
            continue
        result = track_members(args.drawn, line)
        total += result["conflicts"] + result["crossings"]
        (args.reports / (line + ".json")).write_bytes(orjson.dumps(result))
        print(line, "实体干涉", result["conflicts"], "洞壁干涉", result["crossings"], flush=True)
    if total:
        raise SystemExit(f"发现 {total} 处轨旁净空问题，详见 {args.reports}")
