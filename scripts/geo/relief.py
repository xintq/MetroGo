"""按投影坐标烘焙辽南、沈阳和青岛的高程与线路坡度，运行时不访问网络。"""
from region_profile import EPSG
import gzip
import os
from functools import lru_cache
from pathlib import Path

import numpy as np
import orjson
import rasterio
from pyproj import Transformer
from scipy.ndimage import gaussian_filter, gaussian_filter1d, map_coordinates, percentile_filter
from scipy.spatial import cKDTree

from mountain_list import remote_tiles
from tilelist import half, size, tracks, outdoor, utm, network

DEST = Path(os.environ["PROJECT"]) / "public/api"
TO_LL = Transformer.from_crs(EPSG, 4326, always_xy=True).transform
MERC_LL = Transformer.from_crs(3857, 4326, always_xy=True).transform
TILE_SIDE = size * 8


@lru_cache(maxsize=4)
def dem(key):
    with rasterio.open("dem/" + key + ".tif") as ds:
        raw = np.maximum(0, ds.read(1))
        # 保留海面原始零高程。微小的去噪核只抑制单个像元的楼顶、树冠尖峰。
        smoothed = gaussian_filter(raw, .58)
        smoothed[raw == 0] = 0
        return smoothed


def heights(lon, lat):
    keys = np.floor(lat).astype(int) * 1000 + np.floor(lon).astype(int)
    out = np.zeros(lon.shape, dtype=np.float32)
    for k in np.unique(keys):
        y, x = divmod(k, 1000)
        if (y, x) == (38, 122):
            # 黄海海面，无陆地的 GLO-30 图幅未发布。
            continue
        data = dem(f"{y}_{x}")
        rows, cols = data.shape
        mask = keys == k
        pos = [(1 - lat[mask] + y) * rows, (lon[mask] - x) * cols]
        out[mask] = map_coordinates(data, pos, order=1, mode="nearest")
    return out


def altitude(points):
    return heights(*TO_LL(*np.asarray(points).T))


def remote_grid():
    keys = {item for line in outdoor for item in remote_tiles(line)}
    folder = DEST / "elevation"
    folder.mkdir(exist_ok=True)
    for x, y in sorted(keys):
        scale = np.arange(257) / 256
        xx, yy = np.meshgrid((x + scale) * TILE_SIDE - half, half - (y + scale) * TILE_SIDE)
        lon, lat = MERC_LL(xx, yy)
        # 257 个采样点与相邻图块共享边界，每行差分，单位 20 厘米。
        data = np.rint(heights(lon, lat) * 5).astype("<i2")
        data[:, 1:] -= data[:, :-1]
        binary = gzip.compress(data.tobytes(), compresslevel=6, mtime=0)
        (folder / f"{x}-{y}.gz").write_bytes(binary)
    print("远山图块", len(keys), flush=True)


def mountain_bounds(line, origin):
    output = {}
    for tx, ty in remote_tiles(line):
        x0, y0 = tx * TILE_SIDE - half, half - ty * TILE_SIDE
        # 用 3×3 个投影控制点纠正数公里宽网格的梯形误差。
        xx, yy = np.meshgrid(x0 + np.arange(3) * TILE_SIDE / 2, y0 - np.arange(3) * TILE_SIDE / 2)
        x, y = utm(xx, yy)
        offsets = np.stack((x - origin[0], origin[1] - y), axis=-1)
        output[f"{tx}-{ty}"] = offsets.round(2).ravel().tolist()
    return output


def curve(points, samples, positions, train_length):
    # 延长端点的切线，避免卷积导致始发站和终点站附近缩短。
    v1 = (points[5] - points[0]) / 5
    v2 = (points[-1] - points[-6]) / 5
    pad = np.arange(1, 21)[:, None]
    extended = np.vstack((points[0] - pad[::-1] * v1, points, points[-1] + pad * v2))
    clean = gaussian_filter1d(extended, 3.65, axis=0)[20:-20]
    for station in positions:
        t = samples - station
        local = np.abs(t) < 201
        fit = np.abs(t) < train_length / 2 + 23
        coefs = np.polyfit(t[fit], points[fit], 1)
        coefs[0] /= np.linalg.norm(coefs[0])
        u = np.clip((np.abs(t[local]) - train_length / 2 - 14) / 125, 0, 1)
        w = (u ** 3 * (10 - 15 * u + 6 * u ** 2))[:, None]
        clean[local] = (1 - w) * (coefs[1] + coefs[0] * t[local, None]) + w * clean[local]
    return clean - clean[0] + points[0]


