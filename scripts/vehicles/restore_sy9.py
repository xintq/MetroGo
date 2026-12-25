"""对齐沈阳 9 号线 0914 车头实拍与车漆样本，生成正投影底色。

uv run --no-project --python 3.12 --with numpy --with scipy --with opencv-python-headless \
    python scripts/vehicles/restore_sy9.py real.webp finish.webp sy9-front.webp

输入为两份已压缩的工作副本。坐标均从贴图左上角起算，分界、灯具和
编号分别校正。挡风玻璃、车标、动态车灯和车钩保留给游戏的独立部件。
"""

import argparse
from pathlib import Path

import cv2
import numpy as np
from scipy.interpolate import PchipInterpolator, RBFInterpolator

WIDTH, HEIGHT = 1024, 1088
CENTER = WIDTH // 2
BYTE_LIMIT = 199_000

# 目标坐标对应左半车头，右半按车身中线镜像，车号单独做正向投影。
PANEL = [
    (117, 0), (128, 140), (145, 264), (169, 415), (195, 557), (210, 661),
    (226, 714), (242, 753), (258, 775), (285, 786), (342, 796), (436, 800),
    (512, 801),
]
SHOULDER = [(0, 0), (5, 120), (13, 260), (21, 420), (29, 545), (35, 606), (46, 630)]
HOUSING = [
    (46, 630), (82, 664), (152, 707), (241, 751), (259, 866), (182, 848),
    (102, 790), (53, 715),
]
PHOTO_HOUSING = [
    (137, 905), (177, 945), (289, 1020), (410, 1090), (438, 1237), (336, 1211),
    (220, 1114), (157, 1040),
]
# 以灯碗外缘的椭圆拟合恢复各自的透视缩放。
LENSES = [
    ((143, 768), (283.2, 1101.8), (28.9, 25.7)),
    ((197, 804), (355.8, 1147.9), (32.5, 32.1)),
]


def sample(pixels, x, y):
    return cv2.remap(
        pixels, x.astype(np.float32), y.astype(np.float32),
        cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE,
    )


def blur(plane, sigma):
    return cv2.GaussianBlur(plane, (0, 0), sigma)


def ramp(value, low, high):
    fraction = np.clip((value - low) / (high - low), 0, 1)
    return fraction**2 * (3 - 2 * fraction)


def ridge(distance, sigma):
    return np.exp(-0.5 * (distance / sigma)**2)


def blend(base, layer, opacity):
    base += (layer - base) * opacity[..., None]


def metal(lightness, tint=(-4, 0, 5)):
    return lightness[..., None] + np.array(tint, np.float32)


def curve(points, vertical=False):
    """单调分段三次插值避免车头转角附近出现过冲。"""
    first, second = np.asarray(points, np.float32).T
    if vertical:
        first, second = second, first
    grid = np.arange(first[0], first[-1] + 1)
    interpolated = PchipInterpolator(first, second)(grid)
    return np.column_stack((interpolated, grid) if vertical else (grid, interpolated))


def boundary(points, shape, origin=(0, 0)):
    """在高分辨率下测有符号边距，便于沿轮廓保留窄边框和缝隙。"""
    height, width = shape
    scale = 3
    mask = np.zeros((height * scale, width * scale), np.uint8)
    vertices = np.rint((np.asarray(points) - origin) * scale - 0.5).astype(np.int32)
    cv2.fillPoly(mask, [vertices], 1)
    inside = cv2.distanceTransform(mask, cv2.DIST_L2, 5)
    outside = cv2.distanceTransform(1 - mask, cv2.DIST_L2, 5)
    return cv2.resize((inside - outside) / scale, (width, height), interpolation=cv2.INTER_AREA)


