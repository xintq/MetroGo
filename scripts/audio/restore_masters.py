"""校验本机实拍母带，按需要在独立目录恢复制作音轨需要的单声道录音。"""
from pathlib import Path
import argparse
import hashlib
import json
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def digest(source):
    hasher = hashlib.sha256()
    with source.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            hasher.update(chunk)
    return hasher.hexdigest()


def restore(name, original, item, output):
    wav = output / (name + ".wav")
    metadata = output / "captures" if name.startswith("sfx") else output
    info = metadata / (name + ".info.json")
    metadata.mkdir(parents=True, exist_ok=True)
    if wav.exists() or info.exists():
        raise FileExistsError(f"请使用新的输出目录，已有同名文件 {name}")
    with tempfile.TemporaryDirectory(dir=output) as temp:
        dest = Path(temp) / "mono.wav"
        subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-i", str(original),
                        "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(dest)],
                       check=True)
        dest.rename(wav)
    with info.open("x", encoding="utf-8") as handle:
        json.dump({"id":item["video"], "title":item["title"], "uploader":item["author"]},
                  handle, ensure_ascii=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("masters", type=Path, help="RecordingMasters 目录")
    parser.add_argument("--output", type=Path, help="空目录，省略时只校验文件")
    parser.add_argument("--only", nargs="+", help="要校验或解码的录音编号")
    args = parser.parse_args()
    root = args.masters.expanduser().resolve(strict=True)
    index = json.loads((ROOT / "docs/recording-masters.json").read_text())
    source_ids = args.only or list(index)
    if set(source_ids)-set(index):
        raise KeyError(sorted(set(source_ids)-set(index)))
    if args.output:
        args.output = args.output.expanduser().resolve()
        args.output.mkdir(parents=True, exist_ok=True)
    count = 0
    decoded = 0
    for name in source_ids:
        item = index[name]
        original = (root / item["file"]).resolve(strict=True)
        if not original.is_relative_to(root) or digest(original) != item["sha256"]:
            raise ValueError(f"{name} 与归档索引不符")
        count += 1
        if args.output and "/" not in name:
            restore(name, original, item, args.output)
            decoded += 1
    print(f"核对了 {count} 份母带，解码 {decoded} 段录音")


if __name__ == "__main__":
    main()
