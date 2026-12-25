"""对已导出的桥墩、灯臂与标志牌检查隧道内景。依据真实实体矩阵，不依赖支座选址逻辑。"""

import numpy as np
import shapely as sh
from scipy.spatial import cKDTree

from portal_supports import transforms
from rendered import FaceIndex, models, rails
from solids import unit_shape, vertical_range
from surfaces import compare, oriented


def inside_bore(lining, floor, matrices, kind):
    """逐个实物检查从拱底至拱顶的空间，包括整个穿过隧道、两端都在洞外的柱子。"""
    points, indices = unit_shape(kind)
    centers = matrices[:, 3, :3]
    reach = np.abs(matrices[:, :3, :3]).sum(axis=1) * 0.5
    low, high = centers - reach, centers + reach
    i, j = lining.tree.query(sh.box(low[:, 0], low[:, 2], high[:, 0], high[:, 2]))
    bottom = floor[:, :, 1].min(axis=1)
    near = (low[i, 1] < lining.hi[j, 1] - 0.02) & (high[i, 1] > bottom[j] + 0.01)
    i, j = i[near], j[near]
    failed = np.zeros(len(matrices), bool)
    for start in range(0, len(i), 2700):
        chosen = i[start : start + 2700]
        owner = j[start : start + 2700]
        xyz = points @ matrices[chosen, :3, :3] + centers[chosen, None]
        faces = xyz[:, indices].reshape(-1, 3, 3)
        used = np.flatnonzero(oriented(faces) > 1.0e-9)
        entity = used // len(indices)
        area, under, _ = compare(faces, lining.faces, used, owner[entity])
        _, _, above = compare(faces, floor, used, owner[entity])
        deep = np.full(len(chosen), np.inf)
        tall = np.full(len(chosen), -np.inf)
        size = np.zeros(len(chosen))
        np.minimum.at(deep, entity, under)
        np.maximum.at(tall, entity, above)
        np.add.at(size, entity, area * 0.5)
        hit = (deep < -0.025) & (tall > 0.01) & (size > 0.00008)
        failed[chosen[hit]] = True
    return np.flatnonzero(failed)


def fixtures(filename, roof, floor):
    lining = FaceIndex(roof)
    tested = conflicts = 0
    samples = []
    for kind in (2, 3, 4):
        batches = [items for _, _, items in models(filename, (kind,))]
        if not batches:
            continue
        matrices = np.vstack(batches).reshape(-1, 4, 4).astype(float)
        bad = inside_bore(lining, floor, matrices, kind)
        tested += len(matrices)
        conflicts += len(bad)
        for index in bad[: max(0, 10 - len(samples))]:
            center = matrices[index, 3, :3].round(3)
            dimensions = np.linalg.norm(matrices[index, :3, :3], axis=1).round(3)
            samples.append([kind, *center.tolist(), *dimensions.tolist()])
    return tested, conflicts, samples


def verify_bents(filename, paving, bents):
    """直接回查实绘矩阵，避免支座数据已下发、分块或桥头标志却把整座门架漏画。"""
    parts = [part for _, _, group in bents for part in group]
    if not parts:
        return dict(count=0, members=0, missing=0, conflicts=0)
    if any(not any(part[-1] == 0 for part in group) for _, _, group in bents):
        raise ValueError("桥隧交叉断面缺少落地柱")
    expected = transforms(parts)
    batches = [items for _, _, items in models(filename, (2,))]
    result = dict(count=len(bents), members=len(parts), missing=len(parts), conflicts=0)
    if not batches:
        return result
    boxes = np.vstack(batches).reshape(-1, 4, 4).astype(float)
    _, index = cKDTree(boxes[:, 3, :3]).query(expected[:, 3, :3])
    found = np.max(abs(boxes[index] - expected), axis=(1, 2)) < 0.00001
    selected = boxes[np.unique(index[found])]
    result["missing"] -= len(selected)
    result["conflicts"] = sum(1 for _ in vertical_range(selected, 2, paving, 4.2))
    return result


def exterior_clearance(filename, corridor):
    """露天段两股列车的扫过范围。轨面以下也要给跨座式单轨的转向架留出空间。"""
    strip, meta = rails(corridor)
    active = meta[:, 0] < 3
    track, meta = strip[active], meta[active]
    samples = []
    checked = conflicts = 0
    if len(track):
        depth = 1.90 if meta[0, 0] == 1 else 0.58
        track[:, :, 1] -= depth
        envelope = FaceIndex(track)
        for kind in (2, 3, 4):
            batches = [items for _, _, items in models(filename, (kind,))]
            if not batches:
                continue
            matrices = np.vstack(batches).reshape(-1, 4, 4).astype(float)
            checked += len(matrices)
            hits = set()
            for i, j, low, high, _ in vertical_range(matrices, kind, envelope, depth + 5.94):
                if i in hits:
                    continue
                hits.add(i)
                if len(samples) < 12:
                    samples.append(
                        [
                            kind,
                            *matrices[i, 3, :3].round(3).tolist(),
                            *meta[j].tolist(),
                            round(float(low - depth), 4),
                            round(float(high - depth), 4),
                        ]
                    )
            conflicts += len(hits)
    return dict(faces=len(track), tested=checked, conflicts=conflicts, samples=samples)
