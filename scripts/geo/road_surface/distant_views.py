"""对没有布设实体洞门的远处道路做视线筛查。只以实际开挖后的地形和已退让的楼体为遮挡。"""

from argparse import ArgumentParser
from pathlib import Path
import numpy as np
from numba import njit
import orjson
import shapely as sh
from scipy.spatial import cKDTree

from end_grounds import terrain_faces
from obstacles import polygons
from portal_pack import plots_in_use
from sources import read
from streets import norm


@njit(cache=True)
def bins(faces, origin, size, columns, rows):
    """用三角形外接矩形建格网，只从当前格子查找可能挡住视线的地面。"""
    counts = np.zeros(columns * rows, np.int64)
    offsets = np.zeros(len(counts) + 1, np.int64)
    entries = np.zeros(1, np.int32)
    for stage in range(2):
        for k in range(len(faces)):
            tri = faces[k]
            left = int((tri[:, 0].min() - origin[0]) / size)
            right = int((tri[:, 0].max() - origin[0]) / size)
            first = int((tri[:, 2].min() - origin[1]) / size)
            last = int((tri[:, 2].max() - origin[1]) / size)
            for x in range(left, right + 1):
                for z in range(first, last + 1):
                    index = x + columns * z
                    if stage:
                        entries[offsets[index] + counts[index]] = k
                    counts[index] += 1
        if stage == 0:
            offsets[1:] = np.cumsum(counts)
            entries = np.empty(offsets[-1], np.int32)
            counts[:] = 0
    return offsets, entries


@njit(cache=True)
def above_surface(eyes, targets, faces, origin, size, columns, offsets, entries):
    """沿每条视线每隔至多 3 米查地面高度，去掉洞口和镜头附近的短段。"""
    visible = np.ones(len(eyes), np.bool_)
    for ray in range(len(eyes)):
        dx, dy, dz = eyes[ray] - targets[ray]
        distance = np.sqrt(dx * dx + dz * dz)
        count = int(np.ceil(distance / 3.0))
        for step in range(3, count - 6):
            if not visible[ray]:
                break
            t = step / count
            x = targets[ray, 0] + t * dx
            y = targets[ray, 1] + t * dy
            z = targets[ray, 2] + t * dz
            col = int((x - origin[0]) / size)
            row = int((z - origin[1]) / size)
            block = col + row * columns
            if col < 0 or col >= columns or row < 0 or block >= len(offsets) - 1:
                continue
            for k in range(offsets[block], offsets[block + 1]):
                a, b, c = faces[entries[k]]
                if max(a[1], b[1], c[1]) < y + 0.36:
                    continue
                u, v = b[0] - a[0], b[2] - a[2]
                m, n = c[0] - a[0], c[2] - a[2]
                det = u * n - m * v
                first = ((x - a[0]) * n - (z - a[2]) * m) / det
                if first < 0 or first > 1:
                    continue
                second = (u * (z - a[2]) - v * (x - a[0])) / det
                if second < 0 or first + second > 1:
                    continue
                level = a[1] + first * (b[1] - a[1]) + second * (c[1] - a[1])
                if level > y + 0.36:
                    visible[ray] = False
                    break
    return visible


def unblocked(eyes, targets, houses, limits, viewer=None, bounds=None):
    rays = sh.linestrings(np.stack([eyes[:, [0, 2]], targets[:, [0, 2]]], axis=1))
    i, j = houses.query(rays, predicate="intersects")
    cuts = sh.intersection(rays[i], houses.geometries[j])
    p, owner = sh.get_coordinates(cuts, return_index=True)
    a, b = i[owner], j[owner]
    origin = eyes[a]
    direction = targets[a] - origin
    offset = p - origin[:, [0, 2]]
    weight = np.sum(offset * direction[:, [0, 2]], axis=1) / np.sum(
        direction[:, [0, 2]] ** 2, axis=1
    )
    y = origin[:, 1] + weight * direction[:, 1]
    hit = (
        (y > limits[b, 0] + 0.12) & (y < limits[b, 1] - 0.12) & (weight > 0.022) & (weight < 0.992)
    )
    if bounds is not None:
        # 远景道路所在的地块不一定绘制楼房。只以列车附近两档画质均装入的完整街区
        # 作遮挡。按列车位置计算装卸距离，镜头的横移仅用于观察射线。
        center = viewer[a][:, [0, 2]]
        gap = np.maximum(bounds[b, 0] - center, center - bounds[b, 1])
        hit &= norm(np.maximum(gap, 0)) < 725.0 - 64.0
    return np.bincount(a[hit], minlength=len(eyes)) == 0


def candidate_tiles(data, index, side, count):
    for tile in data["tiles"].values():
        for road, first, last in tile.get("ways", []):
            if road == index and (first == 0 if side < 0 else last == count - 1):
                yield np.array(tile["c"]).reshape(4, 2)
                break