def silver_shell(photo, finish, x, y):
    # 车壳最左端避开实拍背景。校正裁切过的肩部，保留银漆随车身转折的亮度。
    source_x = np.interp(x, [0, 46, 138, 255, 344, 512], [25, 137, 265, 443, 579, 832])
    seam = np.interp(x, [0, 15, 40, 75, 135, 205, 345, 512],
                     [1253, 1264, 1277, 1285, 1289, 1290, 1288, 1283])
    source_y = seam + (y - 909) * np.where(y < 909, 1.40, 1.44)
    source_y = np.maximum(795, source_y)
    red, green, blue = sample(photo, source_x, source_y).transpose(2, 0, 1)
    neutral = 0.57 * red + 0.33 * green + 0.10 * blue
    # 从实拍中剔除红灯辉光、其他部件、裁切边和过曝区域后提取漆面细节。
    valid = (green > 119) & (red < 250) & (red - green < 57) & (blue < green + 9)
    valid &= (source_y < 1493) & (np.abs(source_y - seam) > 16)
    valid &= (x < 128) | (y < 900) | ((x < 250) & (y > 1000))
    valid = valid.astype(np.float32)
    detail = neutral - blur(neutral * valid, 6) / np.maximum(blur(valid, 6), 0.001)
    detail = np.clip(detail, -6, 6) * cv2.erode(valid, np.ones((5, 5), np.uint8))
    # 样本左下角是连续的银灰漆横截面。把边缘渐变投回略微外扩的裙板。
    u = 22 + 89 * (1 - np.exp(-x / (57 + 20 * ramp(y, 650, 1088))))
    v = 863 + 124 * (y / HEIGHT)**2
    alloy = sample(finish, u, v).mean(axis=-1)
    level = alloy + 55 + 9 * ridge(x - 174, 48) - 7 * ridge(x - 92, 26)
    level += 5 * ridge(x - 340, 96) + 10 * ridge(y - 664, 184)
    level -= 18 * ramp(y, 918, HEIGHT) + 10 * ramp(y, 1050, 1094)
    level += detail * ramp(y, 610, 700)
    # 按实拍上分缝的扫掠角度保留裙板接缝。
    joint = y - np.interp(x, [0, 20, 45, 80, 135, 512], [887, 896, 902, 907, 909, 909])
    level -= (78 * ridge(joint - 1.7, 1.1) + 26 * ridge(joint - 1, 2.8))
    level += 8 * ridge(joint - 4.3, 1.2)
    return metal(level)


def apply_paint(shell, photo, finish, x, y):
    # 样本只取不含车窗和高光斑的钴蓝漆带。实拍蓝翼的有效局部纹理
    # 经去色、去除大尺度照明后，重新叠加到漆面。
    outer_x = PchipInterpolator(*np.asarray(SHOULDER).T[::-1])(np.minimum(y, 630))
    inner_x = PchipInterpolator(*np.asarray(PANEL).T[::-1])(np.minimum(y, 751))
    fraction = np.clip((x - outer_x) / (inner_x - outer_x), 0, 1)
    u = 22 + fraction * (86 + 0.114 * np.minimum(y, 630))
    v = 49 + 531 * np.minimum(y / 752, 1)
    cobalt = sample(finish, u, v)
    v = 188 + 622 * y / 752
    outer = np.interp(v, [188, 300, 450, 550, 675, 810], [100, 102, 106, 109, 109, 112])
    inner = np.interp(v, [188, 300, 450, 550, 675, 810], [231, 247, 273, 291, 316, 344])
    u = outer + 10 + fraction * (inner - outer - 22)
    pigment = sample(photo[:, :, 2], u, v)
    grain = np.clip(pigment - blur(pigment, 5), -4, 4)
    cobalt += (grain * 0.7)[..., None]
    cobalt *= np.array([1.09, 1.12, 1.13], np.float32)
    cobalt *= (1 - 0.1 * ramp(y, 578, 770))[..., None]
    paint_edge = np.vstack((
        [[-2, -3]], curve(SHOULDER, vertical=True), curve(HOUSING[:4]) + [0, 5],
        [[520, 756], [520, -3]],
    ))
    margin = boundary(paint_edge, x.shape)
    cobalt += (9 * ridge(margin - 2.7, 1.6) - 11 * ridge(margin - 0.4, 0.8))[..., None]
    blend(shell, cobalt, ramp(margin, -0.8, 1.0))
    glass_edge = np.vstack((
        [[117, -3]], curve(PANEL[:9], vertical=True), curve(PANEL[8:]),
        [[520, 801], [520, -3]],
    ))
    inset = boundary(glass_edge, x.shape)
    shell *= (1 - 0.23 * ridge(inset + 0.9, 1.6))[..., None]
    blend(shell, metal(15 - 5 * y / HEIGHT, (-2, 0, 3)), ramp(inset, -0.65, 0.75))

