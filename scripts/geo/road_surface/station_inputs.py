"""只把预先备份的站区图复制进独立重建目录。历史包和日常运行目录不做写入。"""

from argparse import ArgumentParser
from pathlib import Path
import shutil
import tarfile

from survey import read
from station_build import stations


def main():
    parser = ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("api", type=Path)
    args = parser.parse_args()
    target = args.api / "places"
    if args.source.resolve() == target.resolve() or target.is_symlink():
        raise ValueError("站区图需要独立的副本")
    wanted = {str(n) + ".gz" for n in stations(args.api)}
    if args.source.is_file():
        with tarfile.open(args.source, "r:*") as archive:
            for name in sorted(wanted):
                member = archive.getmember("public/api/places/" + name)
                if not member.isfile() or member.size > 16 * 1024 * 1024:
                    raise ValueError(f"{name} 不符合原站区图格式")
                with archive.extractfile(member) as original:
                    (target / name).write_bytes(original.read())
    else:
        for name in sorted(wanted):
            shutil.copyfile(args.source / name, target / name)
    for name in wanted:
        site = read(target / name)
        for tile in site["tiles"].values():
            if any(
                k in tile
                for k in [
                    "stationPaving",
                    "stationApproaches",
                    "stationBores",
                    "stationTies",
                    "stationPassages",
                    "stationTrams",
                    "streetSites",
                ]
            ):
                raise ValueError(f"{name} 不是未处理的原始站区图")
    print("已读取未处理的站区图", len(wanted))


if __name__ == "__main__":
    main()
