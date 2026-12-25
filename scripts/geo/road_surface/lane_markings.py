"""同一街道的分段共用连续里程。对两条同向且没有横街的车道延续边线及虚线相位。"""

from dataclasses import dataclass

import numpy as np
import shapely as sh

from end_grades import continuations


@dataclass
class PaintRuns:
    group: np.ndarray
    shift: np.ndarray
    straight: np.ndarray
    rows: list


def surface_ranks(net, mesh):
    """沥青主路保持完整的路幅，砂石材质从主路的实际边缘往外过渡。"""
    grades = np.array([-1 if road["dirt"] else road["rank"] for road in net.roads])
    rank = grades[net.sid[mesh.owner]]
    gravel = np.flatnonzero((rank == -1) & ~mesh.locked)
    if not len(gravel):
        return rank, 0
    i, j = net.patches.query(sh.points(mesh.xz[gravel]), predicate="dwithin", distance=0.08)
    paved = (grades[net.sid[j]] >= 0) & ~mesh.omitted[j]
    nodes, segments = gravel[i[paved]], j[paved]
    t, _ = net.along(segments, mesh.xz[nodes])
    level = net.projected_height(segments, t)
    same = np.unique(nodes[np.abs(level - mesh.y[nodes]) < 0.45])
    rank[same] = 0
    return rank, len(same)


def outer_distances(net, ends, runs):
    """出图的最后一段可能只有数米，渐隐区从同一条路的前段连续量取。"""
    count = len(net.roads)
    left = np.full(count, -np.inf)
    right = np.full(count, np.inf)
    length = net.m[net.tail] - net.m[net.head]
    nodes = np.asarray(ends.outer, int)
    streets = net.owner[nodes]
    first = streets[net.head[streets] == nodes]
    last = streets[net.tail[streets] == nodes]
    left[runs.group[first]] = runs.shift[first]
    right[runs.group[last]] = runs.shift[last] + length[last]
    before = runs.shift - left[runs.group]
    after = right[runs.group] - runs.shift - length
    bounds = np.column_stack([before, after])
    if np.min(bounds) < -0.001:
        raise ValueError(f"{net.line} 渐隐区越过街道起讫点")
    return np.clip(bounds, 0.0, 83.0)


def compatible(a, b):
    if any(a.get(k) or b.get(k) for k in ("dirt", "underpass", "transitions")):
        return False
    # 桥名和所接道路的名字可能不同。只在实际的桥头允许更名，
    # 后面还会核对同层支路、行驶方向、两侧路缘与车道数。
    if a["name"] != b["name"] and bool(a.get("bridge")) == bool(b.get("bridge")):
        return False
    return a["rank"] > 0 and all(a[k] == b[k] for k in ("rank", "one", "width", "lanes"))


def strip_runs(net, mesh):
    n = len(net.roads)
    owner = np.arange(n)
    offsets = np.zeros(n)
    straight = np.zeros(len(net.xy), bool)
    oneway = np.array([road["one"] for road in net.roads])
    first, last, sign = continuations(net.xy, net.y, net.start, net.owner, oneway)
    # 同向的两臂由前路末点接后路首点。不同方向的双行道仍各自放样。
    begins, stops = net.start[first], net.start[last] + 1
    same = (sign < 0) & (np.abs(net.y[begins] - net.y[stops]) < 0.015)
    same &= ~mesh.omitted[first] & ~mesh.omitted[last]
    same &= (net.local[begins] == 0) & (stops == net.tail[net.owner[stops]])
    same &= np.max(abs(net.trim[begins] - net.trim[stops]), axis=1) < 0.01
    eligible = np.asarray(
        [
            i
            for i in np.flatnonzero(same)
            if compatible(net.roads[net.sid[first[i]]], net.roads[net.sid[last[i]]])
        ],
        int,
    )
    if not len(eligible):
        return PaintRuns(owner, offsets, straight, [])
    begin, stop = begins[eligible], stops[eligible]
    a, b = net.owner[stop], net.owner[begin]
    # 节点本身是双臂，附近也可能有一条横街穿过。核对完整路幅前后八米的
    # 同层铺装，立交上方的不同道路无需切断下层标线。
    center = net.xy[begin]
    limits = np.stack(
        [center - net.dir[last[eligible]] * 8.15, center, center + net.dir[first[eligible]] * 8.15],
        axis=1,
    )
    corridors = sh.linestrings(limits)
    i, j = net.patches.query(corridors, predicate="dwithin", distance=net.half[begin] + 0.32)
    # U 形折返的另一股路面也可能与本路共用编号，如大连数字三路。
    # 仅排除沿这两段实际里程抵达接缝的部分，不能把折返车道当成直行延长线。
    p = net.start[j]
    reach = 8.15 + net.half[begin[i]] + 0.32
    upstream = (net.sid[j] == a[i]) & (net.m[stop[i]] - net.m[p + 1] <= reach)
    downstream = (net.sid[j] == b[i]) & (net.m[p] - net.m[begin[i]] <= reach)
    other = ~(upstream | downstream | mesh.omitted[j])
    i, j = i[other], j[other]
    elevation = net.projected_height(j, net.along(j, center[i])[0])
    clear = a != b
    clear[i[abs(elevation - net.y[begin[i]]) < 4.2]] = False
    pairs = {int(x): int(y) for x, y in zip(a[clear], b[clear], strict=True)}
    linked = set(pairs.values())
    rows = []
    for head in sorted(set(pairs) - linked):
        current = head
        while True:
            start, end = net.head[current], net.tail[current]
            limit = min(8.15, net.m[end] - net.m[start] - 0.12)
            u = (
                int(np.searchsorted(net.m[start : end + 1], net.m[start] + limit, "right"))
                if current != head
                else 0
            )
            v = (
                len(net.m[start : end + 1])
                - int(np.searchsorted(net.m[start : end + 1], net.m[end] - limit))
                if current in pairs
                else 0
            )
            straight[start : start + u] = True
            straight[end + 1 - v : end + 1] = True
            rows.append([current, head, round(offsets[current] * 100), u, v])
            if current not in pairs:
                break
            following = pairs[current]
            offsets[following] = offsets[current] + net.m[end] - net.m[start]
            owner[following] = head
            current = following
    return PaintRuns(owner, offsets, straight, rows)
