"""核对外围地块的边墙、护栏和桥底与完整近景路面的净空。"""

from argparse import ArgumentParser
from pathlib import Path

import orjson

from rendered import Rendered
from verify import edges


def main():
    parser = ArgumentParser()
    parser.add_argument("drawn", type=Path)
    parser.add_argument("outer", type=Path)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    lines = sorted(args.drawn.glob("*.rendered"))
    if not lines or {file.name for file in lines} != {
        file.name for file in args.outer.glob("*.rendered")
    }:
        raise ValueError("远近景实绘文件的线路清单不同或为空")
    records = {}
    for file in lines:
        result = edges(args.outer / file.name, Rendered(file))
        if not result["faces"]:
            raise ValueError(file.stem + " 未读到竖向封边")
        records[file.stem] = result
        print(
            file.stem,
            result["faces"],
            "个侧面与桥板，侵入车道",
            result["wallConflicts"],
            "处，水平交叠",
            result["intrusions"],
            "处",
            flush=True,
        )
    fields = ("faces", "pairs", "intrusions", "wallPairs", "wallConflicts")
    totals = {key: sum(record[key] for record in records.values()) for key in fields}
    print(totals)
    report = dict(lines=len(records), **totals, records=records)
    with args.report.open("xb") as stream:
        stream.write(orjson.dumps(report, option=orjson.OPT_INDENT_2) + b"\n")
    if totals["wallConflicts"] or totals["intrusions"]:
        raise SystemExit("存在远景构件侵入车道，请查看报告中的路面编号与墙面编号")


if __name__ == "__main__":
    main()
