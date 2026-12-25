"""从发布的四角坐标恢复 UTM 原点，统一驾驶、站区和两个高程产品的坐标系。"""
from functools import lru_cache
import gzip
from pathlib import Path
import math

import numpy as np
import orjson
from pyproj import Transformer
import rasterio
from scipy.ndimage import map_coordinates
from scipy.spatial import cKDTree


def read(file_name: Path):
    data = file_name.read_bytes()
    if data.startswith(b"\x1f\x8b"):
        data = gzip.decompress(data)
    return orjson.loads(data)


def save(file_name: Path, data):
    raw = orjson.dumps(data, option=orjson.OPT_SERIALIZE_NUMPY | orjson.OPT_NON_STR_KEYS)
    tmp = file_name.with_suffix(".baking")
    tmp.write_bytes(gzip.compress(raw, 6, mtime=0))
    tmp.replace(file_name)


def smooth(x):
    weight = np.clip(x, 0, 1)
    return weight * weight * (3 - 2 * weight)


def station_id(places, line, station):
    group = "dltram" if line.get("kind") == "tram" else line["city"]
    return places[group + "-" + station["name"]]["point"]


@lru_cache(maxsize=4)
def transform(source, target):
    return Transformer.from_crs(source, target, always_xy=True).transform


def zone(line):
    return 32648 if line.startswith("cq") else 32651


def origin(tiles, epsg):
    """坐标取东向、南向为正，单位为米。四舍五入误差至多 5 厘米。"""
    keys = [list(map(int, key.split("-"))) for key in tiles]
    zoom = keys[0][0] if len(keys[0]) == 3 else 15
    grid = np.array(keys)[:, -2:] / 2**zoom
    lon = grid[:, 0] * 360 - 180
    lat = np.rad2deg(np.arctan(np.sinh(np.pi * (1 - 2 * grid[:, 1]))))
    east, north = transform(4326, epsg)(lon, lat)
    local = np.array([tile["c"][:2] for tile in tiles.values()])
    offsets = np.column_stack((east, -north)) - local
    if np.ptp(offsets, axis=0).max() > .103:
        raise ValueError("地块平面坐标不一致")
    return offsets.mean(axis=0)


class Terrain:
    """GLO-30 含屋顶和树冠，FABDEM 为同源的去地物模型。二者都不是工程标高。"""
    def __init__(self, folder):
        self.folder = folder

    @lru_cache(maxsize=8)
    def raster(self, group, x, y):
        with rasterio.open(self.folder / group / f"{y}_{x}.tif") as src:
            values = src.read(1)
            if src.nodata is not None:
                values[values == src.nodata] = 0
            return values, ~src.transform

    def heights(self, points, epsg, group):
        lon, lat = transform(epsg, 4326)(points[:, 0], -points[:, 1])
        out = np.zeros(len(points))
        ids = np.floor(lat).astype(int) * 1000 + np.floor(lon).astype(int)
        for key in np.unique(ids):
            y, x = divmod(int(key), 1000)
            if (y, x) == (38, 122):  # 完全在海上的空幅
                continue
            values, inv = self.raster(group, x, y)
            chosen = ids == key
            col, row = inv * (lon[chosen], lat[chosen])
            out[chosen] = map_coordinates(values, (row - .5, col - .5), order=1, mode="nearest")
        return out

    def reference(self, points, epsg):
        # 相邻约一个原生像元的坡面也必须支持高差，单一屋顶或树冠尖峰不作为抬升证据。
        offsets = np.array([[0, 0], [25, 0], [-25, 0], [0, 29], [0, -29]])
        samples = (points[:, None] + offsets).reshape(-1, 2)
        ground = self.heights(samples, epsg, "fabdem").reshape(-1, 5)
        surface = self.heights(points, epsg, "dem")
        stable = .55 * ground[:, 0] + .45 * np.median(ground, axis=1)
        return np.minimum(stable, surface + .5), surface


