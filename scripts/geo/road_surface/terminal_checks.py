"""核对站外接线、两侧车道和实车轮胎，不依赖原始 OSM 包及接坡求解器。"""

from argparse import ArgumentParser
from pathlib import Path

from numba import njit
import numpy as np
import orjson
import shapely as sh

from continuity import clips
from end_checks import geometry
from end_grounds import Surface, terrain_faces
from obstacles import plants, polygons
from rendered import models
from solids import instances
from surfaces import compare, heights_at, oriented
from survey import read


@njit(cache=True)
def upper_profile(parts, offsets, length):
    """接坡压在原路缘上。沿每段轮迹用所有三角形边界切分，逐段取同层最上面的铺装。"""
    results = np.zeros((len(length), 5))
    for i in range(len(length)):
        rows = parts[offsets[i] : offsets[i + 1]]
        cuts = np.empty(2 + 2 * len(rows))
        cuts[0], cuts[1] = 0.0, 1.0
        cuts[2::2], cuts[3::2] = rows[:, 0], rows[:, 1]
        cuts.sort()
        start = 0.0
        for stop in cuts:
            if stop - start < 1e-8:
                continue
            left = right = -np.inf
            for enter, leave, a, b in rows:
                if enter > (stop + start) * 0.5 or leave < (stop + start) * 0.5:
                    continue
                slope = (b - a) / (leave - enter)
                left = max(left, a + slope * (start - enter))
                right = max(right, a + slope * (stop - enter))
            if left == -np.inf:
                results[i, 2] += length[i] * (stop - start)
            else:
                if start == 0:
                    results[i, 0] = left
                else:
                    results[i, 3] = max(results[i, 3], abs(left - results[i, 1]))
                results[i, 1] = right
                span = length[i] * (stop - start)
                if span > 0.003:
                    results[i, 4] = max(results[i, 4], abs(right - left) / span)
            start = stop
    return results


def profiles(traces, surface):
    """连续核查中心线、三款车四个车轮各自胎面的两边，不能只在离散落点处取样。"""
    pairs = np.stack((traces[:-1], traces[1:]), axis=2).reshape(-1, 2, 3)
    xz = pairs[:, :, [0, 2]]
    lengths = np.linalg.norm(xz[:, 0] - xz[:, 1], axis=1)
    bounds = sh.box(*xz.min(axis=1).T, *xz.max(axis=1).T)
    i, j = surface.index.query(bounds)
    intervals = clips(pairs, surface.faces, i, j)
    valid = np.flatnonzero(intervals[:, 0] <= 1.0)
    order = valid[np.argsort(i[valid])]
    offsets = np.r_[0, np.cumsum(np.bincount(i[valid], minlength=len(pairs)))]
    result = upper_profile(intervals[order], offsets, lengths)
    tracks = result.reshape(len(traces) - 1, -1, 5)
    gap = abs(tracks[1:, :, 0] - tracks[:-1, :, 1])
    tracks[:-1, :, 3] = np.maximum(tracks[:-1, :, 3], gap)
    missing, step, grade = np.max(result[:, 2:], axis=0)
    if missing > 0.006 or step > 0.016 or grade > 0.265:
        raise ArithmeticError(
            f"车道或轮迹不连续，缺口 {missing:.5f} 米，台阶 {step:.5f} 米，坡度 {grade:.5f}"
        )
    return dict(segments=len(result), pieces=len(valid), gap=missing, step=step, slope=grade)


def wheel_height(tires, surface):
    points = tires[:, [0, 2]]
    i, j = surface.index.query(sh.points(points), predicate="intersects")
    height = heights_at(surface.faces[j], points[i])
    near = abs(height - tires[i, 1]) < 1.0
    highest = np.full(len(points), -np.inf)
    np.maximum.at(highest, i[near], height[near])
    if not np.all(np.isfinite(highest)):
        raise ArithmeticError("车轮正下方缺少铺装")
    errors = tires[:, 1] - highest
    if errors.min() < -0.012 or errors.max() > 0.016 or abs(errors).mean() > 0.003:
        raise ArithmeticError(f"接坡车胎高度异常 {errors.min():.5f} 至 {errors.max():.5f} 米")
    return dict(contacts=len(points), low=errors.min(), high=errors.max(), mean=abs(errors).mean())


