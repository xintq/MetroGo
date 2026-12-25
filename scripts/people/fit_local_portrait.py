"""把新人物的正脸配准到已绑定骨骼的头部 UV，保留原眼球、口腔、接缝和发际线。"""
from pathlib import Path
import argparse

import cv2
import numpy as np
from scipy.interpolate import RBFInterpolator

SIZE = 1024
LIMIT = 199000
cv2.setNumThreads(1)


def decode(file):
    if file.stat().st_size > LIMIT:
        raise ValueError(f'输入需要小于 {LIMIT} 字节的独立副本')
    image = cv2.imread(str(file))
    if image is None or image.shape[0] != image.shape[1]:
        raise ValueError(f'头部 UV 必须是可解码的方图 {file}')
    return cv2.resize(image, (SIZE, SIZE), interpolation=cv2.INTER_LANCZOS4)


def save_webp(file, image):
    if file.exists():
        raise FileExistsError(file)
    for quality in range(96, 65, -2):
        ok, data = cv2.imencode('.webp', image, [cv2.IMWRITE_WEBP_QUALITY, quality])
        if ok and len(data) <= LIMIT:
            with file.open('xb') as output:
                output.write(data)
            return
    raise ValueError('在图片大小限制下无法保持清晰度')


def gray(image):
    return cv2.GaussianBlur(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY), (3, 3), .61)


def detail(source, target, center, half, search):
    """以局部亮度的相关峰估计亚像素偏移，忽略全脸色温差。"""
    x, y = center
    width, height = half
    u, v = width + search, height + search
    patch = source[y-height:y+height+1, x-width:x+width+1]
    region = target[y-v:y+v+1, x-u:x+u+1]
    result = cv2.matchTemplate(region, patch, cv2.TM_CCOEFF_NORMED)
    _, score, _, (i, j) = cv2.minMaxLoc(result)

    def peak(line, k):
        if k == 0 or k == len(line)-1:
            return float(k)
        a, b, c = line[k-1:k+2].astype(float)
        return k+.5*(a-c)/min(-1.e-6, a+c-2*b)

    return np.array([peak(result[j], i)-search, peak(result[:, i], j)-search]), score


def features(source, target, search):
    marks = [
        ((440, 286), (36, 16)), ((584, 286), (36, 16)),
        ((491, 364), (16, 14)), ((533, 364), (16, 14)),
        ((512, 414), (41, 12)), ((469, 414), (18, 19)), ((555, 414), (18, 19)),
        ((441, 251), (40, 15)), ((583, 251), (40, 15)),
    ]
    shifts = [detail(source, target, p, radius, search) for p, radius in marks]
    return np.array([p for p, _ in marks]), np.array([d for d, _ in shifts]), np.array([s for _, s in shifts])


def register(plain, candidate):
    target = gray(plain)
    y, x = np.indices((SIZE, SIZE), dtype=np.float32)
    coords = np.stack((x, y), axis=-1)
    moved = coords.copy()
    square = np.linspace(0, SIZE-1, 257)
    grid = np.stack(np.meshgrid(square, square), axis=-1)
    borders = [(u, v) for u in range(312, 713, 40) for v in (168, 539)]
    borders += [(u, v) for u in (310, 714) for v in range(211, 525, 36)]
    result = candidate
    for radius in (36, 10, 5):
        points, shifts, scores = features(target, gray(result), radius)
        valid = (scores > .48) & (np.abs(shifts).max(axis=1) < radius-.5)
        if not valid[:5].all():
            raise ValueError(f'五官位置无法可靠匹配 {scores[:5].round(2)}, {shifts[:5].round(1)}')
        if radius == 36:
            print('初始五官偏差', np.linalg.norm(shifts[:5], axis=1).round(2))
        control = np.vstack((points[valid], borders))
        offset = np.vstack((shifts[valid], np.zeros((len(borders), 2))))
        delta = RBFInterpolator(control, offset, kernel='thin_plate_spline', smoothing=5)
        displacement = delta(grid.reshape(-1, 2)).reshape(grid.shape).astype('f')
        moved += cv2.resize(displacement, (SIZE, SIZE), interpolation=cv2.INTER_CUBIC)
        result = cv2.remap(candidate, moved, None, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    return result, x, y


def cheeks(image):
    centers = [image[320:350, 404:451], image[320:350, 573:620]]
    return np.median(np.concatenate(centers).reshape(-1, 3), axis=0)


def fit(source, generated, destination):
    base = decode(source)
    raw = decode(generated)
    editing, x, y = register(base, raw)
    # 只改绘脸部，颈部、独立眼球、口腔和头发沿用与原网格一致的像素。
    radius = np.hypot((x-512)/180, (y-333)/201)
    weight = np.clip((1.-radius)*3.95, 0, 1)
    weight = weight*weight*(3-2*weight)
    openings = (np.hypot((np.abs(x-512)-72)/39, (y-285)/12)<1) | (np.hypot((x-512)/47, (y-414)/6)<1)
    ink = np.clip((72.-gray(base).astype(float))/46., 0, 1)*openings
    weight *= 1.-cv2.GaussianBlur(ink, (5, 5), .7)
    # 眼线变化太大时保留原眼裂边缘，避免眨眼时把睫毛或眼白画进眼睑。
    points, _, scores = features(gray(base), gray(editing), 8)
    for (cx, cy), score in zip(points[:2], scores[:2]):
        if score < .80:
            # 斜刘海在眼上缘留下的阴影属于发片。连同眉毛保留，防止两层阴影叠在一起。
            distance = np.hypot((x-cx)/80, (y-cy+45)/92)
            blend = np.clip((1.-distance)*3.2, 0, 1)
            weight *= 1.-blend*blend*(3-2*blend)
    color = (cheeks(base)-cheeks(editing)).clip(-33., 33.)
    fixed = editing.astype('f') + color*.77
    fixed += (fixed-cv2.GaussianBlur(fixed, (5, 5), 1.08))*.28
    output = np.clip(np.rint(base+(fixed-base)*weight[:, :, None]), 0, 255).astype('uint8')
    save_webp(destination, output)
    verified = decode(destination)
    _, shifts, scores = features(gray(base), gray(verified), 8)
    maximum = float(np.linalg.norm(shifts[:5], axis=1).max())
    print('成品误差上限', round(maximum, 3), '相关性', scores[:5].round(3))
    print('成品面颊 RGB', cheeks(verified)[::-1].astype(int).tolist(),
          '面部改动均值', round(float(cv2.absdiff(verified, base)[222:446, 402:622].mean()), 2))
    if maximum > 2.5 or min(scores[:5]) < .66:
        raise ValueError('需重新检查面部和网格的配准')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('generated', type=Path)
    parser.add_argument('output', type=Path)
    options = parser.parse_args()
    fit(options.source, options.generated, options.output)
