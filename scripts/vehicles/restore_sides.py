"""使用车身实拍照片和归档的修复图，离线重建车辆侧面贴图。"""
import argparse
import json
import math
import shutil
import tempfile
from pathlib import Path

import cv2 as cv
import numpy as np


ROOT = Path(__file__).resolve().parents[2] / "public" / "world"
PREVIOUS = {"dl12-door", "dl12-cab", "dl12-window", "dl3-door", "dl3-window"}
COMPONENTS = {"dl2-door", "dl2-window", "dl2-cab-door", "dl2-cab-wall"}
MAX_BYTES = 199000
# 原画面宽高相同的矩形窗体，只在色带中央相差车号。
NUMBER_WINDOW = "dl12-window-number"
PLAIN_WINDOW = "dl12-window"
# 连通域检测得到的原始字符及标识范围，按左、上、右、下记录。
MARKINGS = {
    "dl2-window": [(.848, .745, .94, .842), (.785, .944, .96, 1)],
    "dl2-cab-wall": [(.28, 0, .68, .081)],
    "qd3-window": [(.09, .91, .295, .971)],
    "qd3-cab": [(.455, .794, .73, .879), (.791, .809, .895, .876)],
}

# 以贴图左上角为原点。前两组沿用 restored 的色带校正。
# 其余门板按 livery.ts 的世界坐标对齐窗下色带。
# 格式为原带起止、目标带起止、纵向校正的影响范围。
DOOR_BANDS = {
    "dl3-door": (.781, .909, .790, .939, .705, .987),
    "dl12-door": (.615, .713, .614, .723, .569, .797),
    "sy2-door": (.583, .705, .568, .690, .500, .790),
    "dl13-door": (.609, .688, .594, .681, .563, .790),
    "qd13-door": (.646, .731, .641, .736, .585, .812),
    "qd4-door": (.591, .672, .565, .660, .458, .788),
    "dl2-door": (.591, .709, .595, .706, .54, .785),
    "dl2-cab-door": (.603, .721, .595, .706, .54, .795),
}


def resize(pic, dimensions):
    if pic.shape[1::-1] == dimensions:
        return pic.copy()
    return cv.resize(pic, dimensions, interpolation=cv.INTER_LANCZOS4)


def blur(values, sigma):
    return cv.GaussianBlur(values, (0, 0), sigma)


def gray(pic):
    luminance = cv.cvtColor(pic[:, :, :3], cv.COLOR_BGR2GRAY).astype(np.float32)
    if pic.shape[2] == 4:
        # WebP 可以丢弃完全透明像素的 RGB。只比较叠在相同灰底后的可见亮度。
        opacity = pic[:, :, 3].astype(np.float32) / 255.
        luminance = opacity * luminance + (1 - opacity) * 127
    return luminance


def to_bytes(pic):
    return np.uint8(np.clip(np.rint(pic), 0, 255))


def webp(pic):
    for quality in range(98, 57, -2):
        ok, data = cv.imencode(".webp", pic, [cv.IMWRITE_WEBP_QUALITY, quality])
        if ok and len(data) <= MAX_BYTES:
            decoded = cv.imdecode(data, cv.IMREAD_UNCHANGED)
            psnr = cv.PSNR(gray(pic), gray(decoded))
            if psnr < 32:
                raise ValueError(f"WebP 压缩后亮度信噪比只有 {psnr:.1f} dB")
            return data.tobytes(), decoded
    raise ValueError("在文件大小限制下无法得到清晰的 WebP")


def read_copy(source, folder):
    copy_file = folder / (source.name + ".webp")
    if source.stat().st_size <= MAX_BYTES:
        shutil.copyfile(source, copy_file)
    else:
        data, _ = webp(cv.imread(str(source), cv.IMREAD_UNCHANGED))
        copy_file.write_bytes(data)
    return cv.imread(str(copy_file), cv.IMREAD_UNCHANGED)


def image_grid(shape):
    height, width = shape[:2]
    grid_y, grid_x = np.mgrid[:height, :width].astype(np.float32)
    return np.dstack((grid_x, grid_y))


def warp(pic, field):
    return cv.remap(pic, field, None, cv.INTER_CUBIC, borderMode=cv.BORDER_REFLECT_101)