class Axis:
    """把真实的投影平面点定位到正向测绘里程。左正右负，不使用 GCJ 经纬度作采样。"""
    def __init__(self, key, track, tiles, stops):
        self.key = key
        self.parallel = None
        self.epsg = zone(key)
        self.offset = origin(tiles, self.epsg)
        self.stops = stops
        self.meters = np.array(track["at"], dtype=float)
        self.end = self.meters[-1]
        xy = np.cumsum(np.array(track["d"]).reshape(-1, 2), axis=0) * .01
        xy = np.vstack(([0., 0.], xy)) + self.offset
        marks = np.linspace(0, self.end, len(xy))
        self.at = np.linspace(0, self.end, 1 + math.ceil(self.end / 2))
        self.xy = np.column_stack([np.interp(self.at, marks, v) for v in xy.T])
        self.h = np.interp(self.at, marks, np.array(track["h"]) * .01)
        tangent = np.gradient(self.xy, axis=0)
        self.tangent = tangent / np.linalg.norm(tangent, axis=1)[:, None]
        self.left = self.tangent[:, [1, 0]] * [1, -1]
        self.tree = cKDTree(self.xy)
        sections = np.asarray(track["sections"])
        kinds = sections[np.searchsorted(sections[:, 0], self.at, side="right") - 1, 1]
        self.visible = kinds != 0
        self.gap = np.min(abs(self.at[:, None] - self.meters[stops]), axis=1)
        # 终点站外按实际距离退坡，防止切线延长到整座山。
        self.zone = cKDTree(self.xy[self.gap <= (780 if key == "dl202" else 515)])

    def locate(self, points):
        distance, idx = self.tree.query(points)
        delta = points - self.xy[idx]
        shift = np.sum(delta * self.tangent[idx], axis=1)
        side = np.sum(delta * self.left[idx], axis=1)
        return self.at[idx] + shift, side, self.h[idx], distance, idx

    def in_station_band(self, meter, distance, index):
        """楼栋中心的 450 米边界按投影后的里程判定，避免 2 米定位网格在边界遗漏或重复统计。"""
        stops = self.meters[self.stops]
        gap = np.min(abs(np.asarray(meter)[..., None] - stops), axis=-1)
        return (distance <= 200) & (gap <= 450) & self.visible[index]

    def normal_points(self, at, lateral):
        idx = np.clip(np.rint(at * (len(self.at) - 1) / self.end).astype(int), 0, len(self.at) - 1)
        center = self.xy[idx] + (at - self.at[idx])[:, None] * self.tangent[idx]
        return center + lateral[:, None] * self.left[idx]


def tile_uv(corners, points):
    a, b, c, d = np.asarray(corners).reshape(4, 2)
    inv = np.linalg.inv(np.column_stack((b - a, c - a)))
    initial = (points - a) @ inv.T
    skew = inv @ (d - b - c + a)
    uv = initial
    for _ in range(3):
        uv = initial - (uv[:, 0] * uv[:, 1])[:, None] * skew
    return uv


def tile_points(corners, u, v):
    a, b, c, d = np.asarray(corners).reshape(4, 2)
    return a + u[:, None] * (b - a) + v[:, None] * (c - a) + (u * v)[:, None] * (a + d - b - c)


def interpolate(grid, uv):
    side = grid.shape[0] - 1
    pos = np.clip(uv, 0, 1) * side
    ij = np.minimum(side - 1, pos.astype(int))
    u, v = (pos - ij).T
    i, j = ij.T
    return (np.maximum(0, 1-u-v) * grid[j, i] + np.minimum(u, 1-v) * grid[j, i+1]
            + np.minimum(v, 1-u) * grid[j+1, i] + np.maximum(0, u+v-1) * grid[j+1, i+1])


def grid_delta(tile):
    side = math.isqrt(len(tile["e"])) - 1
    divisions = tile["slopes"]["divisions"]
    result = np.zeros((side*divisions + 1, side*divisions + 1), dtype=np.int16)
    for cell, deltas in tile["slopes"]["cells"].items():
        row, col = divmod(int(cell), side)
        j, i = row * divisions, col * divisions
        result[j:j+divisions+1, i:i+divisions+1] = np.asarray(deltas).reshape(divisions+1, divisions+1)
    return result


def elevations(tiles, points):
    out = np.full(len(points), np.nan)
    for tile in tiles.values():
        corners = np.asarray(tile["c"]).reshape(4, 2)
        inside = ((points >= corners.min(axis=0) - .01) & (points <= corners.max(axis=0) + .01)).all(axis=1)
        idx = np.flatnonzero(inside)
        if not len(idx):
            continue
        uv = tile_uv(tile["c"], points[idx])
        keep = ((uv >= -1e-8) & (uv <= 1 + 1e-8)).all(axis=1)
        n = math.isqrt(len(tile["e"]))
        out[idx[keep]] = interpolate(np.asarray(tile["e"]).reshape(n, n), uv[keep]) * .2
        if "slopes" in tile:
            out[idx[keep]] += interpolate(grid_delta(tile), uv[keep]) * .01
    return out
