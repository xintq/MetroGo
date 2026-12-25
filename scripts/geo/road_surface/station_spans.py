"""将站外道路逐段投影回 OSM。按原图共用节点组装连续桥面，保留双向和匝道。"""

from collections import defaultdict
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
import shapely as sh

from survey import read, origin, zone
from sources import MOTOR
from streets import norm


class Ways:
    def __init__(self, source, city):
        rows = [
            (way, tags, v)
            for way, tags, v in read(source / (city + ".gz"))
            if tags["highway"].removesuffix("_link") in MOTOR and len(v) > 1
        ]
        self.ids = np.asarray([way for way, tags, v in rows], int)
        self.tags = [tags for way, tags, v in rows]
        self.bridges = np.asarray(
            [tags.get("bridge", "no") not in ("no", "0") for tags in self.tags]
        )
        self.index = sh.STRtree([sh.LineString(np.asarray(v) * 0.01) for _, _, v in rows])

    def identify(self, site, shape):
        shift = origin(site["tiles"], zone(site["rail"]["line"]))
        q = shape + shift
        middle = q.mean(axis=1)
        i, j = self.index.query(sh.points(middle), predicate="dwithin", distance=0.52)
        # 只比较中点会把交叉口的引道配到横街。短段和长段同样比较两端。
        lines = self.index.geometries[j]
        score = sh.distance(sh.points(middle[i]), lines) + 0.5 * sh.distance(
            sh.points(q[i]), lines[:, None]
        ).sum(axis=1)
        nearest = np.full(len(q), np.inf)
        np.minimum.at(nearest, i, score)
        ok = (nearest[i] == score) & (score < 0.58)
        matched = np.full(len(q), -1)
        matched[i[ok]] = j[ok]
        return matched


class StationWays:
    def __init__(self, site, osm):
        plans = next(
            (t["stationPaving"] for t in site["tiles"].values() if t.get("stationPaving")), []
        )
        self.plans = plans
        self.site = site
        self.osm = osm
        exclude = {(key, i) for p in plans for key, rows in p.get("rows", {}).items() for i in rows}
        pairs = []
        records = []
        locked = []
        for key, t in site["tiles"].items():
            deck = set(t.get("stationDeckLinks", ()))
            for road in t.get("stationDecks", ()):
                deck.update(road["rows"])
            walks = plans[0].get("walks", {}).get(key, {}) if plans else {}
            for i, r in enumerate(t["r"]):
                if np.hypot(r[1] - r[4], r[3] - r[6]) < 0.1:
                    continue
                pairs.append((key, i))
                records.append(r[:8])
                locked.append(i in deck or (key, i) in exclude or i in walks or str(i) in walks)
        self.pairs = pairs
        self.locked = np.asarray(locked, bool)
        self.rows = np.asarray(records).reshape(-1, 8)
        self.road = self.rows[:, 7] != 0
        self.half = self.rows[:, 0] * 0.5
        self.pathways = self.rows[:, [1, 3, 4, 6]].reshape(-1, 2, 2)
        self.nodes, self.ends = np.unique(self.pathways.reshape(-1, 2), axis=0, return_inverse=True)
        self.ends = self.ends.reshape(-1, 2)
        self.mid = self.pathways.mean(axis=1)
        self.length = norm(self.pathways[:, 1] - self.pathways[:, 0])
        self.distance = norm(self.mid)
        self.index = sh.STRtree(sh.linestrings(self.pathways))
        self.way = np.full(len(self.rows), -1, int)
        if self.road.any():
            self.way[self.road] = osm.identify(site, self.pathways[self.road])
        self.bridge = (self.way >= 0) & osm.bridges[self.way] & (~self.locked)
        self.incident = defaultdict(list)
        for i in np.flatnonzero(self.road):
            for node in self.ends[i]:
                self.incident[node].append(int(i))

    def classify(self, selection):
        a, b = self.ends[selection].T
        links = coo_matrix((np.ones(len(a)), (a, b)), shape=(len(self.nodes), len(self.nodes)))
        _, groups = connected_components(links, directed=False)
        return groups[a]

    def crossings(self, rows):
        # 路口的共用顶点与空间交叉分开统计，桥头本身不构成立交。
        i, j = self.index.query(self.index.geometries[rows], predicate="intersects")
        i = rows[i]
        connected = (self.ends[i, :, None] == self.ends[j, None, :]).any(axis=(1, 2))
        keep = ~connected & ~np.isin(j, rows)
        return i[keep], j[keep]

    def parts(self):
        rows = np.flatnonzero(self.bridge)
        if not len(rows):
            return
        groups = self.classify(rows)
        for n in np.unique(groups):
            group = rows[groups == n]
            # 路面在 695 到 888 米间渐隐，完整落在渐隐区外的桥组才可跳过。
            if self.distance[group].min() > 895:
                continue
            yield group

    def labels(self, rows):
        return sorted(int(self.osm.ids[k]) for k in np.unique(self.way[rows]) if k >= 0)

    def junctions(self, rows):
        counts = np.bincount(self.ends[rows].ravel(), minlength=len(self.nodes))
        out = np.unique(self.ends[self.road & ~np.isin(np.arange(len(self.rows)), rows)])
        return out[counts[out] > 0]
