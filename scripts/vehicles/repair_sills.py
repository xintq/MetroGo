"""对三张实车正面贴图局部去除前窗下方的静态雨刷和投影。

uv run --no-project --python 3.12 --with numpy --with scipy --with opencv-python-headless \\
    python scripts/vehicles/repair_sills.py 临时副本目录 空输出目录

输入文件为 sy1.webp、dl5.webp、cq6.webp。坐标对应未经缩放的工作副本。
"""

import argparse
from pathlib import Path

import cv2
import numpy as np
from scipy.interpolate import PchipInterpolator, RBFInterpolator


BYTE_LIMIT = 199_000


def ramp(values, low, high):
    fraction = np.clip((values - low) / (high - low), 0, 1)
    return fraction**2 * (3 - 2 * fraction)


def footprint(x, y, *polygons):
    """以遮挡物的实际外形计算向外羽化的距离，独立处理每个细长投影。"""
    outside = np.ones(x.shape, np.uint8)
    for polygon in polygons:
        points = np.array(polygon, np.int32) - [x.min(), y.min()]
        cv2.fillPoly(outside, [points.astype(np.int32)], 0)
    return cv2.distanceTransform(outside, cv2.DIST_L2, cv2.DIST_MASK_PRECISE)


def section(photo, x, offset, curve, left, right):
    """沿已知曲线校平邻接的有效漆面，再从左右截面内插被雨刷遮挡的窄带。"""
    first, last = int(offset.min()) - 1, int(offset.max()) + 2
    heights = np.arange(first, last)
    profiles = []
    for columns in (left, right):
        sample_x, sample_y = np.meshgrid(columns, heights)
        sample_y = sample_y + curve(sample_x)
        colors = cv2.remap(
            photo, sample_x.astype(np.float32), sample_y.astype(np.float32), cv2.INTER_CUBIC,
        )
        profile = np.median(colors, axis=1)
        profiles.append(PchipInterpolator(heights, profile, axis=0)(offset))
    weight = np.clip((x - np.mean(left)) / (np.mean(right) - np.mean(left)), 0, 1)
    return profiles[0] + (profiles[1] - profiles[0]) * weight[..., None]


def fill_paint(photo, x, y, valid, smoothness=10):
    """从干净的漆面采样，用带平滑项的薄板样条延续原来的二维光照梯度。"""
    grid = valid & (x % 5 == 0) & (y % 5 == 0)
    colors = cv2.GaussianBlur(photo, (0, 0), 1.6)[y[grid], x[grid]]
    points = np.column_stack((x[grid], y[grid])) / 5
    surface = RBFInterpolator(points, colors, smoothing=smoothness)
    # 大尺度亮度以 3 像素步长求值，按原坐标双三次采样，保留窗沿的亚像素位置。
    sample_x = np.arange(x.min() - 3, x.max() + 7, 3)
    sample_y = np.arange(y.min() - 3, y.max() + 7, 3)
    coords = np.stack(np.meshgrid(sample_x, sample_y), axis=-1)
    colors = surface(coords.reshape(-1, 2) / 5)
    return cv2.remap(
        colors.reshape(coords.shape[:2] + (3,)),
        ((x - sample_x[0]) / 3).astype(np.float32),
        ((y - sample_y[0]) / 3).astype(np.float32),
        cv2.INTER_CUBIC,
    )


def finish(photo, x, y, paint, opacity, shift):
    """从邻近未遮挡的车漆提取细颗粒，只把高频分量带回填补区。"""
    source = photo[y, x + shift]
    detail = source - cv2.GaussianBlur(source, (0, 0), 1.45)
    contrast = cv2.GaussianBlur(np.abs(detail).mean(axis=-1), (0, 0), 2)
    patch = paint + np.clip(detail, -4, 4) * (1 - ramp(contrast, 2, 5))[..., None]
    result = photo.copy()
    result[y, x] += (patch - photo[y, x]) * opacity[..., None]
    return np.clip(result, 0, 255).round().astype(np.uint8)


def restore_sy1(photo):
    y, x = np.mgrid[565:814, 241:493]
    trim = PchipInterpolator(
        [239, 251, 263, 275, 279, 335, 343, 355, 367, 387, 405, 451, 480],
        [580.7, 583.5, 585.5, 587.9, 588.7, 597.6, 599.2, 601.2, 602.2, 604.6,
         605.8, 608.4, 610.0],
    )
    below = y - trim(x)
    arm = [
        (271, 573), (329, 580), (344, 601), (340, 610), (355, 630), (369, 650),
        (386, 670), (405, 690), (418, 710), (432, 730), (442, 749), (446, 760),
        (446, 786), (436, 786), (414, 775), (393, 751), (373, 727), (358, 706),
        (346, 682), (330, 661), (315, 638), (298, 615), (278, 593),
    ]
    shadow = [
        (299, 661), (307, 665), (336, 706), (342, 695), (336, 672),
        (344, 671), (361, 728), (350, 739), (325, 708),
    ]
    distance = footprint(x, y, arm, shadow)
    # 雨刷右侧有一枚独立的发亮紧固件，防止亮斑进入插值或被擦除。
    stud = np.hypot((x - 385) / 9.4, (y - 661.6) / 6.7)
    # 白标的左端和邻近底影不作为样条控制点，也不涂改白色横杠。
    valid = (distance > 8) & (below > 13) & (stud > 2.0) & ((x < 434) | (y < 721))
    paint = fill_paint(photo, x, y, valid)
    edge = section(
        photo, x, np.clip(below, -16, 23), trim, np.arange(246, 275), np.arange(352, 372),
    )
    paint = edge + (paint - edge) * ramp(below, 9, 22)[..., None]
    opacity = (1 - ramp(distance, 1, 8)) * ramp(below, -16, -7)
    opacity *= ramp(stud, 1, 1.34)
    opacity[(x >= 445) & (y >= 732)] = 0
    return finish(photo, x, y, paint, opacity, -91)