def actual_faces(mesh, walls=False):
    vertices = np.asarray(mesh["sides" if walls else "xyz"]).reshape(-1, 3)
    indices = np.asarray(mesh["walls" if walls else "faces"]).reshape(-1, 3)
    faces = vertices[indices]
    if walls:
        return faces[oriented(faces) > 1e-8]
    normals = np.cross(faces[:, 1] - faces[:, 0], faces[:, 2] - faces[:, 0])
    if np.min(normals[:, 1]) < 1e-7:
        raise ArithmeticError("接坡存在退化或反向的三角形")
    oriented(faces)
    return faces


class ContactBand(Surface):
    """复用公路实体净空检查，使用接坡和车辆走廊自身的轮廓。"""

    def __init__(self, faces):
        super().__init__(faces)
        self.lo = self.faces.min(axis=1)
        self.hi = self.faces.max(axis=1)

    def extent(self):
        return self.index


def roadside(data, terrain, roads, props, planted, houses, grounds):
    ramp = actual_faces(data["ramp"])
    approach = actual_faces(data["street"])
    link = ContactBand(ramp)
    boundary = sh.union_all(link.index.geometries)
    if boundary.geom_type != "Polygon" or len(boundary.interiors) or not boundary.is_valid:
        raise ArithmeticError("接线的内部存在缺面")
    if sh.area(link.index.geometries).sum() - boundary.area > 1e-5:
        raise ArithmeticError("接线内部的三角形互相覆盖")
    for label, base, threshold in (("道路", roads, 0.007), ("地形", terrain, 0.035)):
        i, j = base.index.query(link.index.geometries)
        area, low, high = compare(ramp, base.faces, i, j)
        active = area > 1e-7
        minimum = low[active].min()
        if minimum < threshold:
            raise ArithmeticError(f"接线与{label}高差不足 {minimum:.5f} 米")
        if base is terrain:
            clearance = minimum
            missing = sh.difference(boundary, sh.union_all(base.index.geometries[np.unique(j)]))
            if not missing.buffer(-0.0005).is_empty:
                raise ArithmeticError("接坡下方路基未铺满")
        else:
            overlay = minimum
    # 入口接缝和整片坡面都要有实体。主路面与两侧人行道采用同一个断面。
    joined = sh.union_all(sh.polygons(np.vstack([ramp, approach])[:, :, [0, 2]]))
    if joined.geom_type != "Polygon" or len(joined.interiors):
        raise ArithmeticError("电车街与接坡之间有缺口")
    for kind in (2, 3, 4):
        _, touches = instances(props, link, kind, 4.2)
        if touches:
            raise ArithmeticError(f"接坡被街边设施挡住 {touches[:2]}")
    for layer, margin, name in (
        (planted, 0.12, "树木"),
        (houses, 0.12, "楼房"),
        (grounds, 0.01, "球场或停车区"),
    ):
        if len(layer.query(boundary, predicate="dwithin", distance=margin)):
            raise ArithmeticError(f"接坡与{name}相交")
    return dict(faces=len(ramp), area=boundary.area, ground=clearance, originalStreet=overlay)


def corridor(rows):
    """取最大厢式车的半宽并留出后视镜和转弯余量。"""
    xyz = np.repeat(rows[:, None, :3], 2, axis=1)
    normal = np.column_stack((rows[:, 3], np.tan(rows[:, 5]), rows[:, 4]))
    xyz[:, 0] += normal * 1.21
    xyz[:, 1] -= normal * 1.21
    quads = np.concatenate((xyz[:-1], xyz[1:]), axis=1)
    faces = quads[:, [0, 1, 2, 2, 1, 3]].reshape(-1, 3, 3)
    oriented(faces)
    return faces


def guard_walls(faces, walls):
    """检查路缘、挡墙压顶等是否高出行车面。竖直侧面由同边上沿覆盖。"""
    for batch in walls:
        if not len(batch):
            continue
        xz = batch[:, :, [0, 2]]
        low, high = xz.min(axis=1), xz.max(axis=1)
        if not len(faces.index.query(sh.box(*low.min(axis=0), *high.max(axis=0)))):
            continue
        i, j = faces.index.query(sh.box(*low.T, *high.T))
        if not len(i):
            continue
        pieces = batch[i].astype(float)
        oriented(pieces)
        area, bottom, top = compare(pieces, faces.faces, np.arange(len(i)), j)
        bad = np.flatnonzero((area > 0.000025) & (bottom < 3.2) & (top > 0.024))
        if len(bad):
            k = bad[np.argmax(top[bad])]
            raise ArithmeticError(f"路缘高出铺装 {top[k]:.4f} 米，位置 {pieces[k].round(3)}")


