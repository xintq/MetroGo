"""沿整根门式桥墩横梁量取桥面底限和下层车道净空，含与它斜交的另一幅道路。"""

import numpy as np
import shapely as sh

from rendered import models
from surfaces import heights_at


def frame_limits(paving, index, ends, top):
    # 盖梁比两侧柱心各宽出 0.805 米，纵向最宽 1.77 米。额外预留 1 厘米取整余量。
    length = np.linalg.norm(ends[1] - ends[0])
    axis = (ends[1] - ends[0]) / length
    cross = axis[[1, 0]] * [-1, 1]
    center = ends.mean(axis=0)
    span = axis * (length * 0.5 + 0.815)
    edge = cross * 0.895
    polygon = sh.Polygon(
        [center - span - edge, center - span + edge, center + span + edge, center + span - edge]
    )
    ids = index.query(polygon)
    faces = paving.faces[ids]
    clips = sh.intersection(sh.polygons(faces[:, :, [0, 2]]), polygon)
    valid = sh.area(clips) > 0.00002
    xy, src = sh.get_coordinates(clips[valid], return_index=True)
    levels = heights_at(faces[valid][src], xy)
    deck = levels[levels > top - 2]
    below = levels[levels <= top - 2]
    if not len(deck):
        raise ValueError("门式桥墩上方没有桥面")
    return float(deck.min()), float(below.max()) if len(below) else None


def beam_top(deck, below, nominal):
    """按桥面最低点收低盖梁，保留桥面支承高度及桥下行车余量。"""
    top = min(nominal, deck - 0.15)
    if deck - top > 0.87 or (below is not None and top - 0.76 - below < 4.23):
        return None
    return top


def verify_frames(filename, paving, frames):
    rows = np.asarray(frames, float).reshape(-1, 9)
    records = []
    if not len(rows):
        return dict(count=0, failures=0, records=records)
    blocks = [data for _, _, data in models(filename, (2,))]
    boxes = np.vstack(blocks).astype(float).reshape(-1, 4, 4)
    size = np.linalg.norm(boxes[:, :3, :3], axis=2)
    active = (abs(size[:, 1] - 0.76) < 0.001) & (abs(size[:, 2] - 1.64) < 0.001)
    beams = boxes[active]
    failures = 0
    for row in rows:
        ends = row[[2, 3, 5, 6]].reshape(2, 2) * 0.001
        top = row[8] * 0.001
        middle = ends.mean(axis=0)
        expected = np.array([middle[0], top - 0.38, middle[1]])
        matched = np.flatnonzero(np.max(abs(beams[:, 3, :3] - expected), axis=1) < 0.005)
        if len(matched) != 1:
            raise ValueError(
                f"{filename.stem} 未找到对应的唯一实绘盖梁 {int(row[0])}/{int(row[1])}"
            )
        model = beams[matched[0]]
        axis = model[0, :3]
        width = np.linalg.norm(axis)
        original_span = np.linalg.norm(ends[1] - ends[0])
        if abs(width - original_span - 1.55) > 0.004:
            raise ValueError("实绘盖梁与柱心间距不符")
        center = model[3, [0, 2]]
        half = axis[[0, 2]] * (original_span / width * 0.5)
        measured = np.stack((center - half, center + half))
        crest = model[3, 1] + model[1, 1] * 0.5
        deck, floor = frame_limits(paving, paving.tree, measured, crest)
        cover = float(deck - crest)
        headroom = None if floor is None else float(crest - 0.76 - floor)
        if cover < 0.12 or cover > 0.88 or (headroom is not None and headroom < 4.2):
            failures += 1
        records.append(
            dict(
                road=int(row[0]),
                index=int(row[1]),
                width=round(float(width), 3),
                cover=round(cover, 5),
                headroom=None if headroom is None else round(headroom, 5),
            )
        )
    return dict(count=len(records), failures=failures, records=records)