def lamp_backing(photo, x, y, inset):
    # 车灯外壳上缘、透镜和灯带遵循不同的透视缩放，按锚点做薄板样条配准。
    targets = HOUSING + [lamp[0] for lamp in LENSES] + [
        (66, 673), (100.5, 700.1), (138, 725.2), (178.5, 748.6), (222, 770),
        (70, 750), (140, 823), (224, 861),
    ]
    sources = PHOTO_HOUSING + [lamp[1] for lamp in LENSES] + [
        (163, 963), (213, 1004), (268, 1043), (325, 1075), (385, 1108),
        (183, 1074), (269, 1167), (390, 1229),
    ]
    rectify = RBFInterpolator(np.array(targets), np.array(sources), smoothing=1)
    source_x, source_y = rectify(np.stack((x, y), axis=-1).reshape(-1, 2)).T
    red, green, blue = sample(
        photo, source_x.reshape(x.shape), source_y.reshape(y.shape),
    ).transpose(2, 0, 1)
    # 红通道在大部分灯腔已饱和。仅保留另两通道中的金属细节。
    neutral = 0.62 * green + 0.38 * blue
    relief = neutral - blur(neutral, 3.2)
    relief *= (1 - ramp(green, 78, 162)) * ramp(inset, 2, 8)
    relief *= ramp(red - green, 95, 160)
    frame = 17 + 0.16 * np.minimum(neutral, 65) + np.clip(relief, -8, 24)
    frame += 8 * ridge(x - 85, 56) * ridge(y - 705, 95)
    frame += 19 * ridge(inset - 5.2, 1.4) + 10 * ridge(inset - 10.4, 0.8)
    frame -= 12 * ridge(inset - 1.6, 1.3) + 7 * ridge(inset - 7.7, 1.2)
    return metal(frame, (-2, 0, 3))


def apply_lens(lamp, photo, dx, dy, center, radii):
    radius = np.hypot(dx, dy)
    angle = np.arctan2(dy, dx)
    source_x = center[0] + dx * radii[0] / 21.5
    source_y = center[1] + dy * radii[1] / 21.5
    color = sample(photo, source_x, source_y)
    mirror = 0.75 * color[:, :, 1] + 0.25 * color[:, :, 2]
    facet = mirror - blur(mirror, 3.1)
    # 亮部压缩后保留实拍反射杯及透镜内的分面与阴影。
    lens = 21 + 0.62 * np.minimum(mirror, 194) + 0.32 * np.clip(facet, -55, 62)
    lens -= 12 * ridge(radius - 14.6, 1.6)
    lens += 21 * ridge(radius - 19.7, 1.1)
    # 镀铬压圈与黑色胶垫的颜色随法线而变。
    sheen = 0.5 + 0.27 * np.sin(angle - 0.3) + 0.22 * np.cos(3 * angle + 1.2)
    surround = 13 + 6 * sheen
    surround += (42 + 100 * sheen) * ridge(radius - 22.1, 0.75)
    surround += (15 + 41 * sheen) * ridge(radius - 25.3, 0.55)
    level = surround + (np.maximum(lens, 10) - surround) * (1 - ramp(radius, 20.2, 21.8))
    blend(lamp, metal(level, (-5, 0, 6)), 1 - ramp(radius, 26.4, 28.4))


