"""原始出口标记保持不动。仅当雨棚占到车道时，在同一处路沿试放更窄的实体模型。"""

import math

import numpy as np
import shapely as sh

from survey import elevations
from station_verify import motor_faces
from streets import norm


def nearby(model, center, grade):
    if not model:
        return []
    parts = np.asarray(model)[:, 1:].reshape(-1, 4, 4)
    origin = parts[:, 3, :3]
    half = np.abs(parts[:, :3, :3]).sum(axis=1) * 0.5
    near = norm(origin[:, [0, 2]] - center) < norm(half[:, [0, 2]]) + 16.0
    near &= (origin[:, 1] + half[:, 1] > grade + 0.1) & (origin[:, 1] - half[:, 1] < grade + 4.25)
    unit = np.array([[a, b, c] for a in (-0.5, 0.5) for b in (-0.5, 0.5) for c in (-0.5, 0.5)])
    points = unit @ parts[near, :3, :3] + origin[near, None]
    return list(sh.convex_hull(sh.multipoints(points[:, :, [0, 2]])))


def road_angles(tiles, pt):
    lines = np.asarray([r[:8] for tile in tiles.values() for r in tile["r"] if r[7]])
    start, end = lines[:, [1, 3]], lines[:, [4, 6]]
    run = end - start
    t = np.einsum("ij,ij->i", pt - start, run) / np.maximum(0.001, norm(run) ** 2)
    distance = norm(pt - start - run * np.clip(t, 0.0, 1.0)[:, None])
    v = run[np.argmin(distance)]
    yaw = math.atan2(v[0], v[1])
    radial = math.atan2(*pt)
    return np.array([radial, yaw, yaw + math.pi * 0.5, radial + math.pi * 0.5, 0.0, math.pi * 0.5])


def choose(tiles, entry, footprints, placement, edges, barriers):
    _, x, y, z = entry
    center = np.array([x, z])
    directions = road_angles(tiles, center)
    nominal = directions[0]
    axis = np.array(
        [[math.cos(nominal), -math.sin(nominal)], [math.sin(nominal), math.cos(nominal)]]
    )
    box = sh.Polygon(
        np.array([[-2.52, -4.025], [-2.52, 4.025], [2.52, 4.025], [2.52, -4.025]]) @ axis + center
    )
    check = (placement[:, 1].min(axis=1) < y + 4.25) & (placement[:, 1].max(axis=1) > y - 4.55)
    local = norm(placement[:, :, [0, 2]] - center).min(axis=1) < 26.0
    roads = sh.STRtree(sh.polygons(placement[check & local][:, :, [0, 2]]))
    original = len(roads.query(box, predicate="intersects")) > 0
    items = [*roads.geometries, *barriers]
    items.extend(nearby(edges, center, y))
    for _, _, _, low, high, ring in footprints:
        if high < y - 0.2 or low > y + 4.15:
            continue
        coords = np.asarray(ring).reshape(-1, 2)
        if np.any(coords.min(axis=0) > center + 18) or np.any(coords.max(axis=0) < center - 18):
            continue
        lot = sh.Polygon(coords)
        items.append(lot if lot.is_valid else sh.make_valid(lot))
    tree = sh.STRtree(items)
    # 按与原标记的距离排序。车行道和实体设备之间没有安全位置时，仍绘制原地图标记。
    steps = np.arange(-10, 11) * 0.6
    offset = np.array([[u, v] for u in steps for v in steps if u * u + v * v <= 36.01])
    score = norm(offset)
    order = np.argsort(score, kind="stable")
    candidates = center + offset[order]
    best = np.inf
    chosen = None
    for width, length, penalty in [
        (5.04, 8.05, 0.0),
        (4.05, 6.35, 0.86),
        (3.25, 4.55, 1.56),
        (2.65, 3.54, 2.1),
    ]:
        for i, yaw in enumerate(directions):
            rotation = np.array([[math.cos(yaw), -math.sin(yaw)], [math.sin(yaw), math.cos(yaw)]])
            corners = (
                np.array([[-1, -1], [-1, 1], [1, 1], [1, -1]])
                * [width * 0.5, length * 0.5]
                @ rotation
            )
            price = score[order] + penalty + (0.18 if i else 0.0)
            use = np.flatnonzero(price < best)
            if not len(use):
                continue
            shapes = sh.polygons(candidates[use, None] + corners[None])
            hits = tree.query(shapes, predicate="dwithin", distance=0.17)[0]
            free = np.ones(len(use), bool)
            free[hits] = False
            for j in np.flatnonzero(free)[:6]:
                k = use[j]
                q = candidates[k]
                pts = (
                    np.vstack((corners, (corners + np.roll(corners, 1, axis=0)) * 0.5, [0.0, 0.0]))
                    + q
                )
                ground = elevations(tiles, pts)
                if (
                    not np.all(np.isfinite(ground))
                    or np.ptp(ground) > 1.24
                    or abs(y - ground.max()) > 1.47
                ):
                    continue
                chosen = dict(
                    x=round(float(q[0]), 3),
                    z=round(float(q[1]), 3),
                    yaw=round(float(yaw), 6),
                    width=width,
                    length=length,
                    level=round(float(ground.max()) + 0.132, 3),
                    base=round(float(ground.min()) - 0.24, 3),
                )
                best = price[k]
                selected = shapes[j]
                break
        if best < penalty + 0.56:
            break
    if chosen:
        barriers.append(selected)
    return chosen, original


def entries(site, mesh):
    if not site.get("exits"):
        return []
    faces = motor_faces(site, mesh)
    models = [*mesh["railwork"], *mesh["members"]]
    occupied = []
    plans = []
    actions = []
    for i, exit_data in enumerate(site["exits"]):
        chosen, blocked = choose(
            site["tiles"], exit_data, mesh["footprints"], faces, models, occupied
        )
        plans.append(chosen)
        actions.append(
            dict(
                index=i,
                covered=chosen is not None,
                originalContact=blocked,
                shift=round(math.hypot(chosen["x"] - exit_data[1], chosen["z"] - exit_data[3]), 3)
                if chosen
                else None,
            )
        )
    site["streetEntries"] = plans
    return actions
