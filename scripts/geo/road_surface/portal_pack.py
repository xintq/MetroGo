"""将洞口地形分配到已有街区。原路面的顶点、车道计划、站距和轨面标高均不变。"""

from argparse import ArgumentParser
from pathlib import Path

import numpy as np
import orjson
import shapely as sh

from obstacles import polygons, sections
from medians import median_ribbons
from end_banks import end_banks
from portal_mesh import section_grid, shape
from portal_supports import supports
from portal_terrain import paired_portals, terrain_section
from quay_landing import quay_landing
from rendered import Rendered, rails
from shore_bank import shore_bank
from site_banks import site_banks
from sources import read, save
from surfaces import heights_at, oriented
from verge_banks import high_banks, summary as bank_summary


def plots_in_use(rows, plan):
    """以此前已让开车道的楼基为准，保留各层编号与实际的分栋轮廓。"""
    revised = []
    for label, building, piece, low, high, coords in rows:
        layer = plan.get("sites", {}).get(label, {})
        if piece < 0 and -piece - 1 in layer.get("aprons", []):
            continue
        parts = layer.get("plots", {}).get(str(building), {}).get(str(piece), [coords])
        for ring in parts:
            revised.append([label, building, piece, low, high, ring])
    return revised


def protect_sites(plan, plots, *, include_grounds=True):
    """停车区、运动场、接道及路牌也需要留出原落点和路缘。"""
    shapes = list(plots)
    for site in plan.get("sites", {}).values():
        for area in site.get("grounds", []) if include_grounds else ():
            for patch in [area, *area.get("walks", [])]:
                xyz = np.asarray(patch["vertices"]).reshape(-1, 3)
                indices = np.asarray(patch["faces"]).reshape(-1, 3)
                shapes.extend(sh.polygons(xyz[:, [0, 2]][indices] / 256.0))
        for end in site.get("signs", []):
            if "sign" in end and "bracket" not in end:
                x, _, z, _ = end["sign"]
                shapes.append(sh.Point(x, z))
    return sh.STRtree(shapes) if shapes else None


def planting(key, portal, site, profile, vertices, features, soil, trains):
    """按实际坡面顶点安放松树和灌丛。车道、边缘护栏、桥孔和外墙前均保留树冠净区。"""
    random = np.random.default_rng(int(portal.meters[0]))
    outside = np.abs(profile.across) - portal.half[:, None]
    earth = profile.xyz[:, :, 1] - profile.ground
    chance = 0.195 if key == "dl12" else 0.137
    # 让枝叶成簇，出洞一侧先低后高，洞门前四米不种树。
    clusters = 0.8 + 0.36 * np.sin(portal.meters[:, None] * 0.16 + profile.across * 0.22)
    seed = random.random(profile.across.shape) < chance * clusters
    seed &= (earth > 0.55) & (profile.growth > 0.37) & (outside > 3.1)
    seed |= (
        (random.random(profile.across.shape) < 0.055)
        & (earth > 3.0)
        & (portal.margin[:, None] > 12.0)
    )
    seed &= (~profile.bridge[:, None]) & (portal.margin[:, None] > 7.0)
    wing = (
        (features[:, 1] > 0.62)
        & (np.arange(len(vertices)) >= seed.size)
        & (random.random(len(vertices)) < 0.148)
    )
    indices = np.intersect1d(np.r_[np.flatnonzero(seed), np.flatnonzero(wing)], soil.ravel())
    if not len(indices):
        return indices
    points = sh.points(vertices[indices][:, [0, 2]])
    close = site.paving.tree.query(points, predicate="dwithin", distance=4.2)[0]
    reserved = np.zeros(len(indices), bool)
    reserved[close] = True
    # 翼墙在弯道外侧展开。应以两股露天轨道的实际扫掠区为准，不能由洞轴线外推。
    reserved[trains.query(points, predicate="dwithin", distance=2.86)[0]] = True
    if site.buildings is not None:
        reserved[site.buildings.query(points, predicate="dwithin", distance=4.4)[0]] = True
    return indices[~reserved]