def grade(line, samples, centers, kinds):
    # DSM 不是轨面测量。沿垂直轨道的断面估算自然地面，再根据隧道、高架分段求平顺纵断面。
    tangent = np.gradient(centers, axis=0)
    normal = np.stack((tangent[:, 1], -tangent[:, 0]), axis=-1)
    normal /= np.linalg.norm(normal, axis=1)[:, None]
    rays = centers[:, None, :] + normal[:, None, :] * np.array([-48,-30,-16,0,16,30,48])[None, :, None]
    profile = altitude(rays.reshape(-1, 2)).reshape(len(centers), -1)
    ground = percentile_filter(np.percentile(profile, 25, axis=1), 32, size=17)
    offset = np.where(kinds == 1, 10.1, 1.8)
    if line in ("dl201","dl202"):
        # 有轨电车的街道路面直接接轨，只有跨桥段抬升。
        offset = np.where(kinds==1,5.25,.25)
    if line.startswith("cq"):
        offset = np.where(kinds==1,14.2,2.1)
        if line == "cq2":
            # 楼站合一段，站台在建筑物的上半部。
            offset += 7.3 * np.exp(-((samples - tracks[line]["at"][6]) / 360) ** 2)
        if line == "cq3":
            offset += 10.6 * np.exp(-((samples - tracks[line]["at"][16]) / 510) ** 2)
    if line in ("qd11", "qd13"):
        offset = np.where(kinds != 0, 9.7, 0)
    if line == "dl12":
        # 龙王塘、塔河湾、旅顺有独立的地上站厅，轨面在地上三层。
        for station in [11800, 19000, 27670]:
            offset += 3.7 * np.exp(-((samples - station) / 330) ** 2)
    air = kinds != 0
    values = np.interp(samples, samples[air], (ground + offset)[air])
    if line == "dl12":
        values[samples < 1210] = np.interp(samples[samples < 1210], [0, 1210], [-4, values[np.searchsorted(samples,1210)]])
    values = gaussian_filter1d(values, 17)
    # 按约 30‰ 坡度约束做双向平滑，站台范围内强制保持水平。
    gaps = np.min(np.abs(samples[:, None] - np.array(tracks[line]["at"])), axis=1)
    slope=.056 if line in ("cq2","cq3","cq3b") else .038 if line.startswith("cq") else .0295
    flat=35 if line in ("dl201","dl202") else 80
    allowance = np.clip((gaps - flat) / 46, 0, 1) * slope * np.gradient(samples)
    for _ in range(3):
        for i in range(1,len(samples)):
            values[i] = np.clip(values[i], values[i-1]-allowance[i], values[i-1]+allowance[i])
        for i in range(len(samples)-2,-1,-1):
            values[i] = np.clip(values[i], values[i+1]-allowance[i], values[i+1]+allowance[i])
        values = gaussian_filter1d(values, 2.4)
    for station in tracks[line]["at"]:
        mask = np.abs(samples - station) < flat-5
        values[mask] = np.interp(station, samples, values)
    return values, np.maximum(1.65, values-ground)


def write_tracks():
    compact = {}
    for key, rec in tracks.items():
        data = np.array(rec["track"])
        samples = np.linspace(0, rec["at"][-1], 1 + int(rec["at"][-1] // 10))
        pts = np.column_stack([np.interp(samples, data[:,0], data[:,j]) for j in [1,2]])
        pts = curve(pts, samples, rec["at"], network[key]["cars"] * network[key].get("carLength",19.2))
        xy = pts - pts[0]
        xy[:,1] *= -1
        # 绝对坐标先量化，再做差分，防止沿线累积误差。
        d = np.diff(np.rint(xy * 100).astype(int), axis=0).ravel()
        note = dict(d=d.tolist(), sections=rec["sections"], at=rec["at"])
        if key in outdoor:
            sections = np.array(rec["sections"])
            kinds = sections[np.searchsorted(sections[:,0], samples, side="right")-1, 1]
            h, drop = grade(key, samples, pts, kinds)
            note["h"] = np.rint(h * 100).astype(int).tolist()
            note["drop"] = np.rint(drop * 10).astype(int).tolist()
            print(key, "轨面高度", np.round([h.min(),h.max()],1), "最大坡度", round(max(abs(np.diff(h)))*100,1), flush=True)
        compact[key] = note
    (DEST / "tracks.json").write_bytes(orjson.dumps(compact))


class Surface:
    """施工范围内限制地面高程，站台和隧道口留出净空，远处使用真实地形。"""
    def __init__(self,line,compiled):
        data = compiled[line]
        xy = np.vstack(([0,0],np.cumsum(np.array(data["d"]).reshape(-1,2),axis=0))) / 100
        xy[:,1] *= -1
        self.origin = np.array(tracks[line]["track"][0][1:])
        self.centers = xy + self.origin
        self.tree = cKDTree(self.centers)
        self.h = np.array(data["h"]) * .01
        self.immersion = np.array(data["drop"]) * .1
        sections = np.array(data["sections"])
        samples = np.linspace(0,data["at"][-1],len(xy))
        kinds = sections[np.searchsorted(sections[:,0],samples,side="right")-1,1]
        self.street = (kinds == 2) & (line in ("dl201","dl202"))
        mask = kinds == 0
        # 隧道口连接路堑，进入隧道 32 米后恢复山体。
        self.buried = mask & (np.min(np.abs(samples[:,None] - sections[:,0]),axis=1) > 40)

    def elevation(self, points):
        dist, ix = self.tree.query(points)
        height = altitude(points)
        ratio = np.clip((dist-20)/59,0,1)
        ratio[self.buried[ix]] = 1
        cleared = np.minimum(height,self.h[ix]-np.maximum(2.04,np.minimum(self.immersion[ix],12)))
        land = height*ratio + cleared*(1-ratio)
        street = self.street[ix]
        land[street] = (self.h[ix[street]]-.43)*(1-ratio[street]) + height[street]*ratio[street]
        return land


if __name__ == "__main__":
    write_tracks()
    remote_grid()
