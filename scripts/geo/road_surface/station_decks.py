"""站外高差大的桥面和引道按地图原始节点单独放样。"""

import numpy as np
from survey import grid_delta, interpolate, tile_points
from streets import norm
from survey import smooth
from bake import pack
from upper_streets import supports
from scipy.interpolate import PchipInterpolator


def deck(tile, title, ways, rows, knots, depth):
    source = np.asarray([tile["r"][i][:8] for i in rows])
    assert np.all(source[1:, [1, 3]] == source[:-1, [4, 6]]), title
    assert np.ptp(source[:, 0]) == np.ptp(source[:, 7]) == 0
    xy = np.concatenate([source[:, [1, 3]], source[-1:, [4, 6]]])
    stations = np.r_[0, np.cumsum(norm(np.diff(xy, axis=0)))]
    length = round(float(stations[-1]), 2)

    points = np.array(knots, float)
    points[-1, 0] = stations[-1]
    heights = PchipInterpolator(*points.T)(stations)
    flags = np.full(len(stations), 16 + 32 + 64 + 128)
    flags[[0, -1]] += 1
    packed = np.column_stack((xy[:, 0] * 100, heights * 100, xy[:, 1] * 100, stations * 100, flags))
    span = dict(
        way=ways[0], at=round(length * 0.5, 2), **{"from": 0}, to=length, depth=depth, piers=[]
    )
    width = float(source[0, 0])
    return dict(
        name=title,
        ref="",
        rank=3,
        lanes=abs(int(source[0, 7])),
        one=bool(source[0, 7] > 0),
        width=width,
        speed=50,
        dirt=False,
        bridge=True,
        overpass=span,
        points=np.rint(packed).astype(int).ravel().tolist(),
        rows=rows,
        sources=ways,
    )


def patch(tile, x, z, radius, feather, base, across, down):
    delta = grid_delta(tile)
    d = tile["slopes"]["divisions"]
    n = d * 64
    from survey import tile_uv

    uv = tile_uv(tile["c"], np.array([[x, z]]))[0]
    cx, cz = np.rint(uv * n).astype(int)
    reach = int((radius + feather) * n / 1670) + 3
    j, i = np.mgrid[
        max(0, cz - reach) : min(n + 1, cz + reach + 1),
        max(0, cx - reach) : min(n + 1, cx + reach + 1),
    ].reshape(2, -1)
    coords = tile_points(tile["c"], i / n, j / n)
    dx, dz = (coords - [x, z]).T
    native = interpolate(np.asarray(tile["e"]).reshape(65, 65), np.column_stack((i, j)) / n) * 0.2
    goal = base + across * dx + down * dz
    weight = np.clip(1.0 - (np.hypot(dx, dz) - radius) / feather, 0.0, 1.0)
    weight = weight**2 * (3.0 - 2.0 * weight)
    delta[j, i] = np.rint((goal - native) * 100 * weight + (1 - weight) * delta[j, i])
    pack(tile, delta, d)


def flush_to_head(tile, road):
    # 两个车道外沿中，只有同一横断面上的坡度归零。沿纵轴使用对应桥面的切线。
    from survey import tile_uv

    delta = grid_delta(tile)
    d = tile["slopes"]["divisions"]
    n = d * 64
    p = np.asarray(road["points"]).reshape(-1, 5) * 0.01
    for side in [0, -1]:
        a, b = p[[0, 1] if side == 0 else [-1, -2]]
        edge = a[[0, 2]]
        dx = b[[0, 2]] - edge
        step = np.linalg.norm(dx)
        dx /= step
        grade = (b[1] - a[1]) / step
        uv = tile_uv(tile["c"], edge[None])[0]
        cx, cz = np.rint(uv * n).astype(int)
        j, i = np.mgrid[
            max(0, cz - 10) : min(n + 1, cz + 11), max(0, cx - 10) : min(n + 1, cx + 11)
        ].reshape(2, -1)
        coords = tile_points(tile["c"], i / n, j / n)
        along = (coords - edge) @ dx
        across = abs((coords - edge) @ (dx[::-1] * [-1.0, 1.0]))
        native = (
            interpolate(np.asarray(tile["e"]).reshape(65, 65), np.column_stack((i, j)) / n) * 0.2
        )
        current = native + delta[j, i] * 0.01
        goal = a[1] - 0.12 + grade * along
        weight = np.minimum(
            np.clip((13.0 - abs(along)) / 6.0, 0.0, 1.0),
            np.clip((road["width"] * 0.5 + 7.86 - across) / 2.16, 0.0, 1.0),
        )
        # 在桥面正下方留出最小余量。远离桥洞后接回原有山谷或堤岸。
        if road["width"] < 8.0:
            narrow = np.clip((9.5 - across) / 1.31, 0.0, 1.0)
            weight = np.minimum(weight, narrow)
        ground = current + (goal - current) * weight
        hide = (across < road["width"] * 0.5 + 6.05) & (along > 0) & (along < 15.0)
        ground[hide] = np.minimum(ground[hide], goal[hide])
        delta[j, i] = np.rint((ground - native) * 100)
    pack(tile, delta, d)


def jurenba(site):
    name = "14-13046-6770"
    tile = site["tiles"][name]
    # 沿溪路在山坡上与港通大道相接，桥台与下方峡谷分别定高。
    delta = grid_delta(tile)
    n = len(delta) - 1
    u, v = (p.ravel() / n for p in np.meshgrid(np.arange(n + 1), np.arange(n + 1)))
    x, z = tile_points(tile["c"], u, v).T
    weight = (
        smooth((22.0 - abs(x + 438.38 - (z - 95.07) * 0.045)) / 14.0)
        * smooth((z + 72.0) / 43.0)
        * smooth((91.0 - z) / 15.0)
    )
    goal = 353.87 - 0.085 * (z - 87) + 0.035 * (x + 438)
    current = (
        interpolate(np.asarray(tile["e"]).reshape(65, 65), np.column_stack((u, v))) * 0.2
        + delta.ravel() * 0.01
    )
    delta += np.rint((goal - current) * 100 * weight).reshape(delta.shape).astype(np.int16)
    pack(tile, delta, 8)
    patch(tile, -438.38, 95.07, 9.0, 12.0, 353.60, 0.085, -0.028)
    patch(tile, -437.19, 112.14, 9.0, 12.0, 353.17, 0.085, -0.028)
    patch(tile, -725.81, 104.63, 9.0, 22.0, 339.12, -0.074, -0.021)
    patch(tile, -734.97, 121.31, 9.0, 22.0, 339.54, -0.061, -0.024)
    north = deck(
        tile,
        "举人坝大桥北幅",
        [993861757, 993861759],
        [*range(261, 264), *range(172, 177), *range(695, 706), *range(614, 619)],
        [(0, 353.72), (44, 350.04), (133, 347.18), (205, 344.26), (255, 341.42), (-1, 339.24)],
        1.48,
    )
    south = deck(
        tile,
        "举人坝大桥南幅",
        [993861758, 993861760],
        [*range(547, 552), *range(706, 717), *range(177, 182), *range(264, 267)],
        [(0, 339.66), (50, 342.47), (116, 345.39), (196, 348.15), (259, 350.46), (-1, 353.29)],
        1.48,
    )
    decks = [north, south]
    for road in decks:
        flush_to_head(tile, road)
    tile["stationDecks"] = decks
    supports(site["tiles"], site, decks, {k for p in decks for k in p["rows"]}, name)
