"""补齐道路跨出的 15 级地表，保留已有地图块和接缝。"""

from functools import lru_cache
from math import isqrt
from pathlib import Path
import sys

import numpy as np
import rasterio
from scipy.ndimage import gaussian_filter, map_coordinates

from survey import origin, transform, zone
from waterfront import water_areas

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "chongqing"))
from shoreline import clip


@lru_cache(maxsize=4)
def smoothed_tile(file):
    with rasterio.open(file) as raster:
        grid = np.maximum(0, raster.read(1))
    result = gaussian_filter(grid, 0.58)
    result[grid == 0] = 0
    return result


def heights(folder, east, north):
    """与原图 relief.py 的 Copernicus GLO-30 取样和去噪核保持相同。"""
    lon, lat = transform(3857, 4326)(east.ravel(), north.ravel())
    keys = np.floor(lat).astype(int) * 1000 + np.floor(lon).astype(int)
    out = np.empty(lon.shape, dtype=np.float32)
    for key in np.unique(keys):
        y, x = divmod(int(key), 1000)
        grid = smoothed_tile(folder / "dem" / f"{y}_{x}.tif")
        mask = keys == key
        indices = [(1 - lat[mask] + y) * grid.shape[0], (lon[mask] - x) * grid.shape[1]]
        out[mask] = map_coordinates(grid, indices, order=1, mode="nearest")
    return out.reshape(east.shape)


def borders(col, row, n):
    for i in range(n + 1):
        for x, y in ((0, i), (n, i), (i, 0), (i, n)):
            yield (col * n + x, row * n + y), y * (n + 1) + x


def extend_ground(tiles, line, keys, folder, track):
    """相邻两块使用同一个高程和角点坐标。只在新增地块内部沿 60 米宽度过渡。"""
    if not keys:
        return
    n = isqrt(len(next(iter(tiles.values()))["e"])) - 1
    half = 20037508.342789244
    step = 2 * half / (2**15)
    offset = origin(tiles, zone(line))
    project = transform(3857, zone(line))
    waters = list(water_areas(track))
    shared = {}
    corners = {}

    def remember(key, tile):
        col, row = map(int, key.split("-"))
        for point, i in borders(col, row, n):
            shared[point] = tile["e"][i]
        for point, i in borders(col, row, 1):
            corners[point] = tile["c"][2 * i : 2 * i + 2]

    for key, tile in tiles.items():
        if len(tile["e"]) != (n + 1) ** 2:
            raise ValueError(f"{line} 的地表网格精度不匹配")
        remember(key, tile)
    for key in sorted(keys):
        if key in tiles:
            raise ValueError(f"{line} 已经有地块 {key}")
        col, row = map(int, key.split("-"))
        west, north = col * step - half, half - row * step
        points = []
        for x, y in ((0, 0), (1, 0), (0, 1), (1, 1)):
            xy = np.array(project(west + step * x, north - step * y)) * [1, -1]
            local = (xy - offset).round(2).tolist()
            points.extend(corners.get((col + x, row + y), local))
        along = np.arange(-8, n + 9) / n
        east, pole = np.meshgrid(west + step * along, north - step * along)
        original = gaussian_filter(heights(folder, east, pole), n / 92)[8:-8, 8:-8]
        samples = np.rint(original * 5).astype(int).ravel()
        fixed = {i: shared[p] for p, i in borders(col, row, n) if p in shared}
        correction = np.zeros_like(original)
        for i, value in fixed.items():
            y, x = divmod(i, n + 1)
            correction[y, x] = value - samples[i]
        # 只将相邻地块已经开挖的坡面收进新地表，不改动原路基和楼脚。
        grid = samples.reshape(n + 1, n + 1)
        edge_cells = n // 16
        for d in range(1, edge_cells + 1):
            weight = 1 - d / (edge_cells + 1)
            grid[d, d:-d] += np.rint(weight * correction[0, d:-d]).astype(int)
            grid[n - d, d:-d] += np.rint(weight * correction[n, d:-d]).astype(int)
            grid[d + 1 : -d - 1, d] += np.rint(weight * correction[d + 1 : -d - 1, 0]).astype(int)
            grid[d + 1 : -d - 1, n - d] += np.rint(weight * correction[d + 1 : -d - 1, n]).astype(
                int
            )
        for i, value in fixed.items():
            samples[i] = value
        tile = dict(c=points, e=samples.tolist(), b=[], t=[], r=[])
        shoreline = clip(tile, waters)
        if shoreline is not None:
            tile["shore"] = shoreline[0]
        tiles[key] = tile
        remember(key, tile)
