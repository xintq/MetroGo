"""桥头并行的出入口与辅路只共面一段。按实际三角形裁去共同面积，保留其余高架。"""

from collections import defaultdict

import numpy as np
import shapely as sh

from station_finish import get_mesh
from station_furniture import Surface
from surfaces import compare, oriented


def shared_polygons(site):
    plans = next((t["stationPaving"] for t in site["tiles"].values() if t.get("stationPaving")), [])
    if not any(p.get("sources") for p in plans[1:]):
        return []
    for plan in plans:
        plan.pop("joins", None)
    mesh = get_mesh(site)
    surfaces = []
    ids = []
    classes = []
    cuts = [defaultdict(list) for _ in plans]
    problems = []
    for number, raw in enumerate(mesh["groups"]):
        surface = Surface(raw)
        face = surface.vertices[np.asarray(raw["triangles"]).reshape(-1, 3)]
        source = np.flatnonzero(oriented(face) > 1.0e-8)
        ids.append(source)
        classes.append(np.asarray(raw["classes"])[source])
        for k, below in enumerate(surfaces):
            row, base = below.tree.query(surface.tree.geometries)
            area, lo, hi = compare(surface.faces, below.faces, row, base)
            overlap = (area > 1.0e-8) & (lo < 5.13) & (hi > -5.13)
            # 在正式写入前复核所有重叠面。垂直投影重合但标高不相同的公路不能用平面裁切补救。
            same = (hi < 0.001) & (lo > -0.001)
            diff = np.flatnonzero(overlap & (~same))
            if len(diff):
                order = diff[np.argsort(-area[diff])]
                samples = [
                    np.array([*surface.faces[row[n]].mean(axis=0), area[n], lo[n], hi[n]])
                    .round(5)
                    .tolist()
                    for n in order[:4]
                ]
                problems.append(
                    dict(
                        layers=[k, number],
                        count=len(diff),
                        area=round(float(area[diff].sum()), 6),
                        samples=samples,
                    )
                )
            for n in np.flatnonzero(overlap & same):
                upper_index = row[n]
                lower_index = base[n]
                # 人行道在路面相交处让出机动车铺装，不能在路中央留下人行道的色块。
                if classes[k][lower_index] < 0 <= classes[number][upper_index]:
                    cuts[k][lower_index].append(surface.tree.geometries[upper_index])
                else:
                    cuts[number][upper_index].append(below.tree.geometries[lower_index])
        surfaces.append(surface)
    for plan, old, rows, drawing in zip(plans, ids, cuts, surfaces):
        if not rows:
            continue
        output = []
        for i, clips in sorted(rows.items()):
            plot = drawing.tree.geometries[i]
            # 两侧三角形的切点可能只差浮点末位。先在同一细网格上合并遮挡面，
            # 防止窄缝在布尔运算中翻转，把已完全覆盖的旧路面重新铺回去。
            cover = sh.union_all(clips)
            rest = sh.difference(plot, cover, grid_size=1.0e-9)
            if sh.area(rest) > 1.0e-8 and sh.area(sh.intersection(rest, cover)) > 1.0e-8:
                raise ArithmeticError(f"第 {i} 个路口裁剪后仍有共面覆盖")
            points = [int(old[i])]
            if sh.area(rest) > 1.0e-8:
                for piece in sh.get_parts(sh.constrained_delaunay_triangles(rest)):
                    if sh.area(piece) <= 1.0e-9:
                        continue
                    p = sh.get_coordinates(piece)[:3]
                    points.extend(p.ravel().tolist())
            output.append(points)
        plan["joins"] = output
    return problems
