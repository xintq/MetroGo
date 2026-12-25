"""将高路堤存成横断面。浏览器按同样的毫米取整恢复 5 点横断面，不再传逐面索引。"""

from dataclasses import dataclass

import numpy as np
import shapely as sh
from scipy.ndimage import gaussian_filter1d

from portal_mesh import strip
from slope_banks import smooth
from streets import norm

COLUMNS = np.array([0, 23, 52, 79, 100])


@dataclass(slots=True)
class RoadBank:
    """一个连续坡段，含当前网格与裁短、接地和种植时仍需的原始高程。"""

    footprint: sh.Polygon
    vertices: np.ndarray
    faces: np.ndarray
    profiles: np.ndarray
    road: np.ndarray
    width: np.ndarray
    length: float
    ground: np.ndarray


def cross_sections(tops, feet):
    """坐标取到毫米后再插值，取整与 Math.round 一致，负值同样向正方向取半。"""
    inner = np.rint(tops * 1000).astype(np.int32)
    outer = np.rint(feet * 1000).astype(np.int32)
    return positions(inner, outer) * 0.001


def positions(inner, outer):
    change = (outer - inner)[:, None] * COLUMNS[None, :, None]
    return inner[:, None] + (change + 50) // 100


def mesh(data):
    """每条断面含 4 个平面坐标、5 个高度及 1 个草被和植株标记。"""
    rows = np.asarray(data, dtype=np.int32).reshape(-1, 10)
    if len(rows) < 2 or np.any((rows[:, 9] & 127) > 100) or np.any((rows[:, 9] & ~255) != 0):
        raise ValueError("路堤横断面行数或植被权重非法")
    coords = positions(rows[:, :2], rows[:, 2:4])
    xyz = np.stack((coords[:, :, 0], rows[:, 4:9], coords[:, :, 1]), axis=2).reshape(-1, 3)
    vertices = (xyz * 0.001).astype(np.float32).astype(float)
    grid = np.arange(len(vertices)).reshape(-1, 5)
    faces = strip(grid[:-1], grid[1:])[:, [0, 2, 1]]
    roots = grid[rows[:, 9] & 128 != 0, 2]
    return vertices, faces, roots


def shape(coords, ground, road, width):
    """肩部在路面下收口，两端和外缘回到原坡脚。陡崖保留高侧挡墙。"""
    along = np.r_[0.0, np.cumsum(norm(np.diff(coords[:, 0], axis=0)))]
    ends = np.minimum(along, along[-1] - along)
    blend = smooth(ends / np.clip(along[-1] * 0.30, 2.85, 19.0))
    foot = ground - 0.26
    reveal = np.clip((road - ground[:, 0]) * 0.19, 0.17, 0.45)
    cap = np.minimum(road - reveal, ground[:, 0] + np.minimum(width * 0.89 + 0.4, 8.5))
    cap = np.minimum(cap, gaussian_filter1d(cap, 0.84, mode="nearest"))
    # 同一山坡长短草带错开。最外一排沿用地块已有的地表纹理，不能给边缘套上一圈亮绿。
    x, z = coords[:, 2].T
    waves = 0.52 * np.sin(x * 0.22 + z * 0.09) + 0.48 * np.cos(x * 0.12 - z * 0.19)
    t = COLUMNS / 100.0
    mix = smooth(t + 0.055 * waves[:, None] * np.sin(np.pi * t))
    slope = cap[:, None] + (np.minimum(foot, cap[:, None] - 0.1) - cap[:, None]) * mix
    slope[:, -1] = foot[:, -1]
    y = foot + (slope - foot) * blend[:, None]
    growth = blend * (46 + 18 * waves) * smooth((y[:, 2] - ground[:, 2]) / 0.9)
    rows = np.rint(
        np.column_stack((coords[:, 0] * 1000, coords[:, -1] * 1000, y * 1000, growth))
    ).astype(np.int32)
    vertices, faces, _ = mesh(rows)
    a, b, c = vertices[faces].transpose(1, 0, 2)
    if np.any(np.cross(b - a, c - a)[:, 1] < 0.00001):
        return None
    return vertices, faces, rows
