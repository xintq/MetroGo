"""在停车区的实际外轮廓内排整行泊位，保证车头前留有通道。"""

import numpy as np
import shapely as sh

from surfaces import heights_at


PERPENDICULAR = (2.6, 5.2, 5.0)
PARALLEL = (6.2, 2.6, 3.0)


def local_surface(mark):
    """转到停车区长、短边坐标系。保留真实孔洞和 WebGL 上传精度。"""
    ox, oz, u, v, *_ = mark["frame"]
    vertices = np.asarray(mark["vertices"]).reshape(-1, 3) * [1 / 256, 0.001, 1 / 256]
    vertices[:, 1] += 0.032
    xyz = vertices.astype(np.float32).astype(float)
    xyz[:, [0, 2]] = (xyz[:, [0, 2]] - [ox, oz]) @ np.array([[u, -v], [v, u]])
    faces = xyz[np.asarray(mark["faces"]).reshape(-1, 3)]
    index = sh.STRtree(sh.polygons(faces[:, :, [0, 2]]))
    return faces, index


def layout(outline, doors, *, terrace=False, parallel=False):
    """相向的两排共用一条车道。以完整可用数和相邻车位数选择行列位置。"""
    left, top, right, bottom = outline.bounds
    pitch, depth, aisle = PARALLEL if parallel else PERPENDICULAR
    pair = depth * 2 + aisle + 0.6
    starts = np.arange(left + pitch / 2 + 0.16, right, pitch)
    if not len(starts) or bottom - top < depth + aisle:
        return np.empty((0, 3))
    sh.prepare(outline)
    ranked = (-1, -1)
    best = np.empty((0, 3))
    # 行在通道两侧交替分布。窄场地也能只画一排。
    jump = depth + aisle
    for offset in np.arange(0.0, pair, 0.5):
        bands = np.arange(top + depth / 2 + 0.16 - pair + offset, bottom, pair)
        t = np.r_[bands, bands + jump]
        facing = np.repeat([1, -1], len(bands))
        keep = (t > top) & (t < bottom)
        t, facing = t[keep], facing[keep]
        if not len(t):
            continue
        x, y = np.meshgrid(np.r_[starts, starts + pitch / 2], t)
        sign = np.broadcast_to(facing[:, None], x.shape)
        # 计算车位、摆正车辆所需的前方通道。不可跨过树池、路缘或切角。
        half = pitch / 2 + 0.002
        boxes = sh.box(x - half, y - depth / 2 - 0.002, x + half, y + depth / 2 + 0.002)
        free = sh.covers(outline, boxes)
        free &= sh.covers(
            outline, sh.box(x - half, y, x + half, y + sign * (depth / 2 + aisle + 0.002))
        )
        if len(doors):
            free &= ~sh.dwithin(boxes, sh.multipoints(doors), 1.45)
        if terrace:
            # 学苑广场靠南一边是步道抵达的通道，另一边才是泊位。
            free &= sign == np.sign(doors[0, 1])
        for mask, a, b, d in zip(
            *(np.split(grid, 2, axis=1) for grid in (free, x, y, sign)), strict=True
        ):
            score = (int(mask.sum()), int(np.sum(mask[:, 1:] & mask[:, :-1])))
            if score > ranked:
                ranked = score
                best = np.column_stack((a[mask], b[mask], d[mask]))
    return np.rint(best * [1000, 1000, 2 if parallel else 1]).astype(int)


def flat_seats(bays, faces, index, seed):
    """仅在完整底盘内各三角面与拟合平面的差值均小于 5 毫米时放车。"""
    if not len(bays):
        return []
    centers = bays[:, :2] * 0.001
    stable = np.random.default_rng(abs(seed))
    take = stable.permutation(len(bays))
    cars = []
    target = min(12, max(1, round(0.36 * len(bays))))
    for k in take:
        x, z = centers[k]
        # 车身顺横坡侧倾后，后视镜比轮胎外沿更宽。连同后视镜和号牌留在泊位内。
        width, depth = (2.57, 1.27) if abs(bays[k, 2]) == 2 else (1.27, 2.57)
        body = sh.box(x - width, z - depth, x + width, z + depth)
        nearby = index.query(body, predicate="intersects")
        cuts = sh.intersection(index.geometries[nearby], body)
        if abs(sh.area(cuts).sum() - body.area) > 1e-5:
            continue
        xy, own = sh.get_coordinates(cuts, return_index=True)
        heights = heights_at(faces[nearby[own]], xy)
        basis = np.column_stack((np.ones(len(xy)), xy - centers[k]))
        fit = np.linalg.lstsq(basis, heights, rcond=None)[0]
        values = np.rint(fit * [1000, 100000, 100000]).astype(int)
        seat = values * [0.001, 0.00001, 0.00001]
        if np.linalg.norm(seat[1:]) > 0.085 or np.max(abs(heights - basis @ seat)) > 0.005:
            continue
        cars.append([int(k), *values.tolist()])
        if len(cars) >= target:
            break
    return cars


def parking_layout(mark):
    faces, index = local_surface(mark)
    outline = sh.union_all(index.geometries)
    ox, oz, u, v, *_ = mark["frame"]
    entrances = np.array([walk["ends"][-2:] for walk in mark.get("walks", [])]).reshape(-1, 2)
    doors = (entrances - [ox, oz]) @ np.array([[u, -v], [v, u]])
    terrace = mark.get("terrace", False)
    if terrace and not len(doors):
        raise ValueError("坡地车场未与支路连接")
    # 车行道会把一块停车场分成数片。窄长地带用顺向泊位，不能在树池上画半排线。
    groups = []
    for part in sh.get_parts(outline):
        rows = layout(part, doors, terrace=terrace)
        if not terrace:
            parallel = layout(part, doors, parallel=True)
            if len(parallel) > len(rows):
                rows = parallel
        groups.append(rows)
    bays = np.concatenate(groups).astype(int)
    cars = flat_seats(bays, faces, index, mark["way"])
    return dict(bays=bays.tolist(), parked=cars)
