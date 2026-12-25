"""将重庆车头实拍与已归档的单张修复 PNG 配准，离线重建游戏贴图。"""

import argparse
import json
import shutil
import tempfile
from pathlib import Path

import cv2
import numpy as np

BYTE_LIMIT = 199_000
WIDTH, HEIGHT = 970, 1024
SIZE = (WIDTH, HEIGHT)

# 左右灯独立匹配。坐标从左上方起算，框由左上、右下两点给出。
# 标注顺序为左侧灯中心、显示屏、车标、车号。
positions = {
    "cq1": (
        [(0.135, 0.77)],
        (0.095, 0.118, 0.387, 0.195),
        (0.379, 0.775, 0.624, 0.83),
        None,
    ),
    "cq2": (
        [(0.159, 0.607)],
        (0.185, 0.132, 0.402, 0.179),
        (0.536, 0.595, 0.716, 0.651),
        (0.543, 0.663, 0.716, 0.703),
    ),
    "cq3": (
        [(0.17, 0.76), (0.11, 0.75)],
        (0.159, 0.141, 0.40, 0.196),
        (0.532, 0.718, 0.715, 0.788),
        (0.539, 0.808, 0.708, 0.865),
    ),
    "cq4": (
        [(0.132, 0.636), (0.197, 0.92)],
        (0.375, 0.151, 0.625, 0.191),
        (0.433, 0.722, 0.564, 0.818),
        (0.395, 0.608, 0.595, 0.655),
    ),
    "cq5": (
        [(0.15, 0.645), (0.211, 0.93)],
        (0.38, 0.155, 0.632, 0.187),
        (0.404, 0.756, 0.593, 0.807),
        (0.395, 0.62, 0.599, 0.668),
    ),
    "cq6": (
        [(0.13, 0.70)],
        (0.11, 0.12, 0.575, 0.189),
        (0.383, 0.672, 0.620, 0.728),
        (0.384, 0.728, 0.614, 0.78),
    ),
    "cq10": (
        [],
        (0.378, 0.152, 0.621, 0.196),
        (0.402, 0.741, 0.600, 0.795),
        (0.403, 0.552, 0.61, 0.676),
    ),
    "cq15": (
        [],
        (0.284, 0.039, 0.720, 0.101),
        (0.433, 0.517, 0.567, 0.602),
        (0.396, 0.642, 0.606, 0.685),
    ),
    "cq18": (
        [],
        (0.398, 0.14, 0.616, 0.182),
        (0.428, 0.693, 0.579, 0.782),
        (0.43, 0.658, 0.572, 0.695),
    ),
    "cqloop": (
        [],
        (0.375, 0.144, 0.626, 0.189),
        (0.401, 0.746, 0.599, 0.799),
        (0.402, 0.607, 0.598, 0.656),
    ),
    "cqjt": (
        [],
        (0.23, 0.105, 0.76, 0.2),
        (0.473, 0.69, 0.534, 0.749),
        (0.385, 0.855, 0.616, 0.913),
    ),
}

# 不规则车灯使用完整标注区域，两边各自匹配。
lamp_boxes = {
    "cq10": {
        "left1": (0.039, 0.607, 0.256, 0.667),
        "right1": (0.744, 0.607, 0.961, 0.667),
        "left2": (0.182, 0.899, 0.237, 0.943),
        "right2": (0.763, 0.899, 0.818, 0.943),
    },
    "cq15": {
        "left1": (0.192, 0.542, 0.39, 0.621),
        "right1": (0.61, 0.542, 0.808, 0.621),
        "redLight": (0.266, 0.621, 0.739, 0.634),
    },
    "cq18": {
        "left1": (0.305, 0.618, 0.403, 0.648),
        "right1": (0.607, 0.615, 0.705, 0.645),
    },
    "cqloop": {
        "left1": (0.032, 0.604, 0.238, 0.667),
        "right1": (0.762, 0.604, 0.968, 0.667),
        "left2": (0.18, 0.901, 0.233, 0.945),
        "right2": (0.767, 0.901, 0.82, 0.945),
    },
    "cqjt": {
        "left1": (0.259, 0.779, 0.377, 0.843),
        "right1": (0.631, 0.779, 0.766, 0.845),
        "redLight": (0.388, 0.825, 0.601, 0.843),
    },
}


