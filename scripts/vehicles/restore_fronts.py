"""用车头实拍照片和归档的 PNG 修复图离线重建车头贴图。"""

import argparse
import json
import math
import shutil
import tempfile
from pathlib import Path

import cv2
import numpy as np

BYTE_LIMIT = 199_000
MODEL_SIZE = 1024
CLEAR = {"dl13", "qd4", "qd6", "qd8"}
REUSED = {"dl1", "dl12", "dl3", "qd3", "sy3", "sy9"}


def write_webp(pixels, destination):
    for quality in range(99, 47, -2):
        ok, data = cv2.imencode(".webp", pixels, [cv2.IMWRITE_WEBP_QUALITY, quality])
        if ok and data.size <= BYTE_LIMIT:
            decoded = cv2.imdecode(data, cv2.IMREAD_COLOR)
            if cv2.PSNR(pixels, decoded) < 26:
                raise ValueError(f"{destination.name} 压缩损失过大")
            destination.write_bytes(data.tobytes())
            return
    raise ValueError(f"{destination.name} 文件过大")


def copy_input(source, copy_folder):
    destination = copy_folder / source.with_suffix(".webp").name
    if not source.is_file():
        raise FileNotFoundError(source)
    if source.stat().st_size <= BYTE_LIMIT and source.suffix == ".webp":
        shutil.copyfile(source, destination)
    else:
        write_webp(cv2.imread(str(source)), destination)
    return cv2.imread(str(destination))


def blur(plane, sigma):
    return cv2.GaussianBlur(plane, (0, 0), sigma)


def gray(pixels):
    return cv2.cvtColor(pixels, cv2.COLOR_BGR2GRAY).astype(np.float32)


def normalized(plane, sigma):
    low = blur(plane, sigma)
    detail = low - blur(low, 10)
    detail /= np.sqrt(blur(detail * detail, 10)) + 3
    return np.clip(128 + 54 * detail, 0, 255).astype(np.uint8)


def alignment(reference, edited):
    # 调整局部反差后估计形变，避免玻璃反光或涂装亮度变化影响匹配。
    flow_estimator = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
    flow_estimator.setFinestScale(1)
    flow_estimator.setCoarsestScale(2)
    raw = flow_estimator.calc(normalized(reference, 1.3), normalized(edited, 2), None)
    flow = blur(raw, 5)
    amplitude = np.linalg.norm(flow, axis=2)
    # 低纹理区可能出现离群位移，限制采样范围并在融合时排除这些区域。
    flow *= (10 / np.maximum(amplitude, 10))[:, :, None]
    yy, xx = np.indices(reference.shape, dtype=np.float32)
    aligned = cv2.remap(
        edited,
        xx + flow[:, :, 0],
        yy + flow[:, :, 1],
        cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_REPLICATE,
    )
    return aligned, amplitude


