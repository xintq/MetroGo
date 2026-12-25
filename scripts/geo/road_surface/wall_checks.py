"""用车道上方的三维空间裁切路缘、桥边板与墙面。垂直面的水平投影没有面积。"""

import numpy as np
from numba import njit
import shapely as sh


@njit(cache=True)
def wall_intersections(walls, paving, wall_id, surface_id):
    """五个半空间分别为路面三条边内侧、沥青上方 4 厘米和净空上沿 4.2 米。"""
    results = np.zeros((len(wall_id), 4))
    # 三角形经五次平面裁切至多八个顶点。各点为相对 X、Z、到斜面的高差和裁切距离。
    polygon = np.empty((10, 4))
    buffer = np.empty_like(polygon)
    for k in range(len(wall_id)):
        lane = paving[surface_id[k]]
        wall = walls[wall_id[k]]
        dx, dz = lane[1, 0] - lane[0, 0], lane[1, 2] - lane[0, 2]
        ux, uz = lane[2, 0] - lane[0, 0], lane[2, 2] - lane[0, 2]
        determinant = dx * uz - dz * ux
        if determinant < 1.0e-9:
            continue
        count = 3
        for n in range(3):
            x = wall[n, 0] - lane[0, 0]
            z = wall[n, 2] - lane[0, 2]
            s = (x * uz - z * ux) / determinant
            t = (z * dx - x * dz) / determinant
            road = lane[0, 1] + (lane[1, 1] - lane[0, 1]) * s + (lane[2, 1] - lane[0, 1]) * t
            polygon[n, 0] = x
            polygon[n, 1] = z
            polygon[n, 2] = wall[n, 1] - road
        for plane in range(5):
            if plane < 3:
                end = (plane + 1) % 3
                x = lane[plane, 0] - lane[0, 0]
                z = lane[plane, 2] - lane[0, 2]
                ex = lane[end, 0] - lane[plane, 0]
                ez = lane[end, 2] - lane[plane, 2]
                # 不将紧贴路缘的同一条边算作横穿。预留 15 毫米给地块取整和齐边墙。
                offset = 0.015 * np.sqrt(ex * ex + ez * ez)
                for n in range(count):
                    polygon[n, 3] = (polygon[n, 1] - z) * ex - (polygon[n, 0] - x) * ez - offset
            elif plane == 3:
                for n in range(count):
                    polygon[n, 3] = polygon[n, 2] - 0.04
            else:
                for n in range(count):
                    polygon[n, 3] = 4.2 - polygon[n, 2]

            size = 0
            previous = count - 1
            for n in range(count):
                start = polygon[previous, 3]
                stop = polygon[n, 3]
                if (start >= 0) != (stop >= 0):
                    fraction = start / (start - stop)
                    for column in range(3):
                        a = polygon[previous, column]
                        buffer[size, column] = a + fraction * (polygon[n, column] - a)
                    size += 1
                if stop >= 0:
                    for column in range(3):
                        buffer[size, column] = polygon[n, column]
                    size += 1
                previous = n
            count = size
            if count < 3:
                break
            polygon, buffer = buffer, polygon
        if count < 3:
            continue

        length_squared = area = 0.0
        low, high = 4.2, 0.04
        for n in range(count):
            low = min(low, polygon[n, 2])
            high = max(high, polygon[n, 2])
            for m in range(n):
                x = polygon[n, 0] - polygon[m, 0]
                z = polygon[n, 1] - polygon[m, 1]
                length_squared = max(length_squared, x * x + z * z)
            if n > 1:
                x = polygon[n - 1, 0] - polygon[0, 0]
                z = polygon[n - 1, 1] - polygon[0, 1]
                area += 0.5 * abs(
                    x * (polygon[n, 1] - polygon[0, 1]) - z * (polygon[n, 0] - polygon[0, 0])
                )
        results[k, 0] = np.sqrt(length_squared)
        results[k, 1] = low
        results[k, 2] = high
        results[k, 3] = area
    return results


def check_walls(walls, paving):
    """先筛掉完全在路面以下、净空以上的墙。返回参与复核的面片对数和裁入车道的部分。"""
    low = walls.min(axis=1)
    high = walls.max(axis=1)
    i, j = paving.extent().query(sh.box(low[:, 0], low[:, 2], high[:, 0], high[:, 2]))
    near = (low[i, 1] < paving.hi[j, 1] + 4.2) & (high[i, 1] > paving.lo[j, 1] + 0.04)
    i, j = i[near], j[near]
    sizes = wall_intersections(walls, paving.faces, i, j)
    # 只忽略单精度水平坐标取整范围内的尖角。平放的压顶按面积判定，竖墙按高度判定。
    hit = (sizes[:, 0] > 0.004) & ((sizes[:, 2] - sizes[:, 1] > 0.002) | (sizes[:, 3] > 1.0e-5))
    return len(i), i[hit], j[hit], sizes[hit]