def compressed_copy(original, destination):
    if original.suffix == ".webp" and original.stat().st_size <= BYTE_LIMIT:
        shutil.copyfile(original, destination)
        return cv2.imread(str(destination))
    pixels = cv2.imread(str(original))
    if pixels is None:
        raise ValueError(f"{original.name} 无法解码")
    for quality in range(98, 49, -2):
        ok, data = cv2.imencode(".webp", pixels, [cv2.IMWRITE_WEBP_QUALITY, quality])
        if ok and data.size <= BYTE_LIMIT:
            destination.write_bytes(data.tobytes())
            copy = cv2.imread(str(destination))
            if cv2.PSNR(pixels, copy) < 30:
                raise ValueError(f"{original.name} 压缩副本损失过大")
            return copy
    raise ValueError(f"{original.name} 无法压缩至指定大小")


def gray(pixels):
    return cv2.cvtColor(pixels, cv2.COLOR_BGR2GRAY).astype(np.float32)


def blur(plane, sigma):
    return cv2.GaussianBlur(plane, (0, 0), sigma)


def correlation(first, second):
    return round(float(cv2.computeECC(first, second)), 4)


def regions(name):
    lamps, screen, logo, number = positions[name]
    result = {}
    for index, (left, top) in enumerate(lamps, 1):
        for side, center in [("left", left), ("right", 1 - left)]:
            result[f"{side}{index}"] = (
                center - 0.058,
                top - 0.049,
                center + 0.058,
                top + 0.049,
            )
    result.update(lamp_boxes.get(name, {}))
    result["screen"] = screen
    if logo:
        result["badge"] = logo
    if number:
        result["number"] = number
    return result


def rectangle(box):
    return [round(value * scale) for value, scale in zip(box, SIZE * 2)]


def find_shift(reference, edited, bounds, search=26):
    left, top, right, bottom = bounds
    xmin, ymin = max(0, left - search), max(0, top - search)
    scores = cv2.matchTemplate(
        edited[ymin : bottom + search, xmin : right + search],
        reference[top:bottom, left:right],
        cv2.TM_CCOEFF_NORMED,
    )
    _, best, _, (dx, dy) = cv2.minMaxLoc(scores)
    return dx + xmin - left, dy + ymin - top, round(best, 3)


def global_alignment(reference, edited):
    # 从中灰填充宽度估计起始平移量，分三次提高配准精度。
    warp = np.eye(2, 3, dtype=np.float32)
    warp[0, 2] = (HEIGHT - WIDTH) / 2
    criteria = (cv2.TERM_CRITERIA_COUNT | cv2.TERM_CRITERIA_EPS, 60, 1e-6)
    for scale in (1 / 8, 1 / 4, 1 / 2):
        first = cv2.resize(
            reference, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA
        )
        second = cv2.resize(
            edited, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA
        )
        warp[:, 2] *= scale
        _, warp = cv2.findTransformECC(
            first, second, warp, cv2.MOTION_AFFINE, criteria, None, 5
        )
        warp[:, 2] /= scale
    return warp


def local_alignment(reference, edited, landmarks):
    # 将高置信度的局部偏移拟合为平滑位移场。避免将错误匹配传至远处。
    first = blur(reference, 3)
    second = blur(edited, 3)
    x_grid, y_grid = np.meshgrid(
        np.linspace(0, WIDTH - 1, 81), np.linspace(0, HEIGHT - 1, 85)
    )
    weights = np.full(x_grid.shape, 0.02)
    offsets = np.zeros((*x_grid.shape, 2))
    bounds = []
    for y in range(60, HEIGHT - 59, 48):
        for x in range(60, WIDTH - 59, 48):
            bounds.append(((x - 56, y - 56, x + 56, y + 56), 1))
    for label, box in landmarks.items():
        if label.startswith(("left", "right")):
            bounds.append((rectangle(box), 8))

    for area, priority in bounds:
        left, top, right, bottom = area
        if first[top:bottom, left:right].std() < 5:
            continue
        dx, dy, confidence = find_shift(first, second, area, 22)
        if confidence < 0.60 or max(abs(dx), abs(dy)) >= 22:
            continue
        x, y = (left + right) / 2, (top + bottom) / 2
        distance = (x_grid - x) ** 2 + (y_grid - y) ** 2
        weight = np.exp(-distance / (2 * 45**2)) * (confidence - 0.50) ** 2 * priority
        weights += weight
        offsets += weight[:, :, None] * np.array([dx, dy])
    return cv2.resize(
        (offsets / weights[:, :, None]).astype(np.float32),
        SIZE,
        interpolation=cv2.INTER_CUBIC,
    )


