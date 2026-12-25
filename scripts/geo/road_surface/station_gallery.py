"""两端都位于地表以上的短明洞，接成有完整路面和覆土的通道。"""

import numpy as np
from station_clearance import band
from station_furniture import millimeters


def opening_band(portal):
    return np.asarray(portal["floor"]).reshape(-1, 6) * 0.001


def connect_gallery(pair, space):
    if any(p["mode"] != "ramp" or p["covered"] for p in pair):
        return
    first, last = pair
    if first["height"] != last["height"] or first["compact"] != last["compact"]:
        return
    a, b = map(opening_band, pair)
    # 从两端各保留一段斜接，进入直线后改用同一个轴向和横向，消除中间的反向盲板。
    if min(len(a), len(b)) < 3:
        return
    half = np.linalg.norm(a[1, 3:5])
    if abs(np.linalg.norm(b[1, 3:5]) - half) > 0.003:
        return
    for start in range(1, min(len(a), len(b))):
        p, q = a[start, :3], b[start, :3]
        left, right = p[[0, 2]], q[[0, 2]]
        length = np.linalg.norm(right - left)
        if length < 3.0 or length > 65.0 or abs(q[1] - p[1]) > length * 0.14:
            continue
        axis = (right - left) / length
        across = axis[[1, 0]] * [-1.0, 1.0]
        if a[start, 3:5] @ across < half - 0.001 or b[start, 3:5] @ across > -half + 0.001:
            continue
        if any(
            abs(s[start, 1] - s[start - 1, 1]) + 0.5 * abs(s[start - 1, 5])
            > 0.18 * np.linalg.norm(s[start, [0, 2]] - s[start - 1, [0, 2]])
            for s in (a, b)
        ):
            continue
        width = (
            half
            + max(t["clearance"] for t in pair) * 0.001
            + (0.164 if first["compact"] else 0.36)
            + 0.022
        )
        low = min(p[1], q[1]) - 1.0
        high = max(p[1], q[1]) + first["height"] * 0.001 + 2.35
        corridor = band(left, right, -width - 0.14, width + 0.14, 0.29, 0.29)
        if not space.through(corridor, low, high, False):
            continue
        if space.hits(corridor, lambda samples: np.full(len(samples), low), -4.25, high - low):
            continue
        stations = np.linspace(p, q, 1 + int(np.ceil(length / 0.25)))
        points = (
            stations[:, None, [0, 2]]
            + across[None, None, :] * np.linspace(-half, half, 13)[None, :, None]
        )
        ground = space.land.observe(points)[0]
        if (ground.max(axis=1) > stations[:, 1] - 0.12).any():
            continue
        # 按两侧的可用坡宽放坡，前后半段共用断面，不在洞顶中央放第二个坡脚。
        floor = min(float(ground.min()), low) - 5
        margins = []
        for side in (-1, 1):
            spread = 0.0
            for extra in (12.4, 10.4, 8.2, 6.6, 4.9, 3.2, 2.1, 1.32, 0.82, 0.39, 0.17, 0.08):
                shape = band(left, right, width * side, (width + extra) * side)
                if not space.through(shape, floor, high, False):
                    continue
                if space.hits(
                    shape, lambda samples: np.full(len(samples), floor), 0.0, high - floor
                ):
                    continue
                spread = extra
                break
            margins.append(spread)
        if sum(margins) < 1.0:
            continue
        join = millimeters((p + q) * 0.5)
        for i, (portal, edge) in enumerate(zip(pair, (a, b), strict=True)):
            rows = edge[: start + 1].copy()
            rows[-1, 3:5] = across * half * (1 - 2 * i)
            rows[-1, 5] = 0.0
            portal["floor"] = millimeters(rows)
            portal["inner"] = join
            portal["through"] = True
            grade = (q[1] - p[1]) * (1 - 2 * i) / length
            finish = max(0.2, 0.25 - grade * 6.1)
            portal["bank"] = millimeters(
                [finish, length * 0.5, 0.0, width, margins[i], margins[1 - i], 1.29]
            )
        return band(left, right, -width - margins[0], width + margins[1]), floor, high