def facade_contacts(vertices, faces, plots, limits, index):
    """只取高于楼基地脚的交叠面。在实际相交多边形上取最高点，不用旁边山顶的高度。"""
    if index is None:
        return {}
    mesh = vertices[np.vstack(faces)]
    mesh = mesh[oriented(mesh) > 1.0e-7]
    footprints = sh.polygons(mesh[:, :, [0, 2]])
    i, j = index.query(footprints, predicate="intersects")
    selected = (mesh[i, :, 1].max(axis=1) > limits[j, 0] + 0.68) & (
        mesh[i, :, 1].min(axis=1) < limits[j, 1] + 0.06
    )
    i, j = i[selected], j[selected]
    if not len(i):
        return {}
    cuts = sh.intersection(footprints[i], plots[j])
    points, owner = sh.get_coordinates(cuts, return_index=True)
    heights = heights_at(mesh[i[owner]], points)
    highest = np.full(len(cuts), -np.inf)
    np.maximum.at(highest, owner, heights)
    bad = (highest > limits[j, 0] + 0.68) & (sh.area(cuts) > 0.00001)
    return {int(k): list(cuts[bad & (j == k)]) for k in np.unique(j[bad])}


def step_back(sites, entries, plots, affected):
    changes = []
    for k, cuts in affected.items():
        tile, number, part = entries[k][:3]
        if part < 0:
            raise ValueError(f"{tile} 人行平台与新增边坡重合")
        revisions = sites.setdefault(tile, {}).setdefault("plots", {}).setdefault(str(number), {})
        if str(part) in revisions:
            raise ValueError(f"{tile} 有已退让的楼角与新增边坡重合，需复核")
        protected = sh.buffer(
            sh.union_all(cuts, grid_size=0.001), 0.32, join_style="mitre", mitre_limit=1.8
        )
        remaining = sh.difference(plots[k], protected, grid_size=0.001)
        shape = sh.simplify(remaining, 0.038, preserve_topology=True)
        parts = list(sections(shape))
        area = sum(p.area for p in parts)
        if not parts or area < plots[k].area * 0.90:
            raise ValueError(f"{tile} 建筑 {number} 退让过大，需调整边坡")
        revisions[str(part)] = [
            np.round(sh.get_coordinates(p.exterior)[:-1], 3).ravel().tolist() for p in parts
        ]
        changes.append(
            dict(tile=tile, building=number, piece=part, area=round(plots[k].area - area, 3))
        )
    return changes