def correct_band(pic, name):
    if name not in DOOR_BANDS:
        return pic
    top, bottom, target_top, target_bottom, start, end = DOOR_BANDS[name]
    height = pic.shape[0]
    coords = image_grid(pic.shape)
    rows = (np.arange(height) + .5) / height
    mapped = np.interp(rows, [0, start, target_top, target_bottom, end, 1],
                        [0, start, top, bottom, end, 1])
    coords[:, :, 1] += ((mapped - rows) * height)[:, None]
    return warp(pic, coords)


def unpad(pic, source_dims):
    width, height = source_dims
    scale = 1024 / max(width, height)
    width = round(width * scale)
    height = round(height * scale)
    x0 = (1024 - width) // 2
    y0 = (1024 - height) // 2
    if pic.shape[:2] != (1024, 1024):
        raise ValueError(f"修复图尺寸异常 {pic.shape}")
    return pic[y0:y0 + height, x0:x0 + width].copy()


def align_edit(reference, candidate):
    # 先消除大块反光和亮度差，减少在平坦的车漆上匹配到远处窗框的几率。
    def matching_channel(values):
        return to_bytes(120 + blur(values, 1.4) - blur(values, 12) + .24 * (values - 128))

    a = matching_channel(reference)
    b = matching_channel(candidate)
    model = cv.DISOpticalFlow_create(cv.DISOPTICAL_FLOW_PRESET_MEDIUM)
    flow = model.calc(a, b, None)
    # 宽阔的均匀区只有很弱的几何证据，限制异常位移，并平滑局部配准场。
    flow = blur(np.clip(flow, -8, 8), 3)
    coords = image_grid(reference.shape)
    aligned = warp(candidate, coords + flow)
    err = blur(np.abs(blur(reference, 1.5) - blur(aligned, 1.5)), 6)
    err_raw = blur(np.abs(blur(reference, 1.5) - blur(candidate, 1.5)), 6)
    weight = blur(np.clip(.75 + .35 * (err_raw - err), 0, 1), 3)
    return warp(candidate, coords + weight[:, :, None] * flow)


def fuse(reference, edit, name):
    gray_ref = gray(reference)
    gray_edit = align_edit(gray_ref, gray(edit))
    # 低频明暗与色相来自原照。只引入方向和位置一致的细节。
    ref_detail = gray_ref - blur(gray_ref, 4)
    edit_detail = gray_edit - blur(gray_edit, 4)
    energy_a = blur(ref_detail ** 2, 6)
    energy_b = blur(edit_detail ** 2, 6)
    cosine = blur(ref_detail * edit_detail, 6) / np.sqrt((energy_a + .25) * (energy_b + .25))
    mismatch = blur(np.abs(blur(gray_ref, 1.5) - blur(gray_edit, 1.5)), 4)
    if name in COMPONENTS:
        # 从视频帧矫正的墙面低对比度区较多，提高编辑细节与原片的匹配要求。
        reliability = np.clip((cosine - .27) / .52, 0, 1)
        reliability *= np.clip(1.40 - mismatch / 34, 0, 1)
        bound = 2.4 + np.minimum(40, 1.55 * np.sqrt(energy_a))
    else:
        reliability = np.clip((cosine - .18) / .56, 0, 1)
        reliability *= np.clip(1.45 - mismatch / 36, 0, 1)
        bound = 3 + np.minimum(49, 1.9 * np.sqrt(energy_a))
    # 接缝和原片没有相近梯度的区域保护原几何。
    width = gray_ref.shape[1]
    border = np.minimum(np.arange(width), np.arange(width)[::-1])
    reliability *= np.clip((border - 2) / 8, 0, 1)[None, :]
    base_gain = np.clip(1.45 - np.sqrt(energy_a) * .028, .40, 1.35)
    initial = base_gain * (gray_ref - blur(gray_ref, 2.4))
    transfer = (edit_detail - ref_detail) * 1.10 + .52 * (gray_edit - blur(gray_edit, 1.2))
    weight = .92 * blur(reliability, 1.3)
    adjustment = initial * (1 - weight) + transfer * weight
    adjustment = np.clip(adjustment, -bound, bound)
    # 限制低频漂移，增强原图与配准结果共同指向的细边。
    adjustment -= .58 * blur(adjustment, 2.8)
    adjustment += .36 * (gray_ref - blur(gray_ref, 1.15))
    # 控制高反差交界的过冲，避免窗框外出现亮边。
    anchor = blur(gray_ref, .65)
    kernel = np.ones((11, 11), np.uint8)
    upper = cv.dilate(anchor, kernel) + 6
    lower = cv.erode(anchor, kernel) - 6
    adjustment = np.clip(gray_ref + adjustment, lower, upper) - gray_ref
    if name == "dl2-cab-wall":
        # 这段实墙大部分只有平行横线。约束亮度振幅，避免色带过冲形成重影。
        adjustment *= .8
        weight *= .8
    return adjustment, float(np.mean(weight))