def restore_dl5(photo):
    y, x = np.mgrid[503:637, 395:612]
    trim = PchipInterpolator(
        [406, 418, 430, 442, 454, 510, 550, 567, 580, 600],
        [542.6, 542.7, 543.4, 543.4, 542.5, 541.6, 541.3, 541.1, 540.5, 540.4],
    )
    below = y - trim(x)
    arm = [
        (445, 513), (480, 513), (512, 544), (538, 568), (545, 583), (540, 594),
        (531, 600), (517, 602), (505, 594), (490, 595), (479, 583), (470, 552),
        (458, 540),
    ]
    # 灰色压条下缘比雨刷本身的投影更宽，按完整的弧线校正连接处。
    lip = [(501, 538), (539, 537), (540, 546), (513, 547)]
    distance = footprint(x, y, arm, lip)
    # 保留蓝色发光圆标外围的照度变化。下方样本包含原片的自然晕光。
    valid = (distance > 8) & (below > 13)
    paint = fill_paint(photo, x, y, valid, smoothness=18)
    edge = section(
        photo, x, np.clip(below, -31, 24), trim, np.arange(420, 449), np.arange(550, 570),
    )
    paint = edge + (paint - edge) * ramp(below, 8, 21)[..., None]
    opacity = (1 - ramp(distance, 1, 9)) * ramp(y, 511, 516)
    return finish(photo, x, y, paint, opacity, -82)


def restore_cq6(photo):
    y, x = np.mgrid[587:731, 237:456]
    trim = PchipInterpolator(
        [235, 259, 283, 307, 323, 355, 387, 403, 435, 451],
        [606.6, 608.1, 609.4, 610.7, 611.5, 613.0, 614.1, 614.5, 615.2, 615.3],
    )
    below = y - trim(x)
    arm = [
        (331, 595), (387, 597), (388, 620), (372, 641), (364, 659), (359, 678),
        (350, 685), (327, 677), (308, 679), (282, 674), (270, 669), (270, 661),
        (284, 651), (307, 628),
    ]
    shadow = [(318, 655), (358, 662), (384, 701), (377, 707), (348, 685), (323, 677)]
    distance = footprint(x, y, arm, shadow)

    # 原片粉漆上有一条横跨雨刷两侧的斜向光照分界，需单独沿其斜率延续。
    def transition(column):
        return 499 + 0.61 * column

    diagonal = y - transition(x)
    valid = (distance > 9) & (below > 8) & (diagonal < -14) & (y < 680)
    paint = fill_paint(photo, x, y, valid, smoothness=18)
    band = section(
        photo, x, np.clip(diagonal, -15, 20), transition, np.arange(237, 261), np.arange(322, 360),
    )
    paint += (band - paint) * ramp(diagonal, -39, -14)[..., None]
    edge = section(
        photo, x, np.clip(below, -15, 18), trim, np.arange(301, 322), np.arange(391, 404),
    )
    paint += (edge - paint) * (1 - ramp(below, 3, 15))[..., None]
    opacity = (1 - ramp(distance, 2, 11)) * ramp(below, -15, -7)
    # 在白色椭圆标底影之前停止修补，避免改动标识和下方编号。
    opacity *= 1 - ramp(y, 680, 689) * ramp(x, 358, 369)
    return finish(photo, x, y, paint, opacity, 160)


VEHICLES = {
    "sy1": ((987, 1050), restore_sy1),
    "dl5": ((1029, 1095), restore_dl5),
    "cq6": ((970, 1024), restore_cq6),
}


def read_photo(source, size):
    if source.stat().st_size > 200_000:
        raise ValueError(f"{source.name} 需要先准备小于 200 KB 的工作副本")
    photo = cv2.imread(str(source), cv2.IMREAD_COLOR)
    if photo is None or photo.shape[1::-1] != size:
        raise ValueError(f"{source.name} 的尺寸应为 {size[0]}×{size[1]}")
    return photo


def save_webp(pixels, output):
    for quality in range(100, 79, -1):
        success, encoded = cv2.imencode(".webp", pixels, [cv2.IMWRITE_WEBP_QUALITY, quality])
        if success and encoded.size < BYTE_LIMIT:
            with output.open("xb") as target:
                target.write(encoded.tobytes())
            print(f"{output.name} {pixels.shape[1]}×{pixels.shape[0]} {encoded.size} 字节 质量 {quality}")
            return
    raise ValueError(f"{output.name} 无法在保留清晰度的前提下压缩至 {BYTE_LIMIT} 字节以内")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="三张实车贴图的临时工作副本目录")
    parser.add_argument("destination", type=Path, help="已存在的空输出目录")
    args = parser.parse_args()
    if not args.destination.is_dir() or any(args.destination.iterdir()):
        parser.error("输出目录必须存在且为空")
    for code, (size, restore) in VEHICLES.items():
        photo = read_photo(args.source / f"{code}.webp", size)
        pixels = restore(photo.astype(np.float32))
        save_webp(pixels, args.destination / f"{code}-front.webp")


if __name__ == "__main__":
    main()