def survey(api, build, line, background=None):
    report = read(build / "reports" / (line + ".json"))
    if not report["sheltered"]:
        return []
    data = read(api / "scenes" / (line + ".gz"))
    plan = read(build / "paving" / (line + ".gz"))
    source = build / "source"
    rows = plots_in_use(read(source / (line + ".sites.gz")), plan)
    houses = sh.STRtree(polygons(rows)) if rows else None
    limits = np.asarray([h[3:5] for h in rows])
    bounds = None
    if background is not None:
        blocks = np.array([data["tiles"][h[0]]["c"] for h in rows]).reshape(-1, 4, 2)
        bounds = np.stack((blocks.min(axis=1), blocks.max(axis=1)), axis=1)
    track = np.asarray(read(source / (line + ".bounds.gz"))["rails"]) * 0.001
    tree = cKDTree(track[:, [0, 2]])
    length = [len(w["points"]) // 5 for w in data["roads"]]
    for number, last in plan.get("truncated", []):
        length[number] = last + 1
    begin = np.r_[0, np.cumsum(length)]
    results = []
    for index, side, way, reason in report["sheltered"]:
        road = data["roads"][index]
        points = np.array(road["points"]).reshape(-1, 5)[: length[index], :3] * 0.01
        first = 0 if side < 0 else len(points) - 1
        tip = points[first].copy()
        tip[1] = road.get("transitions", {}).get(str(first), {}).get("y", tip[1])
        tip[1] += plan["delta"][begin[index] + first] * 0.001
        dist = np.full(len(track), np.inf)
        if background is None:
            tiles = list(candidate_tiles(data, index, side, len(points)))
        else:
            keys = background[f"{line}/{index}/{side}"]
            tiles = [np.array(data["tiles"][k]["c"]).reshape(4, 2) for k in keys]
        if not len(tiles):
            raise ValueError(f"{line} 远景道路 {index} 没有地块")
        for corners in tiles:
            gap = np.maximum(
                corners.min(axis=0) - track[:, [0, 2]], track[:, [0, 2]] - corners.max(axis=0)
            )
            dist = np.minimum(dist, norm(np.maximum(gap, 0)))
        # 高画质 1060 米，加 140 米保留区和最迟 64 米的加载队列刷新距离。
        along = track[dist <= 1264.0]
        found = dict(
            line=line,
            road=index,
            way=way,
            side=side,
            reason=reason,
            nearest=round(float(tree.query(tip[[0, 2]])[0]), 2),
            points=len(along),
            sightLines=0,
            terrain=0,
            buildings=0,
            open=0,
            examples=[],
        )
        results.append(found)
        if not len(along):
            continue
        origin = tip[[0, 2]]
        direction = (tip - points[first - side])[[0, 2]]
        normal = direction[[1, 0]] * [-1.0, 1.0] / np.linalg.norm(direction)
        targets = np.tile(tip, (3, 1))
        targets[:, 1] += 0.22
        targets[:, [0, 2]] += np.array([-1.0, 0.0, 1.0])[:, None] * normal * road["width"] * 0.36
        axis = origin - along[:, [0, 2]]
        right = axis[:, [1, 0]] * [-1.0, 1.0] / norm(axis)[:, None]
        low = np.minimum(along[:, [0, 2]].min(axis=0), origin) - 22
        high = np.maximum(along[:, [0, 2]].max(axis=0), origin) + 22
        ground = terrain_faces(
            build / "drawn" / (line + ".ground"), data["tiles"], np.r_[low, high]
        )
        corner = ground[:, :, [0, 2]].min(axis=(0, 1)) - 1.0
        span = ground[:, :, [0, 2]].max(axis=(0, 1)) - corner
        size = 13.0
        cols, num = np.floor(span / size).astype(int) + 2
        offsets, entries = bins(ground, corner, size, cols, num)
        for altitude, offset in (
            (2.4, 0.0),
            (5.6, 0.0),
            (8.8, 0.0),
            (5.6, -8.0),
            (5.6, 8.0),
            (8.8, -10.0),
            (8.8, 10.0),
        ):
            camera = along[:, :3].copy()
            camera[:, 1] += altitude
            camera[:, [0, 2]] += right * offset
            eyes = np.repeat(camera, 3, axis=0)
            goals = np.tile(targets, (len(camera), 1))
            keep = above_surface(eyes, goals, ground, corner, size, cols, offsets, entries)
            found["sightLines"] += len(eyes)
            found["terrain"] += int(len(eyes) - keep.sum())
            visible = np.flatnonzero(keep)
            if houses is not None:
                open_rays = unblocked(
                    eyes[visible], goals[visible], houses, limits, along[visible // 3, :3], bounds
                )
                found["buildings"] += int(len(visible) - open_rays.sum())
                visible = visible[open_rays]
            found["open"] += len(visible)
            for row in visible[: max(0, 5 - len(found["examples"]))]:
                found["examples"].append(
                    [round(float(along[row // 3, 4]), 1), altitude, offset, int(row % 3)]
                )
    return results


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("api", type=Path)
    parser.add_argument("build", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--background", type=Path)
    args = parser.parse_args()
    background = read(args.background) if args.background else None
    checks = []
    for name in sorted((args.api / "scenes").glob("*.gz")):
        for record in survey(args.api, args.build, name.stem, background):
            checks.append(record)
            print(
                record["line"],
                record["road"],
                record["nearest"],
                record["sightLines"],
                record["open"],
                flush=True,
            )
    totals = {k: sum(r[k] for r in checks) for k in ["sightLines", "terrain", "buildings", "open"]}
    totals["outside"] = sum(r["points"] == 0 for r in checks)
    totals["constrained"] = len(checks)
    if background is not None:
        totals["stableBuildingRadius"] = 725 - 64
        totals["background"] = True
    print(totals)
    with args.output.open("xb") as file:
        file.write(orjson.dumps(dict(**totals, checks=checks), option=orjson.OPT_INDENT_2) + b"\n")
    if totals["open"]:
        raise SystemExit(f"有 {totals['open']} 条抽查视线可见受限路端，请核查 {args.output}")