def ramp(values, low, high):
    t = np.clip((values - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def agreement(first, second, sigma=7):
    energy = blur(first**2, sigma) * blur(second**2, sigma)
    return blur(first * second, sigma) / np.sqrt(energy + 0.1)


def sharpen_original(reference):
    # 对原有可辨识笔画保边反卷积，限制过冲，避免字符轮廓出现白边。
    response = reference.copy()
    for _ in range(6):
        response += 0.83 * (reference - blur(response, 1.8))
    kernel = np.ones((9, 9), np.uint8)
    local_min = cv2.erode(reference, kernel) - 3
    local_max = cv2.dilate(reference, kernel) + 3
    return np.clip(response, local_min, local_max)


def edge_profile(plane):
    # 沿法向收窄原照的宽过渡带，以原有拐点为中心，压紧边缘。
    smooth = blur(plane, 1.8)
    gx = cv2.Sobel(smooth, cv2.CV_32F, 1, 0)
    gy = cv2.Sobel(smooth, cv2.CV_32F, 0, 1)
    magnitude = np.hypot(gx, gy)
    second = cv2.Laplacian(smooth, cv2.CV_32F)
    offset = -1.8 * np.tanh(31 * second / (magnitude + 4))
    offset *= ramp(magnitude, 6, 18) / (magnitude + 0.1)
    yy, xx = np.indices(plane.shape, dtype=np.float32)
    return cv2.remap(
        plane,
        xx + offset * gx,
        yy + offset * gy,
        cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_REPLICATE,
    )


def contrast(plane):
    # 局部反差越低，越需补偿镜头造成的雾感。限制增强量，避免明暗边缘产生光晕。
    detail = blur(plane, 0.8) - blur(plane, 7)
    kernel = np.ones((17, 17), np.uint8)
    dark = cv2.erode(plane, kernel) - 2
    light = cv2.dilate(plane, kernel) + 2
    return np.clip(plane + 0.48 * np.clip(detail, -9, 9), dark, light)


def transfer_detail(reference, base, edited, soft):
    canvas_width = reference.shape[1]
    aligned, displacement = alignment(reference, edited)
    reference_detail = blur(reference, 1.0) - blur(reference, 7)
    edit_detail = blur(aligned, 1.6) - blur(aligned, 7)
    match = agreement(reference_detail, edit_detail)
    confidence = ramp(match, 0.22, 0.85) * (1 - ramp(displacement, 4, 10))
    yy, xx = np.indices(reference.shape, dtype=np.float32)
    border = np.minimum.reduce([xx, canvas_width - xx - 1, yy, MODEL_SIZE - yy - 1])
    if soft:
        # 原始车窗边缘低对比时，用较大邻域内的实拍轮廓确认编辑版的细节。
        broad = agreement(
            blur(reference, 3) - blur(reference, 14),
            blur(aligned, 3) - blur(aligned, 14),
            11,
        )
        reliable = ramp(broad, 0.25, 0.90) * (1 - ramp(displacement, 4, 10))
        confidence = np.maximum(confidence, reliable)
    confidence *= ramp(border, 3, 10)

    centered = abs(xx / canvas_width - 0.5)
    y = yy / MODEL_SIZE
    protected = ((y < 0.28) & (centered < 0.35)) | (
        (y >= 0.43) & (y < 0.78) & (centered < 0.185)
    )
    if soft:
        # 大连 1 号线、沈阳 9 号线的中置屏旁边保留玻璃和窗框细节。
        protected = ((y < 0.235) & (centered < 0.21)) | (
            (y >= 0.48) & (y < 0.745) & (centered < 0.115)
        )
    # 屏幕、线路标识与车号只保留原始笔画，保护区以外按细节吻合度加权。
    confidence *= 1 - blur(protected.astype(np.float32), 6)
    smooth = blur(reference, 1.6)
    reference_edges = np.hypot(
        cv2.Sobel(smooth, cv2.CV_32F, 1, 0),
        cv2.Sobel(smooth, cv2.CV_32F, 0, 1),
    )
    nearby = cv2.dilate(reference_edges, np.ones((7, 7), np.uint8))
    confidence *= ramp(nearby, 0.7, 5) if soft else ramp(nearby, 3, 14)
    confidence = blur(confidence, 1.7)
    fine_sigma = 1.7 if soft else 2.4
    smooth_edit = blur(aligned, fine_sigma)
    smooth_base = blur(base, fine_sigma)
    fine = aligned - smooth_edit
    medium = smooth_edit - blur(aligned, 5)
    rms_ratio = (np.sqrt(blur(reference_detail**2, 6)) + 2) / (
        np.sqrt(blur(edit_detail**2, 6)) + 2
    )
    if soft:
        fine *= np.clip(1.75 * rms_ratio, 0.56, 1.21)
    else:
        fine *= np.clip(1.44 * rms_ratio, 0.38, 1.12)
    medium *= np.clip(1.1 * rms_ratio, 0.4, 1.12)
    high_difference = 1.2 * fine - (0.65 if soft else 1.0) * (base - smooth_base)
    mid_difference = medium - (smooth_base - blur(base, 5))
    if soft:
        return base + confidence * (0.84 * high_difference + 0.03 * mid_difference)
    return base + confidence * (0.83 * high_difference + 0.30 * mid_difference)


def restore(source, edited_image):
    height, width = source.shape[:2]
    canvas_width = round(width * MODEL_SIZE / height)
    target = cv2.resize(
        source, (canvas_width, MODEL_SIZE), interpolation=cv2.INTER_LANCZOS4
    )
    reference = gray(target)
    base = sharpen_original(reference)
    soft = False
    if edited_image is None:
        # 强边本来就清晰的四张照片仅做适度反卷积，避免过度强化高频噪声。
        result = reference + 0.32 * (base - reference)
    else:
        if edited_image.shape[:2] != (MODEL_SIZE, MODEL_SIZE):
            raise ValueError("修复图尺寸与预期不符")
        left = (MODEL_SIZE - canvas_width) // 2
        edited = gray(edited_image[:, left : left + canvas_width])
        ratio = normalized_sharpness(source)[0]
        if ratio < 0.90:
            base = edge_profile(base)
        soft = ratio < 0.68
        if soft:
            base = contrast(base)
        result = transfer_detail(reference, base, edited, soft)
        if ratio >= 1.4:
            result = reference + 0.67 * (result - reference)

    # 极低清原照的色带和色标也需去模糊。仅使用实拍色度，避免引入生成色。
    if soft:
        chroma = target.astype(np.float32) - reference[:, :, None]
        recovered = chroma.copy()
        for _ in range(4):
            recovered += 0.8 * (chroma - blur(recovered, 2.0))
        target = target.astype(np.float32) + np.clip(recovered - chroma, -10, 10)

    # 保留原始色彩。输出整数倍的最简长宽比。
    result = np.clip(
        target.astype(np.float32) + (result - reference)[:, :, None], 0, 255
    )
    divisor = math.gcd(height, width)
    factor = math.ceil(MODEL_SIZE / (height // divisor))
    output_size = (width // divisor * factor, height // divisor * factor)
    image = cv2.resize(result, output_size, interpolation=cv2.INTER_CUBIC)
    return np.clip(np.round(image), 0, 255).astype(np.uint8)


def correlation(first, second):
    a = first - first.mean()
    b = second - second.mean()
    return float((a * b).mean() / np.sqrt((a**2).mean() * (b**2).mean()))


def tracking(reference, output):
    ref = reference.astype(np.uint8)
    dst = output.astype(np.uint8)
    corners = cv2.goodFeaturesToTrack(ref, 600, 0.008, 7)
    params = {"winSize": (23, 23), "maxLevel": 2}
    moved, ok, _ = cv2.calcOpticalFlowPyrLK(ref, dst, corners, None, **params)
    reverse, mask, _ = cv2.calcOpticalFlowPyrLK(dst, ref, moved, None, **params)
    valid = (np.linalg.norm(reverse - corners, axis=2) < 0.75) & (ok > 0) & (mask > 0)
    if valid.sum() < len(corners) * 0.65:
        raise ValueError("可跟踪的车头角点不足")
    distances = np.linalg.norm(moved - corners, axis=2)[valid]
    median, p95 = np.round(np.percentile(distances, [50, 95]), 2)
    return [int(valid.sum()), len(corners), float(median), float(p95)]


def normalized_sharpness(pixels):
    plane = gray(cv2.resize(pixels, (1024, 1088), interpolation=cv2.INTER_LANCZOS4))
    plane = plane[50:-50, 50:-50]
    fine, middle, large = (blur(plane, sigma) for sigma in (0.7, 3, 6))
    edges = np.hypot(
        cv2.Sobel(middle, cv2.CV_32F, 1, 0),
        cv2.Sobel(middle, cv2.CV_32F, 0, 1),
    )
    strong = edges >= np.percentile(edges, 90)
    sharp = abs(cv2.Laplacian(blur(plane, 1), cv2.CV_32F))
    ratio = abs(fine - middle)[strong].mean() / abs(middle - large)[strong].mean()
    return [round(float(v), 3) for v in (ratio, sharp.mean(), sharp[strong].mean())]


def bandpass(plane):
    return blur(plane, 0.9) - blur(plane, 4)


def measure(source, out):
    height, width = out.shape[:2]
    ref = gray(cv2.resize(source, (width, height), interpolation=cv2.INTER_LANCZOS4))
    dst = gray(out)
    return {
        "corr": round(correlation(ref, dst), 4),
        "detailCorr": round(correlation(bandpass(ref), bandpass(dst)), 4),
        "corners": tracking(ref, dst),
        "source": normalized_sharpness(source),
        "result": normalized_sharpness(out),
    }


def build(source_file, archives, work):
    name = source_file.stem.removesuffix("-front")
    source = copy_input(source_file, work / "source")
    edited_image = None
    if name in CLEAR:
        method = "photo"
    elif name in REUSED:
        method = "reuse"
        edited_image = copy_input(archives[0] / f"{name}-front.png", work / "edited")
    else:
        method = "edit"
        edited_image = copy_input(archives[1] / f"{name}-front.png", work / "edited")

    output_file = work / "result" / source_file.name
    write_webp(restore(source, edited_image), output_file)
    output = cv2.imread(str(output_file))
    record = {
        "method": method,
        "size": list(source.shape[1::-1]),
        "outputSize": list(output.shape[1::-1]),
        "bytes": output_file.stat().st_size,
        **measure(source, output),
    }
    if method == "reuse":
        previous_file = source_file.parents[1] / "restored" / source_file.name
        previous = copy_input(previous_file, work / "previous")
        record["previous"] = normalized_sharpness(previous)

    if source.shape[1] * output.shape[0] != source.shape[0] * output.shape[1]:
        raise ValueError(f"{name} 比例发生变化")
    if record["corr"] < 0.97 or record["detailCorr"] < 0.74 or record["corners"][3] > 2:
        raise ValueError(f"{name} 结构偏差过大")
    baseline = record.get("previous", record["source"])
    if record["result"][2] <= baseline[2]:
        raise ValueError(f"{name} 边缘清晰度未提升")
    return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous", type=Path, help="上次编辑 PNG 归档目录")
    parser.add_argument("current", type=Path, help="本批编辑 PNG 归档目录")
    parser.add_argument("output", type=Path, help="新的、尚不存在的输出目录")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("输出目录已存在，请另选新目录")
    source_dir = Path(__file__).resolve().parents[2] / "public" / "world" / "trains"
    records = {}
    with tempfile.TemporaryDirectory(prefix="train-front-") as work_dir:
        work = Path(work_dir)
        for folder in ("source", "edited", "previous", "result"):
            (work / folder).mkdir()
        for source_file in sorted(source_dir.glob("*-front.webp")):
            records[source_file.name] = build(
                source_file, (args.previous, args.current), work
            )
        if not records:
            raise ValueError(f"{source_dir} 缺少车头照片")
        audit = json.dumps(records, ensure_ascii=False, indent=2)
        (work / "result" / "front-audit.json").write_text(
            audit + "\n", encoding="utf-8"
        )
        shutil.copytree(work / "result", args.output)


if __name__ == "__main__":
    main()