def dimensions(source):
    width, height = source.shape[1::-1]
    divisor = math.gcd(width, height)
    unit = max(width, height) // divisor
    factor = math.ceil(1088 / unit)
    return width // divisor * factor, height // divisor * factor


def restore(original, edited, name):
    reference = original[:, :, :3].copy()
    if original.shape[2] == 4:
        alpha = original[:, :, 3:] / 255.
        reference = to_bytes(reference * alpha + 127 * (1 - alpha))
    cropped = unpad(edited, original.shape[1::-1])
    ref = resize(reference, cropped.shape[1::-1])
    adjustment, mean_transfer = fuse(ref, cropped, name)
    out_dims = dimensions(original)
    base = resize(original[:, :, :3], out_dims).astype(np.float32)
    base = correct_band(base, name)
    delta = correct_band(resize(adjustment, out_dims), name)
    result = np.clip(base + delta[:, :, None], 0, 255)
    if name in MARKINGS:
        height, width = base.shape[:2]
        mask = np.zeros((height, width), np.float32)
        for u0, v0, u1, v1 in MARKINGS[name]:
            mask[round(height * v0):round(height * v1), round(width * u0):round(width * u1)] = 1
        mask = blur(mask, 2.3)[:, :, None]
        native = base + .48 * (base - blur(base, 1.4))
        result = result * (1 - mask) + native * mask
    if original.shape[2] == 4:
        alpha = cv.resize(original[:, :, 3], out_dims, interpolation=cv.INTER_LINEAR)
        result = np.dstack((result, alpha))
        base = np.dstack((base, alpha))
    return to_bytes(base), to_bytes(result), mean_transfer


def numbered_window(numbered, unnumbered, plain_hd):
    # 只取两张实拍贴图的差异，车号没有经过生成模型。
    difference = cv.absdiff(numbered, unnumbered).mean(axis=-1)
    mask = np.float32(difference > 11)
    mask = cv.dilate(mask, np.ones((5, 5), np.uint8))
    mask = blur(resize(mask, plain_hd.shape[1::-1]).clip(0, 1), 1.4)
    reference = resize(numbered, plain_hd.shape[1::-1])
    source = reference.astype(np.float32)
    detail = source - blur(source, 1.65)
    enhanced = source + .65 * detail
    result = enhanced * mask[:, :, None] + plain_hd * (1 - mask[:, :, None])
    return reference, to_bytes(result)


def correlation(a, b):
    return round(float(np.corrcoef(a.ravel(), b.ravel())[0, 1]), 4)


def sharpness(gray_pic):
    response = cv.Laplacian(blur(gray_pic, 1), cv.CV_32F)
    return round(float(np.mean(np.abs(response))), 3)


def measure(base, decoded):
    ref = gray(base)
    output = gray(decoded)
    a = to_bytes(ref)
    b = to_bytes(output)
    features = cv.goodFeaturesToTrack(a, maxCorners=600, qualityLevel=.006, minDistance=10)
    projected, forward_ok, _ = cv.calcOpticalFlowPyrLK(a, b, features, None)
    back, backward_ok, _ = cv.calcOpticalFlowPyrLK(b, a, projected, None)
    valid = (forward_ok == 1) & (backward_ok == 1)
    valid &= np.linalg.norm(back - features, axis=2) < .75
    distances = np.linalg.norm(projected - features, axis=2)[valid]
    d50, d95 = np.percentile(distances, [50, 95])
    edges_a = blur(ref, .9) - blur(ref, 4)
    edges_b = blur(output, .9) - blur(output, 4)
    return {
        "lumaNcc": correlation(ref, output),
        "edgeNcc": correlation(edges_a, edges_b),
        "corners": len(distances),
        "shiftPx": [round(float(d50), 2), round(float(d95), 2)],
        "sharpness": [sharpness(ref), sharpness(output)],
    }