def inspect(api, root, plans, line):
    drawn = root / "drawn"
    props = drawn / (line + ".rendered")
    original = np.vstack([v for _, _, v in models(props)]).astype(float)
    roads = Surface(original[oriented(original) > 1.0e-8])
    tiles = read(api / "scenes" / (line + ".gz"))["tiles"]
    for label, entry in read(plans / (line + ".gz")).get("sites", {}).items():
        tiles[label]["streetSites"] = entry
    trees = np.vstack([v for _, _, _, v in plants(api, line, tiles)])
    planted = sh.STRtree(sh.points(trees[:, [0, 2]]))
    houses = sh.STRtree(polygons(read(drawn / (line + ".sites.gz"))))
    marks = [g for tile in tiles.values() for g in tile.get("streetSites", {}).get("grounds", [])]
    grounds = sh.STRtree(
        [
            sh.union_all(sh.polygons(geometry(item)[2][:, :, [0, 2]]))
            for mark in marks
            for item in [mark, *mark.get("walks", [])]
        ]
    )
    records = {}
    for tail in ("+0", "-0", "+1", "-1"):
        key = line + tail
        data = read(drawn / (key + ".link"))
        link = actual_faces(data["ramp"])
        vehicle_space = []
        samples = []
        for index, direction in enumerate((-1, 1)):
            base = key + "." + str(direction)
            axis = np.fromfile(drawn / (base + ".axis"), "<f8").reshape(-1, 6)
            tires = np.fromfile(drawn / (base + ".tires"), "<f8").reshape(-1, 3)
            if len(tires) != len(axis) * 24 or len(axis) < 1100:
                raise ValueError(f"{key} 轮迹数量有误")
            vehicle_space.append(corridor(axis))
            samples.append((axis, tires, data["stats"][index]))
        lanes = np.vstack(vehicle_space)
        neighborhood = sh.box(
            *(lanes.min(axis=(0, 1))[[0, 2]] - 24), *(lanes.max(axis=(0, 1))[[0, 2]] + 24)
        )
        terrain = Surface(terrain_faces(drawn / (line + ".ground"), tiles, neighborhood.bounds))
        report = roadside(data, terrain, roads, props, planted, houses, grounds)
        nearby = roads.faces[roads.index.query(neighborhood)]
        paved = Surface(np.vstack([nearby, link, actual_faces(data["street"])]))
        band = ContactBand(lanes)
        for kind in (2, 3, 4):
            _, hits = instances(props, band, kind, 3.1)
            if hits:
                raise ArithmeticError(f"{key} 车道穿过路边设施 {hits[:2]}")
        footprint = sh.union_all(band.index.geometries)
        for layer in (houses, planted, grounds):
            if len(layer.query(footprint, predicate="intersects")):
                raise ArithmeticError(f"{key} 车身接触楼体、树木或场地")
        uncovered = footprint.difference(sh.union_all(paved.index.geometries))
        if not uncovered.buffer(-0.002).is_empty:
            raise ArithmeticError(f"{key} 车身下有缺面 {uncovered.area:.6f} 平方米")
        borders = (v for _, _, v in models(props, (1,)))
        guard_walls(Surface(np.vstack([link, lanes])), borders)
        guard_walls(band, [actual_faces(data["ramp"], True), actual_faces(data["street"], True)])
        report["lanes"] = []
        for axis, tires, motion in samples:
            traces = np.concatenate((tires.reshape(len(axis), -1, 3), axis[:, None, :3]), axis=1)
            checked = profiles(traces, paved)
            gap = wheel_height(tires, paved)
            report["lanes"].append({**motion, **checked, **gap})
            print(key, "轮迹", checked, "接地", gap, flush=True)
        records[key] = report
    return records


def main():
    parser = ArgumentParser()
    for field in ("api", "root", "plans"):
        parser.add_argument(field, type=Path)
    parser.add_argument("lines", nargs="+")
    args = parser.parse_args()
    records = {}
    for line in args.lines:
        records.update(inspect(args.api, args.root, args.plans, line))
    (args.root / "terminal-checks.json").write_bytes(
        orjson.dumps(records, option=orjson.OPT_INDENT_2 | orjson.OPT_SERIALIZE_NUMPY) + b"\n"
    )


if __name__ == "__main__":
    main()