def apply_light_guide(lamp, x, y):
    # 真实灯带已过曝，保留其走向和灯腔，改用熄灭的导光板。
    # 计算与二次贝塞尔最近的点，从而让整条灯带在法向上同宽。
    t = np.clip((x - 66) / 156, 0, 1)
    for _ in range(4):
        dx = x - (66 + 132 * t + 24 * t**2)
        dy = y - (673 + 112 * t - 15 * t**2)
        vx, vy = 132 + 48 * t, 112 - 30 * t
        t = np.clip(t + (dx * vx + dy * vy) / (vx**2 + vy**2), 0, 1)
    distance = np.hypot(dx, dy)
    normal = (dy * vx - dx * vy) / np.hypot(vx, vy)
    # 棱镜细纹沿弧长等距。压条的背光侧更暗，不向周围漆面溢光。
    length = t * (173.12 + 8.61 * t + 2.67 * t**2)
    facets = np.cos(length * 2 * np.pi / 4.65)
    level = 108 + 15 * facets + 10 * np.cos(normal * 1.58)
    level += 26 * ridge(normal + 4.8, 1.4) - 17 * ridge(normal - 4, 1.3)
    level -= 20 * (ridge(t, 0.055) + ridge(t - 1, 0.05))
    border = 16 + 44 * ridge(distance - 9.7, 0.85)
    lightness = border + (level - border) * (1 - ramp(distance, 6.7, 7.9))
    blend(lamp, metal(lightness, (-6, 0, 6)), 1 - ramp(distance, 10.8, 11.6))


def apply_lamp(shell, photo, x, y):
    area = np.s_[610:885, 25:280]
    x, y = x[area], y[area]
    upper = curve(HOUSING[:4])
    inner = curve([HOUSING[3], (250, 798), HOUSING[4]], vertical=True)
    lower = curve([HOUSING[7], (70, 750), HOUSING[6], (140, 823), HOUSING[5],
                   (224, 861), HOUSING[4]])
    outer = curve([HOUSING[0], (48, 674), HOUSING[7]], vertical=True)
    outline = np.vstack((upper, inner, lower[::-1], outer[::-1]))
    inset = boundary(outline, x.shape, (25, 610))
    lamp = lamp_backing(photo, x, y, inset)
    for (cx, cy), source, radii in LENSES:
        apply_lens(lamp, photo, x - cx, y - cy, source, radii)
    apply_light_guide(lamp, x, y)
    shell[area] *= (1 - 0.19 * ridge(inset + 0.8, 2.1))[..., None]
    blend(shell[area], lamp, ramp(inset, -0.7, 0.9))

def apply_grille(shell, photo, x, y):
    area = np.s_[900:1010, 115:355]
    x, y = x[area], y[area]
    # 左侧百叶与车号灰板相接，在底部留出实拍中可见的散热片支座。
    top = 909
    source_x = 265 + 315 * np.clip((x - 135) / 209, 0, 1)
    source_y = 1292 - 0.023 * (source_x - 265) + (y - top) * 1.405
    source = sample(photo[:, :, 1], source_x, source_y)
    louver = 11 + 1.18 * np.clip(source, 0, 84)
    louver += np.clip(louver - blur(louver, 1.2), -8, 8) * 0.6
    support = np.vstack((
        [[135, 960], [255, 960]],
        curve([(135, 969), (142, 972), (155, 984), (168, 996), (176, 997),
               (201, 992), (229, 989), (255, 986)])[::-1],
    ))
    margin = boundary(support, x.shape, (115, 900))
    bracket = 76 + 0.27 * np.clip(source, 15, 85) + 10 * ridge(margin - 1.8, 1.3)
    blend(shell[area], metal(bracket), ramp(margin, -0.5, 0.8))
    inset = np.minimum.reduce([x - 135, y - top, 971 - y, 347 - x])
    louver = 22 + (louver - 22) * ramp(inset, 0.4, 2.8)
    louver += 15 * ridge(y - 910.1, 0.7)
    blend(shell[area], metal(louver), ramp(inset, -0.8, 0.9))


def apply_recess(shell, photo, x, y):
    # 只取车钩左侧未被遮挡的机件，实车车钩从 x≈700 开始，避免烘焙入贴图。
    area = np.s_[965:, 244:]
    x, y = x[area], y[area]
    u = 448 + 231 * np.clip((x - 255) / 257, 0, 1)
    v = 1383 + 151 * np.clip((y - 974) / 114, 0, 1)
    colors = sample(photo, u, v)
    detail = 0.67 * colors[:, :, 1] + 0.33 * colors[:, :, 0]
    shadow = detail - blur(detail, 12)
    cavity = 13 + 0.53 * colors[:, :, 1] + np.clip(1.23 * shadow, -5, 36)
    cavity -= 4 * ramp(x, 417, 503)
    inset = np.minimum(x - 255, y - 974)
    cavity *= 0.52 + 0.48 * ramp(inset, 0, 13)
    cavity += 9 * ridge(inset - 3.2, 0.9)
    lip = np.minimum(x - 254, y - 970.8)
    blend(shell[area], metal(44 + 19 * ridge(y - 971.6, 0.5)), ramp(lip, -0.3, 0.6))
    shell[area] *= (1 - 0.35 * ridge(inset + 1, 1.2))[..., None]
    blend(shell[area], metal(cavity, (-2, 0, 3)), ramp(inset, -0.55, 0.55))


