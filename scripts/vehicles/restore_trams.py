"""从归档的 PNG 修复图重建大连有轨电车贴图。"""

import argparse
import tempfile
from pathlib import Path

import cv2


LIMIT = 199_000

# 返回图裁剪原点、宽高，以及为排除灰色边界污染而沿纹理外推的像素数。
# 外推按左、上、右、下的顺序记录，不改变车灯和车号相对坐标。
CROPS = {
    "dl201-front": (109, 0, 805, 1024, 4, 0, 1, 0),
    "dl201-window": (0, 234, 1536, 556, 0, 2, 0, 1),
    "dl201-door": (117, 0, 790, 1536, 2, 0, 2, 0),
    "dl202a-front": (102, 0, 819, 1024, 3, 0, 2, 0),
}


def encode(frame):
    for quality in range(99, 69, -1):
        success, encoded = cv2.imencode(".webp", frame, [cv2.IMWRITE_WEBP_QUALITY, quality])
        if success and len(encoded) <= LIMIT:
            return encoded, quality
    raise ValueError("无法在质量要求内生成所需的 WebP 副本")


def trim(frame, key):
    x, y, width, height, left, top, right, bottom = CROPS[key]
    cut = frame[y + top:y + height - bottom, x + left:x + width - right]
    crop = cv2.copyMakeBorder(cut, top, bottom, left, right, cv2.BORDER_REPLICATE)
    if crop.shape[:2] != (height, width):
        raise ValueError(f"{key} 归档画幅不符合预期")
    return crop


def restore(archive_dir, output_dir, tmp_dir, key):
    source_file = archive_dir / f"{key}.png"
    destination = output_dir / (key.replace("dl202a", "dl202") + ".webp")
    if destination.exists():
        raise FileExistsError(destination)
    raw = cv2.imread(str(source_file))
    if raw is None:
        raise ValueError(f"无效的归档图片 {source_file}")
    processed, initial_quality = encode(raw)
    copy_file = tmp_dir / f"{key}-copy.webp"
    copy_file.write_bytes(processed)
    working_copy = cv2.imread(str(copy_file))
    if cv2.PSNR(raw, working_copy) < 35:
        raise ValueError(f"{key} 压缩副本损失过大")
    cropped = trim(working_copy, key)
    data, quality = encode(cropped)
    with destination.open("xb") as stream:
        stream.write(data)
    print(f"{destination.name}  {len(data)} 字节，副本质量 {initial_quality}，成品质量 {quality}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="PNG 修复图所在目录")
    parser.add_argument("output", type=Path, help="导出 WebP 的目录")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="dl-trams-") as scratch:
        for name in CROPS:
            restore(args.archive, args.output, Path(scratch), name)
