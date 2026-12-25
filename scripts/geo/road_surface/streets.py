"""把发布的折线变成按米计算的道路断面，并在四个城市各建一次原始节点索引。"""
from collections import defaultdict
from functools import lru_cache

import numpy as np
from scipy.spatial import cKDTree
import shapely as sh

from deck_levels import set_levels
from court_entries import drive_entries
from sources import WALK, origin, read, zone
from survey import grid_delta, interpolate, tile_uv

NEAR_RAIL, NO_OVERHEAD, NO_PIER, RAISED_DECK = 8, 16, 32, 64
# 现有四城局部坐标绝对值小于 44 千米。1/256 米共边可由 Float32 精确表示，
# 外侧弯道与共用开口不会在上传时分别向两边舍入。
GRID = 256
# 两米半径的路端相邻顶点之间，圆弧和弦的最大偏差约 6 毫米。
END_ARC_STEPS = 20


def align(points):
    return np.floor(points*GRID+.5)/GRID


def dot(a, b):
    return np.einsum("ij,ij->i", a, b)


def norm(v):
    return np.hypot(v[:, 0], v[:, 1])


def unit(v):
    return v / np.maximum(.00001, norm(v))[:, None]


def across(v):
    return v[:, [1, 0]] * [-1., 1.]


def cross(a, b):
    return a[..., 0]*b[..., 1] - a[..., 1]*b[..., 0]


def project(points, a, b):
    delta = b-a
    t = np.clip(dot(points-a, delta)/np.maximum(.000001, dot(delta, delta)), 0, 1)
    return t, a + t[:, None]*delta


def splice(rows):
    """每个路段的首行、末行和所属道路。路段永远不跨多条 OSM 道路。"""
    sizes = np.array([len(row) for row in rows], dtype=np.int32)
    assert np.min(sizes) >= 2
    tail = sizes.cumsum()-1
    head = tail-sizes+1
    return head, tail, np.repeat(np.arange(len(rows), dtype=np.int32), sizes)


def deduplicate(roads, tiles, slack):
    """只合并完全沿原路折返的双向折线。单行环岛、并列车道和专用桥保持不变。"""
    stops = {}
    for i,road in enumerate(roads):
        points = road["points"]
        if road["one"] or road["bridge"] or road.get("retired") or len(points)<20:
            continue
        if points[0:3]!=points[-5:-2] or len(points)%10:
            continue
        if any(road.get(key) for key in ("through","underpass","transitions","waterBridge","pierSites")):
            continue
        rows = np.asarray(points).reshape(-1,5)
        half = len(rows)//2
        if rows[half-1,3]!=rows[half,3] or not np.array_equal(rows[:,:3],rows[::-1,:3]):
            continue
        # 水灵山路的往返两段使用完全相同的测点。合并两份限高，消除中间的零长度段。
        stops[i] = half-1
        road["points"] = points[:5*half]
        slack[i] = np.minimum(slack[i][:half],slack[i][:half-1:-1])
    if stops:
        for tile in tiles.values():
            if "ways" not in tile:
                continue
            tile["ways"] = [[i,a,min(b,stops.get(i,b))] for i,a,b in tile["ways"] if a<stops.get(i,b)]
    return stops


class Ground:
    """把采样点按瓦片分组。量取与游戏三角网相同的原格和加密格高程。"""

    def __init__(self, tiles):
        self.tiles = list(tiles.values())
        corners = np.array([t["c"] for t in self.tiles]).reshape(-1, 4, 2)
        self.centers = cKDTree(corners.mean(axis=1))
        self.base = []
        self.delta = {}
        for tile in self.tiles:
            n = round(len(tile["e"])**.5)
            self.base.append(np.array(tile["e"]).reshape(n, n)*.2)

    def heights(self, points):
        result = np.full(len(points), np.nan)
        left = np.arange(len(points))
        for order in range(1, min(5, len(self.tiles)+1)):
            if not len(left):
                break
            owners = self.centers.query(points[left], k=[order])[1].ravel()
            ids = np.argsort(owners)
            keys = owners[ids]
            for group in np.split(ids, np.flatnonzero(np.diff(keys))+1):
                key = owners[group[0]]
                idx = left[group]
                tile = self.tiles[key]
                uv = tile_uv(tile["c"], points[idx])
                valid = ((uv >= -1e-8) & (uv <= 1+1e-8)).all(axis=1)
                if not valid.any():
                    continue
                result[idx[valid]] = interpolate(self.base[key], uv[valid])
                if "slopes" in tile:
                    if key not in self.delta:
                        self.delta[key] = grid_delta(tile)
                    result[idx[valid]] += interpolate(self.delta[key], uv[valid])*.01
            left = left[np.isnan(result[left])]
        return result


@lru_cache(maxsize=1)
def junctions(folder, city):
    """米制坐标已与场景对齐。按 OSM 原始共点辨认地面路口及隧道入口。"""
    nodes = defaultdict(list)
    for way, tags, coords in read(folder / (city+".gz")):
        if tags["highway"] in WALK:
            continue
        for index, xy in enumerate(coords):
            nodes[tuple(xy)].append((way, tags, index, coords))
    points = np.array(list(nodes))*.01
    arms = list(nodes.values())
    shared = [i for i, rows in enumerate(arms) if len(rows) > 1]
    return cKDTree(points), arms, cKDTree(points[shared])