def apply_number_plate(front, photo):
    # 字形来自原片，不重排或重绘。四个字在实拍上缘相差约 5 像素。
    y, x = np.mgrid[904:979, 337:687].astype(np.float32) + 0.5
    u = 832.5 + (x - CENTER) * 1.48
    v = 1283.5 - (u - 832.5) * 0.030 + (y - 909) * 1.412
    gray = sample(photo[:, :, 1], u, v)
    baseline = np.interp(u, [580, 675, 735, 825, 938, 1080], [53, 49, 42, 37, 34, 32])
    printing = gray - baseline
    printing += 0.48 * (gray - blur(gray, 1.15))
    plate = 55 + 6 * ridge(x - CENTER, 145) + np.clip(1.44 * printing, -15, 179)
    inset = np.minimum.reduce([x - 344, 680 - x, y - 909, 971 - y])
    plate = 26 + (plate - 26) * ramp(inset, 0.4, 2.9)
    plate += 23 * ridge(y - 910, 0.55)
    blend(front[904:979, 337:687], metal(plate, (-3, 0, 3)), ramp(inset, -0.8, 0.8))


def restore(photo, finish):
    y, x = np.mgrid[:HEIGHT, :CENTER].astype(np.float32) + 0.5
    photo = photo.astype(np.float32)
    finish = finish.astype(np.float32)
    shell = silver_shell(photo, finish, x, y)
    apply_paint(shell, photo, finish, x, y)
    apply_lamp(shell, photo, x, y)
    apply_grille(shell, photo, x, y)
    apply_recess(shell, photo, x, y)
    front = np.concatenate([shell, shell[:, ::-1]], axis=1)
    apply_number_plate(front, photo)
    return np.clip(front, 0, 255).round().astype(np.uint8)


def read_source(file_path, size):
    if file_path.stat().st_size > 200_000:
        raise ValueError(f"{file_path.name} 需要先准备小于 200 KB 的工作副本")
    pixels = cv2.imread(str(file_path), cv2.IMREAD_COLOR)
    if pixels is None or pixels.shape[1::-1] != size:
        raise ValueError(f"{file_path.name} 需要宽高为 {size} 的原始配准尺寸")
    return cv2.cvtColor(pixels, cv2.COLOR_BGR2RGB)


def write_webp(pixels, output):
    bgr = cv2.cvtColor(pixels, cv2.COLOR_RGB2BGR)
    for quality in range(100, 79, -1):
        success, encoded = cv2.imencode(".webp", bgr, [cv2.IMWRITE_WEBP_QUALITY, quality])
        if success and encoded.size < BYTE_LIMIT:
            with output.open("xb") as target:
                target.write(encoded.tobytes())
            print(f"{output.name}  {WIDTH}×{HEIGHT}  {encoded.size} 字节  WebP 质量 {quality}")
            return
    raise ValueError("在可接受清晰度下无法生成小于 199000 字节的贴图")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("photo", type=Path, help="0914 正面实拍工作副本")
    parser.add_argument("finish", type=Path, help="清漆修复样本工作副本")
    parser.add_argument("output", type=Path, help="尚不存在的 .webp 输出文件")
    args = parser.parse_args()
    if args.output.suffix.lower() != ".webp" or args.output.exists():
        parser.error("请使用尚不存在的 .webp 文件名")
    photo = read_source(args.photo, (1488, 1605))
    finish = read_source(args.finish, (1024, 1024))
    write_webp(restore(photo, finish), args.output)


if __name__ == "__main__":
    main()
