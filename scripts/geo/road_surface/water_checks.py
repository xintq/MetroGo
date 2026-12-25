"""用水域外环、岛洞和实绘路面检验跨水位置。另测高桩承台与铺装之间的真实间隔。"""

from functools import lru_cache

import numpy as np
import shapely as sh

from rendered import intersect
from surfaces import heights_at, oriented
from survey import read
from waterfront import water_areas


@lru_cache(maxsize=1)
def water_map(api):
    return {
        key: data["water"] for key, data in read(api / "tracks.json").items() if data.get("water")
    }


def water_heights(paving, level, water):
    """斜交时最小高差可位于岸线裁出的新顶点，不能只比较原三角形的三个角。"""
    candidates = paving.tree.query(water, predicate="intersects")
    faces = paving.faces[candidates]
    if not len(faces):
        return
    cuts = sh.intersection(sh.polygons(faces[:, :, [0, 2]]), water)
    area = sh.area(cuts)
    use = area > 1.0e-6
    if not np.any(use):
        return
    xy, owner = sh.get_coordinates(cuts[use], return_index=True)
    gap = heights_at(faces[use][owner], xy) - level
    nearest = np.argmin(gap)
    return dict(
        level=level,
        faces=int(use.sum()),
        vertices=len(xy),
        area=round(float(area[use].sum()), 3),
        minimum=round(float(gap[nearest]), 5),
        closest=xy[nearest].round(3).tolist(),
        low=int(np.count_nonzero(gap < 0.125)),
    )


def road_and_quay(paving, file):
    """交叠多边形上逐顶点求极值。坡顶和两端弧形收边都要在平台上面。"""
    dock = np.fromfile(file, "<f4").reshape(-1, 3, 3).astype(float)
    if not len(dock) or np.any(oriented(dock) < 1.0e-6):
        raise ValueError("高桩承台的顶面模型无效")
    _, _, area, low, high = intersect(dock, paving)
    if not len(area):
        raise ValueError("承台上没有道路铺装")
    return dict(
        plateFaces=len(dock),
        pairs=len(area),
        area=round(float(area.sum()), 3),
        minimum=round(float(low.min()), 6),
        maximum=round(float(high.max()), 6),
        buried=int(np.sum(low < 0.035)),
        detached=int(np.sum(high > 0.93)),
    )


def waterfront(api, key, paving, plan, drawn):
    water = water_map(api).get(key, [])
    pieces = []
    for number, (level, shape) in enumerate(water_areas(dict(water=water))):
        result = water_heights(paving, level, shape)
        if result:
            pieces.append(dict(region=number, **result))
    failures = sum(item["low"] for item in pieces)
    dock = None
    if plan.get("quays"):
        dock = road_and_quay(paving, drawn / (key + ".quay"))
        failures += dock["buried"] + dock["detached"]
    return dict(regions=len(water), pieces=pieces, dock=dock, failures=failures)
