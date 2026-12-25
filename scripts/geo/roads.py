"""把 OSM 道路整理为连续车道，按站点周边地形校准路面、桥面、路肩和树根。"""
from pathlib import Path
from collections import Counter
import gzip
import re
import sys
import numpy as np
import orjson
from scipy.ndimage import gaussian_filter1d
from scipy.spatial import cKDTree
from shapely import line_merge
from shapely.geometry import MultiLineString
from tilelist import tracks, outdoor, size, half, merc
from relief import DEST
from cover import sample

LEVEL = {
    'motorway': 5, 'trunk': 4, 'primary': 3, 'secondary': 2, 'tertiary': 2,
    'trunk_link': 2, 'primary_link': 2, 'motorway_link': 2, 'residential': 1,
    'unclassified': 1, 'service': 0, 'secondary_link': 2, 'tertiary_link': 2,
    'living_street': 1, 'road': 1, 'track': 0, 'busway': 2,
}
LANE_WIDTH = [3., 2.98, 3.18, 3.24, 3.19, 3.57]
MARGIN = [.24, .24, .38, .36, .34, .68]
SPEED = [17, 26, 38, 48, 61, 82]


def shape(meta):
    _, kind, name, ref, one_way, count, speed, bridge, surface = meta
    rank = LEVEL[kind]
    link = kind.endswith('_link')
    if not count:
        count = 1 if link or rank == 0 else (2 if rank < 4 else 4) if not one_way else (2 if rank >= 3 else 1)
    count = min(8, count)
    width = count*LANE_WIDTH[rank] + MARGIN[rank]*2
    if count == 1 and not one_way:
        width = 4.0 if rank == 0 else 4.8
    if re.match(r'^\d+$', speed):
        limit = min(int(speed), SPEED[rank]+14)
    else:
        limit = SPEED[rank]
    return (rank, name or '', ref or '', bool(one_way), count, round(width, 2), max(10, limit), bool(bridge),
            kind == 'track' or surface in ('unpaved', 'dirt', 'ground', 'gravel', 'sand'))


def group_ways(records, origin):
    groups = {}
    endpoints = Counter()
    for meta, pairs in records:
        points = np.array(pairs).reshape(-1, 2)
        points = np.rint((points-origin)*[100, -100]).astype(int)
        points = points[np.r_[True, np.any(np.diff(points, axis=0) != 0, axis=1)]]
        if len(points) < 2:
            continue
        endpoints.update(map(tuple, points))
        groups.setdefault(shape(meta), []).append(points*.01)
    for attr, ways in groups.items():
        # 单向车道不能反转。双向道路可以翻转端点以连接 OSM 分段。
        curves = line_merge(MultiLineString(ways), directed=attr[3])
        for curve in curves.geoms if hasattr(curves, 'geoms') else [curves]:
            if curve.length < 2:
                continue
            pts = np.array(curve.coords)
            junctions = np.array([endpoints[tuple(c)] > 1 for c in np.rint(pts*100).astype(int)])
            yield attr, pts, junctions


def resample(points, nodes, step):
    distances = np.r_[0, np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))]
    samples = np.linspace(0, distances[-1], int(np.ceil(distances[-1]/step))+1)
    fine = np.column_stack([np.interp(samples, distances, v) for v in points.T])
    bend = gaussian_filter1d(fine, .68, axis=0, mode='nearest')
    bend[[0, -1]] = fine[[0, -1]]
    # 相交路口不放隔离栏、灯柱或路段指示牌。
    switches = distances[nodes]
    flags = np.zeros(len(samples), dtype=np.int16)
    if len(switches):
        delta = cKDTree(switches[:, None]).query(samples[:, None])[0]
        flags[delta < 10.1] |= 1
        flags[delta < step*.61] |= 2
    flags[[0, -1]] |= 1
    return bend, flags


def segments(valid):
    boundaries = np.flatnonzero(np.diff(np.r_[False, valid, False]))
    return [(i, j) for i, j in boundaries.reshape(-1, 2) if j-i >= 2]


def tile_keys(pts, origin):
    x, y = merc(origin[0]+pts[:, 0], origin[1]-pts[:, 1])
    return np.floor((x+half)/size).astype(int)*100000 + np.floor((half-y)/size).astype(int)