def align(source, edited_image, landmarks):
    reference, edited = gray(source), gray(edited_image)
    warp = global_alignment(reference, edited)
    provisional = cv2.warpAffine(
        edited,
        warp,
        SIZE,
        flags=cv2.WARP_INVERSE_MAP | cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_REPLICATE,
    )
    displacement = local_alignment(reference, provisional, landmarks)
    y_grid, x_grid = np.indices(reference.shape, dtype=np.float32)
    coords = np.stack([x_grid, y_grid], axis=2) + displacement
    # 全局、局部变换合并采样，减少插值损失。
    uv = cv2.transform(coords, warp)
    aligned = exclude_borders(edited_image, uv, edited)
    return aligned, warp


def exclude_borders(edited_image, uv, edited):
    # 模型可能在补灰边内混入少量车体颜色。整列灰度方差极小时判为边框。
    def boundary(columns):
        for index in range(80):
            if np.std(columns[:, index]) > 12:
                return index + 2
        raise ValueError("灰边宽度异常")

    left = boundary(edited)
    right = edited.shape[1] - 1 - boundary(edited[:, ::-1])
    uv[:, :, 0] = np.clip(uv[:, :, 0], left, right)
    return cv2.remap(
        edited_image, uv, None, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE
    )


def original_marks(source, aligned, landmarks):
    # 屏、车标与车号的笔画来自实拍。只用编辑图匹配周围色调，限制去卷积的过冲。
    mask = np.zeros((HEIGHT, WIDTH), dtype=np.float32)
    for label, box in landmarks.items():
        if label not in ("screen", "badge", "number"):
            continue
        left, top, right, bottom = rectangle(box)
        cv2.rectangle(mask, (left - 4, top - 4), (right + 4, bottom + 4), 1, -1)
    mask = blur(mask, 3.2)[:, :, None]
    original = source.astype(np.float32)
    restored = original.copy()
    for _ in range(4):
        restored += 0.70 * (original - blur(restored, 1.45))
    kernel = np.ones((7, 7), np.uint8)
    restored = np.clip(
        restored, cv2.erode(original, kernel) - 2, cv2.dilate(original, kernel) + 2
    )
    tone = cv2.boxFilter(aligned - original, -1, (55, 55))
    marks = restored + np.clip(tone, -18, 18)
    # 强反光会让实拍目的地屏明显偏白。压暗时保留实拍笔画，仅匹配局部照明。
    left, top, right, bottom = rectangle(landmarks["screen"])
    screen = np.s_[top:bottom, left:right]
    if np.median(tone[screen]) < -35:
        area = np.s_[max(0, top - 18) : bottom + 18, max(0, left - 18) : right + 18]
        exposure = blur(aligned[area] - original[area], 12)
        marks[area] = restored[area] + np.clip(exposure, -90, 18)
    return np.clip(aligned + (marks - aligned) * mask, 0, 255).round().astype(np.uint8)


def measure_edges(plane, regions_to_measure):
    smooth = blur(plane, 3)
    gradients = cv2.magnitude(
        cv2.Sobel(smooth, cv2.CV_32F, 1, 0),
        cv2.Sobel(smooth, cv2.CV_32F, 0, 1),
    )
    sharpness = abs(cv2.Laplacian(blur(plane, 1), cv2.CV_32F))
    strengths = {}
    for label, area in regions_to_measure.items():
        selected = gradients[area] >= np.percentile(gradients[area], 90)
        strengths[label] = round(float(sharpness[area][selected].mean()), 2)
    return strengths