def render(name, args, folder):
    source_folder = args.components if name in COMPONENTS else ROOT / "trains"
    source_file = source_folder / (name + ".webp")
    original = read_copy(source_file, folder)
    shared = name == NUMBER_WINDOW
    key = PLAIN_WINDOW if shared else name
    archive = args.legacy_archive if key in PREVIOUS else args.archive
    edited = read_copy(archive / (key + ".png"), folder)
    if shared:
        plain = read_copy(ROOT / "trains" / (key + ".webp"), folder)
        _, plain_hd, weight = restore(plain, edited, key)
        base, result = numbered_window(original, plain, plain_hd)
    else:
        base, result, weight = restore(original, edited, key)

    data, decoded = webp(result)
    edit_source = "new"
    if key in PREVIOUS:
        edit_source = "reuse"
    if shared:
        edit_source = "reuse-number-base"
    stats = {
        "source": list(original.shape[1::-1]),
        "output": list(decoded.shape[1::-1]),
        "bytes": len(data),
        "edit": edit_source,
        "meanTransfer": round(weight, 3),
        **measure(base, decoded),
    }
    if original.shape[2] == 4:
        stats["alphaExact"] = np.array_equal(decoded[:, :, 3], base[:, :, 3])
        if not stats["alphaExact"]:
            raise ValueError(f"{name} 的透明度发生变化")
    if name in MARKINGS:
        height, width = base.shape[:2]
        stats["markingNcc"] = []
        for u0, v0, u1, v1 in MARKINGS[name]:
            ys = slice(round(v0 * height), round(v1 * height))
            xs = slice(round(u0 * width), round(u1 * width))
            stats["markingNcc"].append(correlation(gray(base)[ys, xs], gray(decoded)[ys, xs]))
    if shared:
        y0, y1 = [round(v * base.shape[0]) for v in (.615, .712)]
        x0, x1 = [round(u * base.shape[1]) for u in (.43, .59)]
        stats["numberNcc"] = correlation(gray(base)[y0:y1, x0:x1], gray(decoded)[y0:y1, x0:x1])
    source_gray = gray(original)
    reduced = cv.resize(gray(decoded), original.shape[1::-1], interpolation=cv.INTER_AREA)
    if correlation(source_gray, reduced) < .91 or abs(source_gray.mean() - reduced.mean()) > 4:
        raise ValueError(f"{name} 与实拍的亮度分布差异过大")
    if stats["edgeNcc"] < .865 or stats["shiftPx"][1] > 2.5:
        raise ValueError(f"{name} 的局部结构或角点误差过大，需重做配准")
    if stats["sharpness"][1] <= stats["sharpness"][0]:
        raise ValueError(f"{name} 的锐度没有提高")
    print(name, stats, flush=True)
    with (args.output / (name + ".webp")).open("xb") as target:
        target.write(data)
    return stats


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path, help="车身侧面修复图目录")
    parser.add_argument("--legacy-archive", required=True, type=Path, help="复用的早期修复图目录")
    parser.add_argument("--components", type=Path, help="附加车身原照归档目录")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("assets", nargs="*")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    available = {
        file.stem for file in (ROOT / "trains").glob("*.webp")
        if file.stem.endswith(("-window", "-window-number", "-door", "-cab"))
    }
    if args.components:
        available.update(COMPONENTS)
    names = args.assets or sorted(available)
    if not available.issuperset(names):
        parser.error("只可处理源目录下的侧窗、门板和司机室侧墙")
    targets = [args.output / (name + ".webp") for name in names]
    targets.append(args.output / "side-audit.json")
    if any(target.exists() for target in targets):
        parser.error("输出文件已存在，请换用新目录")
    cv.setNumThreads(1)
    records = {}
    for name in names:
        with tempfile.TemporaryDirectory(prefix="side-") as work:
            records[name] = render(name, args, Path(work))
    with (args.output / "side-audit.json").open("x", encoding="utf-8") as audit:
        json.dump(records, audit, indent=2, ensure_ascii=False)
        audit.write("\n")


if __name__ == "__main__":
    main()
