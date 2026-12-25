"""从补路前的只读归档提取行车图，按清单验证，避免把已经延伸的街道再次接长。"""

from argparse import ArgumentParser
from hashlib import file_digest
from pathlib import Path
from shutil import copyfileobj
from tarfile import open as open_tar
import re
import sys

from survey import read


def original_scenes(archive, output):
    catalog = read(Path(__file__).with_name("fringe-routes.json"))
    checks = read(archive.with_suffix(".json"))
    entries = {f"public/api/scenes/{line}.gz" for line in catalog}
    if not entries.issubset(checks):
        raise ValueError("补图前的场景清单不完整")
    output.mkdir()
    with open_tar(archive, "r:") as original:
        for key in sorted(entries):
            member = original.getmember(key)
            if not member.isfile():
                raise ValueError(f"{key} 不是普通文件")
            target = output / Path(key).name
            with original.extractfile(member) as source, target.open("xb") as dest:
                copyfileobj(source, dest)
            with target.open("rb") as stream:
                if file_digest(stream, "sha256").hexdigest() != checks[key]:
                    raise ValueError(f"原始行车图校验失败 {key}")
    print("已验证", len(entries), "幅补图前行车图", flush=True)


def terrain(stream, output):
    output.mkdir()
    names = []
    with open_tar(fileobj=stream, mode="r|") as archive:
        for member in archive:
            if not re.fullmatch(r"dem/[0-9]{2}_[0-9]{3}\.tif", member.name):
                continue
            if not member.isfile():
                raise ValueError(f"{member.name} 高程条目无效")
            target = output / Path(member.name).name
            with archive.extractfile(member) as source, target.open("xb") as dest:
                copyfileobj(source, dest)
            names.append(target.name)
    if not names:
        raise ValueError("地理归档中未找到 GLO-30 高程")
    print("已提取", len(names), "幅 GLO-30 高程", flush=True)


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("archive", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    original_scenes(args.archive, args.out / "original" / "scenes")
    terrain(sys.stdin.buffer, args.out / "dem")