def measure(source, output, landmarks):
    first, second = gray(source), gray(output)
    a, b = blur(first, 3), blur(second, 3)
    regions_to_measure = {"body": np.s_[40:-140, 50:-50]}
    for label, box in landmarks.items():
        left, top, right, bottom = rectangle(box)
        regions_to_measure[label] = np.s_[top:bottom, left:right]
    edges = [measure_edges(plane, regions_to_measure) for plane in (first, second)]
    report = {
        "corr": correlation(first, second),
        "smoothCorr": correlation(blur(first, 8), blur(second, 8)),
        "reverseCorr": correlation(first, cv2.flip(second, 1)),
        "edgeStrength": [metrics["body"] for metrics in edges],
        "features": {},
    }
    for label, box in landmarks.items():
        bounds = rectangle(box)
        dx, dy, confidence = find_shift(a, b, bounds)
        report["features"][label] = {
            "bounds": bounds,
            "shift": [dx, dy],
            "corr": confidence,
            "edgeStrength": [metrics[label] for metrics in edges],
        }
    return report


def build(name, source_dir, archive_dir, output_dir, temp):
    source_file = source_dir / f"{name}-front.webp"
    edited_file = archive_dir / f"{name}-front.png"
    copy = compressed_copy(source_file, temp / "input.webp")
    landmarks = regions(name)
    if name in {"cq10", "cqloop"}:
        # 实拍已达目标分辨率，保留原始 WebP 编码，避免再次有损压缩。
        if copy.shape[1::-1] != SIZE or source_file.stat().st_size > BYTE_LIMIT:
            raise ValueError(f"{name} 高清实拍规格发生变化")
        shutil.copyfile(temp / "input.webp", output_dir / source_file.name)
        return {
            "sourceSize": list(SIZE),
            "method": "photo",
            "outputSize": list(SIZE),
            "bytes": source_file.stat().st_size,
            **measure(copy, copy, landmarks),
        }
    edited_image = compressed_copy(edited_file, temp / "edit.webp")
    if edited_image.shape[:2] != (HEIGHT, HEIGHT):
        raise ValueError(f"{name} 修复图尺寸异常")
    source = cv2.resize(copy, SIZE, interpolation=cv2.INTER_CUBIC)
    aligned, warp = align(source, edited_image, landmarks)
    result = original_marks(source, aligned.astype(np.float32), landmarks)
    for quality in range(99, 55, -1):
        ok, data = cv2.imencode(".webp", result, [cv2.IMWRITE_WEBP_QUALITY, quality])
        if ok and data.size <= BYTE_LIMIT:
            break
    else:
        raise ValueError(f"{name} 成品文件过大")
    decoded = cv2.imdecode(data, cv2.IMREAD_COLOR)
    record = {
        "sourceSize": list(copy.shape[1::-1]),
        "method": "edit",
        "outputSize": list(SIZE),
        "bytes": int(data.size),
        "quality": quality,
        "affine": np.round(warp.astype(float), 5).tolist(),
        **measure(source, decoded, landmarks),
    }
    with (output_dir / source_file.name).open("xb") as target:
        target.write(data.tobytes())
    return record


def validate(name, record):
    if record["smoothCorr"] < 0.90 or record["corr"] <= record["reverseCorr"]:
        raise ValueError(f"{name} 车头朝向或结构与原片不符")
    before, after = record["edgeStrength"]
    if after <= before and record["method"] != "photo":
        raise ValueError(f"{name} 车头清晰度未提升")
    for label, feature in record["features"].items():
        dx, dy = feature["shift"]
        if abs(dx) > WIDTH * 0.01 or abs(dy) > HEIGHT * 0.01 or feature["corr"] < 0.66:
            raise ValueError(f"{name} 的 {label} 结构需复核")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("parts", type=Path, help="透视校正后的车头实拍目录")
    parser.add_argument("archive", type=Path, help="车头修复图的 PNG 目录")
    parser.add_argument("output", type=Path, help="尚不存在的输出目录")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("输出目录已存在，请另选新目录")
    with tempfile.TemporaryDirectory(prefix="chongqing-front-") as work_dir:
        temp = Path(work_dir)
        output = temp / "out"
        output.mkdir()
        reports = {}
        for name in positions:
            report = build(name, args.parts, args.archive, output, temp)
            validate(name, report)
            reports[f"{name}-front.webp"] = report
        (output / "crt-audit.json").write_text(
            json.dumps(reports, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        shutil.copytree(output, args.output)


if __name__ == "__main__":
    main()