class Neighborhoods:
    """按三角形中心归属街区。相邻街区上的公共点使用同一个毫米坐标。"""

    def __init__(self, tiles, sites):
        self.keys = list(tiles)
        corners = np.array([tiles[k]["c"] for k in self.keys]).reshape(-1, 4, 2)
        self.index = sh.STRtree(sh.polygons(corners[:, [0, 1, 3, 2]]))
        self.sites = sites

    def append_profiles(self, positions, profiles):
        """以整对横断面归属地块。地块共边处复用行坐标，植株只分给一侧。"""
        middle = positions.reshape(-1, 5, 3)[:, 2, :][:, [0, 2]]
        owners = self.index.nearest(sh.points((middle[:-1] + middle[1:]) * 0.5))
        splits = np.r_[0, np.flatnonzero(np.diff(owners)) + 1, len(owners)]
        for start, stop in zip(splits[:-1], splits[1:], strict=True):
            part = profiles[start : stop + 1].copy()
            if stop < len(owners):
                part[-1, 9] &= 127
            site = self.sites.setdefault(self.keys[owners[start]], {})
            block = site.setdefault(
                "portalGround", dict(xyz=[], soil=[], walls=[], casing=[], plants=[])
            )
            block.setdefault("verges", []).append(part.ravel().tolist())

    def append(
        self,
        vertices,
        types,
        attributes,
        plants,
        frames,
        centers,
        *,
        site_fill=False,
        verge=False,
        riprap=False,
    ):
        grouped = {}
        for name, group in zip(("soil", "walls", "casing"), types, strict=True):
            if not len(group):
                continue
            owners = self.index.nearest(sh.points(vertices[group].mean(axis=1)[:, [0, 2]]))
            for k in np.unique(owners):
                grouped.setdefault(int(k), {})[name] = group[owners == k]
        values = np.rint(np.column_stack([vertices * 1000.0, attributes * 100])).astype(np.int32)
        blocks = {}
        for k, subsets in grouped.items():
            site = self.sites.setdefault(self.keys[k], {})
            block = site.setdefault(
                "portalGround", dict(xyz=[], soil=[], walls=[], casing=[], plants=[])
            )
            shift = len(block["xyz"]) // 6
            if site_fill or verge:
                block.setdefault("soilStart", shift)
            if site_fill:
                block["siteFill"] = [len(block["soil"]), int(subsets["soil"].size)]
            if riprap:
                # 松散块石和砌筑墙保留同一套碰撞网格。只记录使用不同贴图的索引区间。
                if "riprap" in block or set(subsets) != {"walls"}:
                    raise ValueError("江滩石坡与其他护墙的分组不符")
                block["riprap"] = [len(block["walls"]), int(subsets["walls"].size)]
            used = np.unique(np.concatenate([faces.ravel() for faces in subsets.values()]))
            block["xyz"].extend(values[used].ravel().tolist())
            for name, faces in subsets.items():
                block[name].extend((np.searchsorted(used, faces.ravel()) + shift).tolist())
            chosen = np.intersect1d(used, plants)
            if len(chosen):
                owners = self.index.nearest(sh.points(vertices[chosen][:, [0, 2]]))
                block["plants"].extend(
                    (np.searchsorted(used, chosen[owners == k]) + shift).tolist()
                )
            blocks[k] = block
        for row, parts in frames:
            key = self.index.nearest(sh.Point(centers[row, [0, 2]]))
            if key not in blocks:
                key = min(
                    blocks,
                    key=lambda k: self.index.geometries[k].distance(sh.Point(centers[row, [0, 2]])),
                )
            blocks[key].setdefault("supports", []).extend(parts)


def build(key, api, source, drawn, incoming, out, baseline=None):
    base = incoming / (key + ".gz")
    target = out / (key + ".gz")
    axis = source / (key + ".tunnels")
    tube = (
        np.empty((0, 8)) if key in ("dl201", "dl202") else np.fromfile(axis, "<f8").reshape(-1, 8)
    )
    scene = read(api / "scenes" / (key + ".gz"))
    tiles = scene["tiles"]
    plan = read(base)
    sites = plan.setdefault("sites", {})
    if any(patch.get("portalGround", {}).get("verges") for patch in sites.values()):
        raise ValueError(f"{key} 已有路堤放坡，不能重复叠加")
    if baseline is None and any("portalGround" in patch for patch in sites.values()):
        raise ValueError(f"{key} 已有洞口土坡，请从初始铺装重算")
    entries = read(source / (key + ".sites.gz"))
    patches = Neighborhoods(tiles, sites)
    pavement = Rendered(drawn / (key + ".rendered"))
    sweep, _ = rails(source / (key + ".corridor"))
    trains = sh.STRtree(sh.polygons(sweep[:, :, [0, 2]]))
    if baseline is None:
        details = landforms(
            key, api, drawn, incoming, scene, plan, axis, tube, entries, pavement, patches, trains
        )
    else:
        # 仅追加路堤时沿用同一轮铺装的洞口、路端和岸线，完整复验退让后的楼脚。
        details = read(baseline / (key + ".json"))
        if "verges" in details:
            raise ValueError("原报告已包含路堤放坡")
    rows = plots_in_use(entries, plan)
    protected = protect_sites(plan, polygons(rows) if rows else [])
    stats, verges = high_banks(
        api, key, scene, plan, drawn, pavement, protected, trains, tube, patches
    )
    details["verges"] = bank_summary(stats, verges)
    save(target, plan)
    return details