def tile_id(key):
    x, y = key.split('-')
    return int(x)*100000 + int(y)


def districts(tiles, coords, origin):
    by_key = {tile_id(k): t for k, t in tiles.items()}
    keys = tile_keys(coords, origin)
    y = np.full(len(keys), np.nan)
    for key in np.unique(keys):
        if key in by_key:
            mask = keys == key
            y[mask] = sample(by_key[key], coords[mask])
    return y, keys


def profile(points, initial, rank, bridge, flags, rail, heights, buried, street):
    gap = np.linalg.norm(np.diff(points, axis=0), axis=1)
    distances = np.r_[0, np.cumsum(gap)]
    step = max(1.0, np.mean(gap))
    smooth = gaussian_filter1d(initial, (7+rank*1.8)/step, mode='nearest')
    smooth[0], smooth[-1] = initial[0], initial[-1]
    if bridge:
        # 小河或下穿道路以两端接坡控制，抬高跨中，桥墩由浏览器按跨度设置。
        grade = np.interp(distances, [0, distances[-1]], [initial[0], initial[-1]])
        lift = np.minimum(np.minimum(distances, distances[-1]-distances)*.055, 4.)
        smooth = np.maximum(grade+lift, smooth)
    close, nearest = rail.query(points)
    room = np.clip((close-9)/15, 0, 1)
    # 街面电车与道路平交，只需留出铺装厚度。桥下和地铁区间保留原净空。
    clearance = np.where(street[nearest], .43, 6.52)
    headroom = np.where(buried[nearest], 0, np.maximum(0, smooth-(heights[nearest]-clearance)))
    smooth -= headroom*(1-room)
    # 接近路口时回到同一个地形采样高程，避免支路端点悬空。
    blend = np.where((flags & 2) != 0, .74, np.where((flags & 1) != 0, .3, 0.))
    smooth += blend*(np.minimum(initial-headroom*(1-room), smooth+.65)-smooth)
    cap = np.maximum(.016, gap*(.087 if rank >= 3 else .136))
    # 两次累计最小值等价于沿线路往返限坡，保留低处净空。
    budget = np.r_[0, np.cumsum(cap)]
    smooth = np.minimum.accumulate(smooth-budget)+budget
    smooth = np.minimum.accumulate((smooth+budget)[::-1])[::-1]-budget
    return np.maximum(.36, smooth+.19+rank*.017), distances


