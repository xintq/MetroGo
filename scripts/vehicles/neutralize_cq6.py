"""校正重庆地铁 6 号线去雨刷工作副本上的斜向反光和车号周围的阴影。

uv run --no-project --python 3.12 --with numpy --with scipy --with opencv-python-headless \\
    python scripts/vehicles/neutralize_cq6.py source.webp result.webp
"""

import argparse
from pathlib import Path

import cv2
import numpy as np
from scipy.interpolate import PchipInterpolator

from repair_sills import fill_paint, ramp, read_photo, save_webp


def markings(x, y, red, green):
    """保留椭圆内部的双色图案，并利用绿色通道和红绿差识别浅色笔画。"""
    # 由白环外缘拟合椭圆，长轴向右下倾斜约 0.21°。
    center_y = 716.5 + 0.0037 * (x - 483)
    radius = np.hypot((x - 483) / 113.9, (y - center_y) / 27.9)
    emblem = 1 - ramp(radius, 1, 1.045)

    # 车号左侧受暗影影响，白字边缘较暗，但红绿差仍明显小于粉漆。
    pale = 1 - ramp(red - green, 15, 60)
    strokes = ramp(green, 94 - 24 * pale, 112)
    rim = 1 - ramp(radius, 1.025, 1.06)
    number = (x >= 372) & (x <= 594) & (y <= 794)
    label = np.maximum(rim, number * ramp(y, 746, 750))
    return np.maximum(emblem, strokes * label)


def neutralize(photo):
    y, x = np.mgrid[590:844, 134:610]
    sill = PchipInterpolator(
        [135, 175, 215, 235, 259, 283, 307, 323, 355, 387, 403, 435, 451, 470, 610],
        [599.2, 602.4, 605.3, 606.6, 608.1, 609.4, 610.7, 611.5, 613, 614.1,
         614.5, 615.2, 615.3, 615.5, 613],
    )
    below = y - sill(x)

    # 用两片光影以外的同色漆面共同拟合明暗变化。左下方避开车灯和格栅，
    # 右侧仅从门缝左边取样，防止把另一块面板的颜色带入车号下方。
    left = (x <= 352) & (y > 0.61 * x + 517) & (y < np.where(x < 246, 0.82 * x + 517, 788))
    top = (x >= 452) & (y <= 674)
    right = (x == 605) & (y >= 749)
    bottom = (y >= 812) & (x > 280)
    samples = (below > 8) & (left | top | right | bottom)
    pixels = photo.astype(np.float32)
    paint = fill_paint(pixels, x, y, samples, smoothness=55)

    # 只保留原位的细小漆纹。强明暗边界的高频分量会留下斜线残影，需压低。
    original = pixels[y, x]
    detail = original - cv2.GaussianBlur(original, (0, 0), 1.35)
    contrast = cv2.GaussianBlur(np.abs(detail).mean(axis=-1), (0, 0), 2)
    paint += np.clip(detail, -3, 3) * (1 - ramp(contrast, 1.3, 3))[..., None]

    _, green, red = cv2.split(original)
    under_window = ramp(below, 0, 2.2)
    above_lamp = 1 - ramp(y - 0.75 * x, 515, 540)
    opacity = under_window * np.maximum(above_lamp, ramp(x, 296, 356))
    opacity *= ramp(x, 148, 171) * (1 - ramp(x, 599, 607))
    opacity *= 1 - ramp(x, 413, 472) * (1 - ramp(y, 650, 683))
    opacity *= 1 - ramp(y, 809, 835)
    opacity *= 1 - markings(x, y, red, green)

    pixels[y, x] += (paint - original) * opacity[..., None]
    return np.clip(pixels, 0, 255).round().astype(np.uint8)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="去除原雨刷的 970×1024 工作副本")
    parser.add_argument("destination", type=Path, help="新建的 WebP 文件")
    args = parser.parse_args()
    if args.destination.suffix.lower() != ".webp" or args.destination.exists():
        parser.error("请指定尚不存在的 .webp 输出文件")
    photo = read_photo(args.source, (970, 1024))
    save_webp(neutralize(photo), args.destination)


if __name__ == "__main__":
    main()