def landforms(
    key, api, drawn, incoming, scene, plan, axis, tube, entries, pavement, patches, trains
):
    tiles = scene["tiles"]
    sites = plan["sites"]
    spans = []
    for number, road in enumerate(scene["roads"]):
        if road.get("retired") or not road["bridge"] or number in plan.get("omit", []):
            continue
        points = np.asarray(road["points"]).reshape(-1, 5)
        spans.append(sh.LineString(points[:, [0, 2]] * 0.01))
    bridges = sh.STRtree(spans)
    rows = plots_in_use(entries, plan)
    plots = polygons(rows) if rows else []
    levels = np.asarray([h[3:5] for h in rows])
    estate = sh.STRtree(plots) if rows else None
    protected = protect_sites(plan, plots)
    locations = []
    affected = {}
    for raw in paired_portals(axis) if len(tube) else ():
        result = terrain_section(key, raw, drawn / (key + ".ground"), tiles, pavement, protected)
        if not result:
            continue
        portal, site = result
        near_span = np.zeros(len(portal.center), bool)
        points = sh.points(portal.center[:, [0, 2]])
        near_span[bridges.query(points, predicate="dwithin", distance=16)[0]] = True
        profile = section_grid(portal, site, key, near_span)
        xyz, attributes, faces = shape(portal, site, profile)
        if not np.all(np.isfinite(xyz)):
            raise ValueError(f"{key} 在 {portal.meters[0]} 米处缺少坡脚高程")
        vertices = (np.rint(xyz * 1000) * 0.001).astype(np.float32).astype(float)
        for k, cuts in facade_contacts(vertices, faces, plots, levels, estate).items():
            affected.setdefault(k, []).extend(cuts)
        trees = planting(key, portal, site, profile, vertices, attributes, faces[0], trains)
        frames = supports(portal, site, profile)
        patches.append(xyz, faces, attributes, trees, frames, portal.center)
        locations.append(
            dict(
                begin=round(float(portal.meters[0]), 2),
                end=round(float(portal.meters[-1]), 2),
                mouths=1 + int(portal.both_ends),
                sections=len(portal.center),
                supports=len(frames),
                coveredSpans=int(np.count_nonzero(profile.bridge[1:] & profile.bridge[:-1])),
            )
        )
    changes = step_back(sites, rows, plots, affected)
    medians = median_ribbons(
        api, key, scene, plan, drawn / (key + ".ground"), pavement, protected, trains, tube, patches
    )
    trace = read(incoming.parent / "driving-terminals.json")["lines"][key]
    # 先接好连在一起的支路和步道。其余独立路头不能再次向同一片绿地放坡。
    fixed = protect_sites(plan, plots, include_grounds=False)
    site_fill = site_banks(
        api, key, scene, plan, drawn, pavement, fixed, trains, tube, patches, trace["references"]
    )
    slopes = end_banks(
        api,
        key,
        scene,
        plan,
        trace["references"],
        drawn / (key + ".ground"),
        pavement,
        protected,
        trains,
        tube,
        patches,
    )
    shore = shore_bank(api, key, scene, plan, drawn / (key + ".ground"), pavement, patches)
    landings = quay_landing(scene, plan, drawn / (key + ".ground"), patches)
    return dict(
        sections=locations,
        facades=changes,
        medians=medians,
        endBanks=slopes,
        siteBanks=site_fill,
        shore=shore,
        landings=landings,
    )


if __name__ == "__main__":
    parser = ArgumentParser()
    for arg in ("api", "source", "drawn", "incoming", "output", "reports"):
        parser.add_argument(arg, type=Path)
    parser.add_argument("lines", nargs="+")
    parser.add_argument(
        "--append-verges", type=Path, help="仅在已有洞口地形的铺装上增加路堤，传入同版地形报告目录"
    )
    args = parser.parse_args()
    args.output.mkdir()
    args.reports.mkdir()
    for line in args.lines:
        summary = build(
            line, args.api, args.source, args.drawn, args.incoming, args.output, args.append_verges
        )
        (args.reports / (line + ".json")).write_bytes(orjson.dumps(summary))
        print(
            line,
            len(summary["sections"]),
            "段洞口地形",
            len(summary["facades"]),
            "处楼角退让",
            summary["verges"]["runs"],
            "段路堤放坡",
            flush=True,
        )