def pack(line, raw, rail_data):
    dest = DEST/'scenes'/(line+'.gz')
    saved = Path('before-roads')/(line+'.gz')
    saved.parent.mkdir(exist_ok=True)
    # 地表重烘焙后必须更新缓存，避免沿用上一版边界内的楼房和高程。
    current = dest.read_bytes()
    if not saved.exists() or 'roads' not in orjson.loads(gzip.decompress(current)):
        saved.write_bytes(current)
    city = orjson.loads(gzip.decompress(saved.read_bytes()))
    tiles = city['tiles']
    for tile in tiles.values():
        tile['ways'] = []
    by_key = {tile_id(k): t for k, t in tiles.items()}
    origin = np.array(tracks[line]['track'][0][1:])
    rail_xy = np.vstack(([0, 0], np.cumsum(np.array(rail_data['d']).reshape(-1, 2), axis=0)))*.01
    rail = cKDTree(rail_xy)
    heights = np.array(rail_data['h'])*.01
    sections = np.array(rail_data['sections'])
    chain = np.linspace(0, rail_data['at'][-1], len(rail_xy))
    kinds = sections[np.searchsorted(sections[:, 0], chain, side='right')-1, 1]
    buried = kinds == 0
    street = (kinds == 2) & (line in ('dl201','dl202'))
    pieces = []
    for attr, points, junctions in group_ways(raw, origin):
        step = 3.45 if line == 'dl12' and attr[0] >= 2 else 5.2 if attr[0] >= 2 else 6.4
        sampled, flags = resample(points, junctions, step)
        distances = rail.query(sampled, distance_upper_bound=995)[0]
        for i, j in segments(distances < 995):
            pieces.append((attr, sampled[i:j], flags[i:j]))
    coords = np.vstack([v[1] for v in pieces])
    y, keys = districts(tiles, coords, origin)
    start = 0
    result = []
    ground = []
    for attr, samples, markers in pieces:
        rank, name, ref, one, lanes, width, speed, bridge, dirt = attr
        end = start+len(samples)
        samples_y = y[start:end]
        for i, j in segments(np.isfinite(samples_y)):
            pts = samples[i:j]
            f = markers[i:j]
            level, route = profile(pts, samples_y[i:j], rank, bridge, f, rail, heights, buried, street)
            if route[-1] < 2:
                continue
            arr = np.column_stack([np.rint(pts[:, 0]*100), np.rint(level*100), np.rint(pts[:, 1]*100),
                                   np.rint(route*100), f]).astype(int)
            road_id = len(result)
            result.append(dict(name=name, ref=ref, rank=rank, one=one, lanes=lanes, width=width,
                               speed=speed, bridge=bridge, dirt=dirt, points=arr.ravel().tolist()))
            # 同一条路在图块边缘复用边界顶点，避免方向突变和路面接缝。
            indices = keys[start+i:start+j]
            switches = np.r_[0, np.flatnonzero(np.diff(indices))+1, len(indices)]
            for a, b in zip(switches, switches[1:]):
                stop = min(int(b), len(indices)-1)
                if a < stop:
                    by_key[indices[a]]['ways'].append([road_id, int(a), stop])
            if not bridge:
                ground.append(np.column_stack([pts, level, np.full(len(pts), width*.5)]))
        start = end

    # 同步压实道路旁的地形。近景三角形的三个顶点都要低于路面，坡度突变处留足路肩。
    base = np.vstack(ground)
    tree = cKDTree(base[:, :2])
    for tile in tiles.values():
        side = round(np.sqrt(len(tile['e'])))-1
        c = np.array(tile['c']).reshape(4, 2)
        u, v = np.meshgrid(np.linspace(0, 1, side+1), np.linspace(0, 1, side+1))
        nodes = c[0] + np.outer(u, c[1]-c[0]) + np.outer(v, c[2]-c[0])
        step = np.linalg.norm(c[1]-c[0])/side
        dist, idx = tree.query(nodes, distance_upper_bound=step*1.5+17)
        valid = np.flatnonzero(np.isfinite(dist))
        if not len(valid):
            continue
        edge = dist[valid]-base[idx[valid], 3]
        weight = np.clip(1-(edge-step*.97)/(step*.56+1), 0, 1)
        level = base[idx[valid], 2]-.26
        land = np.asarray(tile['e'])*.2
        land[valid] += weight*(np.minimum(land[valid]+.62, level)-land[valid])
        tile['e'] = np.rint(land*5).astype(int).tolist()
        if tile['t']:
            trees = np.array(tile['t'], dtype=float)
            positions = trees[:, [0, 2]]
            gap, nearest = tree.query(positions)
            trees[:, 1] = sample(tile, positions)
            tile['t'] = trees[gap > base[nearest, 3]+1.5].round(2).tolist()
        if tile.get('grove'):
            plants = np.array(tile['grove']).reshape(-1, 4)
            positions = plants[:, [0, 2]]*.1
            gap, nearest = tree.query(positions)
            plants[:, 1] = np.rint(sample(tile, positions)*10)
            tile['grove'] = plants[gap > base[nearest, 3]+2.7].ravel().tolist()
    city['roads'] = result
    output = gzip.compress(orjson.dumps(city), compresslevel=5, mtime=0)
    temp = dest.with_suffix('.next')
    temp.write_bytes(output)
    temp.replace(dest)
    print(line, len(result), '条连续道路', round(sum(w['points'][-2] for w in result)*.00001, 1), 'km',
          round(len(output)/1e6, 2), 'MB', flush=True)


if __name__ == '__main__':
    records = orjson.loads(Path('roadnetwork.json').read_bytes())
    railways = orjson.loads((DEST / 'tracks.json').read_bytes())
    for name in sys.argv[1:] or outdoor:
        pack(name, records[name], railways[name])