class StreetMap:
    def __init__(self, api, survey, line):
        self.line = line
        self.survey = survey
        data = read(api / "scenes" / (line+".gz"))
        self.tiles = data["tiles"]
        self.ground = Ground(self.tiles)
        self.roads = roads = data["roads"]
        self.offset = origin(self.tiles, zone(line))
        ground = read(survey / (line+".bounds.gz"))
        self.girders = ground["spans"]
        self.spans = set(map(int, self.girders))
        self.rails = np.asarray(ground["rails"])*.001
        self.rail_tree = cKDTree(self.rails[:, [0, 2]])
        self.avenue = np.asarray(ground["streets"])*.001
        self.truncated = deduplicate(roads,self.tiles,ground["slack"])
        self.slack = np.concatenate(ground["slack"])*.001
        self.osm, self.arms, self.shared = junctions(survey, line[:2])
        rows = [np.asarray(r["points"], dtype=np.int64).reshape(-1, 5) for r in roads]
        self.head, self.tail, self.owner = splice(rows)
        points = np.vstack(rows)
        self.local = np.arange(len(points)) - self.head[self.owner]
        self.xy = points[:, [0, 2]]*.01
        self.y = points[:, 1]*.01
        self.m = points[:, 3]*.01
        self.flags = points[:, 4].copy()
        self.rank = np.asarray([r["rank"] for r in roads])[self.owner]
        self.half = np.asarray([r["width"]*.5 for r in roads])[self.owner]
        self.bridge = np.asarray([r["bridge"] for r in roads])[self.owner]
        self.enabled = np.array([not r.get("retired") for r in roads])
        self.ends = np.column_stack((self.head[self.enabled], self.tail[self.enabled])).ravel()
        self.outward = np.tile([-1, 1], self.enabled.sum())
        self.active = self.enabled[self.owner]
        self.active[self.tail] = False
        self.start = np.flatnonzero(self.active)
        self.seg = np.full(len(points), -1, dtype=int)
        self.seg[self.start] = np.arange(len(self.start))
        self.edges = self.seg[self.ends-(self.outward > 0)]
        self.left = np.maximum(np.arange(len(points))-1, self.head[self.owner])
        self.right = np.minimum(np.arange(len(points))+1, self.tail[self.owner])
        self.normal = across(unit(self.xy[self.right]-self.xy[self.left]))
        self.fixed = np.zeros(len(points), bool)
        for i, road in enumerate(roads):
            for j, profile in road.get("transitions", {}).items():
                idx = self.head[i]+int(j)
                self.normal[idx] = [profile["rightX"], profile["rightZ"]]
                self.half[idx] = profile["half"]
                self.y[idx] = profile["y"]
                self.fixed[idx] = True
        self.court_entries = drive_entries(self)
        self.input = self.y.copy()
        self.deck_levels, self.upper_links = set_levels(self)
        self.base = self.y.copy()
        self.a = self.xy[self.start]
        self.b = self.xy[self.start+1]
        self.dir = unit(self.b-self.a)
        self.len = norm(self.b-self.a)
        self.sid = self.owner[self.start]
        self.high = self.bridge[self.start] | (((self.flags[self.start] | self.flags[self.start+1]) & RAISED_DECK) > 0)
        self.lines = sh.linestrings(np.stack((self.a, self.b), axis=1))
        self.index = sh.STRtree(self.lines)
        self.exposed, self.nearest = self.rail_tree.query(self.xy)
        self.names = list(self.tiles.keys())
        self.tile = np.full(len(self.start), -1, dtype=np.int32)
        for index, district in enumerate(self.tiles.values()):
            for road, begin, end in district.get("ways", ()):
                if not self.enabled[road]:
                    continue
                first = self.seg[self.head[road]]
                self.tile[first+begin:first+end] = index
        assert np.all(self.tile >= 0)
        for quay in self.quays:
            row = quay["row"]
            deck = (self.sid == row) & (self.local[self.start] >= quay["first"])
            self.tile[deck] = self.names.index(quay["tile"])
        self.build_edges()

    def build_edges(self):
        off = self.normal*self.half[:, None]
        self.rim = align(np.stack((self.xy-off, self.xy+off), axis=1))
        assert np.max(abs(self.rim))<65536
        self.set_faces()

    def set_faces(self):
        self.quads = np.concatenate((self.rim[self.start], self.rim[self.start+1, ::-1]), axis=1)
        a, b, c, d = self.quads.transpose(1, 0, 2)
        self.folded = (cross(b-a, d-a) >= -1.e-6) | (cross(c-b, d-b) >= -1.e-6)
        face = sh.polygons(self.quads)
        if self.folded.any():
            face[self.folded] = sh.convex_hull(face[self.folded])
        self.poly = face
        self.patches = sh.STRtree(face)

    def projected_height(self, seg, t):
        p = self.start[seg]
        return self.y[p] + (self.y[p+1]-self.y[p])*t

    def along(self, seg, points):
        return project(points, self.a[seg], self.b[seg])

    def overlap(self):
        """同一路上相邻的两个普通四边形只有一条共边，不会构成重复路面。"""
        i, j = self.patches.query(self.poly)
        use = (i > j) & ((self.sid[i] != self.sid[j]) | (i-j > 1) | self.folded[i] | self.folded[j])
        i, j = i[use], j[use]
        use = sh.intersects(self.poly[i], self.poly[j])
        return i[use], j[use]
