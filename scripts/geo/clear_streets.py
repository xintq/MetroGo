"""查找不同地图来源间的错位。将侵入路面的楼角裁至路缘，清退车道和楼内的树木。"""
import gzip
import json
from pathlib import Path
import sys

import numpy as np
import orjson
import shapely as sh
from shapely.geometry import Polygon

from relief import DEST


def road_segments(data):
    # 转为连续道路的每一段，包含路面高程和半幅宽度。天桥下净空足够时保留底层建筑。
    chunks = []
    if 'roads' in data:
        for road in data['roads']:
            xyz = np.array(road['points']).reshape(-1, 5)[:, :3]*.01
            chunks.append(np.column_stack([xyz[:-1], xyz[1:], np.full(len(xyz)-1, road['width']*.5)]))
        if data.get('tramClearance'):
            rail=np.array(data.pop('tramClearance'))
            chunks.append(np.column_stack([rail[:,0],rail[:,4],rail[:,1],rail[:,2],rail[:,4],rail[:,3],
                                           np.full(len(rail),18.1)]))
    else:
        for tile in data['tiles'].values():
            if not tile['r']:
                continue
            roads = np.array(tile['r'])
            if roads.shape[1] > 7:
                roads = roads[roads[:, 7] != 0]  # 过街通道可穿过裙楼门廊。
            if len(roads):
                chunks.append(np.column_stack([roads[:, 1:7], roads[:, 0]*.5]))
    if not chunks:
        return None
    samples = np.vstack(chunks)
    geometry = sh.linestrings(samples[:, [0, 2, 3, 5]].reshape(-1, 2, 2))
    return sh.STRtree(geometry), samples[:, 6], (samples[:, 1]+samples[:, 4])*.5


def parts(polygon):
    if polygon.is_empty:
        return
    if polygon.geom_type == 'Polygon':
        if len(polygon.interiors):
            # 游戏的立面数据是单外环。沿内部空洞切分，避免外环封住车道。
            y = polygon.interiors[0].centroid.y
            x0, y0, x1, y1 = polygon.bounds
            for half in [sh.box(x0-1, y0-1, x1+1, y), sh.box(x0-1, y, x1+1, y1+1)]:
                yield from parts(polygon.intersection(half))
        else:
            yield polygon
    elif hasattr(polygon, 'geoms'):
        for piece in polygon.geoms:
            yield from parts(piece)


def repaired_houses(polygon):
    for piece in parts(sh.set_precision(polygon.buffer(0), .01)):
        if piece.area >= 1:
            yield piece


def clear_houses(tiles, roads):
    index, half, level = roads
    houses = []
    records = []
    for tile in tiles.values():
        for row in tile['b']:
            polygon = Polygon(np.array(row[2:]).reshape(-1, 2))
            if polygon.is_valid and not polygon.is_empty:
                houses.append(polygon)
                records.append((tile, row))
                continue
            # 取整可能使内凹边反穿外墙，必须同时修正导出的轮廓和空间索引。
            for part in repaired_houses(polygon):
                outline = np.array(part.exterior.coords)[:-1].ravel().tolist()
                houses.append(part)
                records.append((tile, [*row[:2], *outline]))
        tile['b'] = []
    if not houses:
        return 0, 0, 0, None
    houses = np.array(houses)
    height = np.array([row[:2] for _, row in records])
    which, segments = index.query(houses, predicate='dwithin', distance=half.max()+.55)
    gap = sh.distance(houses[which], index.geometries[segments])
    base = height[which, 0]
    intersects = ((gap < half[segments]+.29) &
                  (level[segments] <= base+height[which, 1]+5.5) &
                  (level[segments]+5.5 > base))
    affected = {}
    for house, segment in zip(which[intersects], segments[intersects]):
        affected.setdefault(house, []).append(segment)
    kept = []
    removed = 0
    for i, (tile, row) in enumerate(records):
        if i not in affected:
            tile['b'].append(row)
            kept.append(houses[i])
            continue
        ids = affected[i]
        strips = sh.buffer(index.geometries[ids], half[ids]+.66, quad_segs=5)
        remainder = sh.difference(houses[i], sh.union_all(strips))
        n = len(kept)
        for part in parts(remainder):
            if part.area < 24 or part.area < part.length*.82:
                continue
            contour = part.simplify(.18, preserve_topology=True)
            points = np.round(np.array(contour.exterior.coords)[:-1], 2)
            result = Polygon(points)
            if result.is_empty or not result.is_valid:
                continue
            tile['b'].append([row[0], row[1], *points.ravel().tolist()])
            kept.append(result)
        if len(kept)==n:
            removed += 1
    return len(houses), len(affected), removed, sh.STRtree(kept) if kept else None


def keep_plants(plants, roads, houses):
    index, half, level = roads
    points = sh.points(plants[:, [0, 2]])
    selected = np.ones(len(points), dtype=bool)
    i, j = index.query(points, predicate='dwithin', distance=half.max()+2.1)
    gap = sh.distance(points[i], index.geometries[j])
    height = plants[i, 3]
    setback = np.clip(height*.21, .48, 2.05)
    hits = ((gap < half[j]+setback) & (plants[i, 1]+height > level[j]-.25) &
            (plants[i, 1] < level[j]+4.7))
    selected[i[hits]] = False
    if houses is not None:
        inside, _ = houses.query(points, predicate='dwithin', distance=1.05)
        selected[inside] = False
    return selected


def refine(file_name):
    data = orjson.loads(gzip.decompress(file_name.read_bytes()))
    tiles = data['tiles']
    roads = road_segments(data)
    if roads is None:
        return np.zeros(5, dtype=int)
    total, adjusted, removed, buildings = clear_houses(tiles, roads)
    plants, conflicts = 0, 0
    for tile in tiles.values():
        for key in ('t', 'grove', 'forest'):
            if not tile.get(key):
                continue
            if key=='t':
                source = np.array(tile['t'])
                stems = source
            elif key=='grove':
                source = np.array(tile['grove']).reshape(-1, 4)
                stems = source*.1
            else:
                asset = DEST/'woodland'/(tile['forest']+'.gz')
                source = np.frombuffer(gzip.decompress(asset.read_bytes()), '<u2').reshape(-1, 4)
                c = np.array(tile['c']).reshape(4, 2)
                xy = c[0]+source[:, :2]/65535 @ (c[1:3]-c[0])
                stems = np.column_stack([xy[:, 0], source[:, 2]*.1, xy[:, 1], (source[:, 3]>>2)*.01])
            mask = keep_plants(stems, roads, buildings)
            plants += len(mask)
            conflicts += int((~mask).sum())
            if mask.all():
                continue
            if key == 't':
                tile[key] = source[mask].tolist()
            elif key == 'grove':
                tile[key] = source[mask].ravel().tolist()
            else:
                updated = source[mask].tobytes()
                temp = asset.with_suffix('.next')
                temp.write_bytes(gzip.compress(updated, compresslevel=4, mtime=0))
                temp.replace(asset)
    temp = file_name.with_suffix('.next')
    temp.write_bytes(gzip.compress(orjson.dumps(data), compresslevel=6, mtime=0))
    temp.replace(file_name)
    return np.array([total, adjusted, removed, plants, conflicts], dtype=int)


if __name__ == '__main__':
    report = {}
    for directory in sys.argv[1:] or ('scenes', 'places'):
        metrics = {}
        for file_name in sorted((DEST/directory).glob('*.gz')):
            stats = refine(file_name)
            metrics[file_name.stem] = stats.tolist()
            if directory == 'scenes':
                print(file_name.stem, stats, flush=True)
        report[directory] = metrics
        print(directory, '楼体、修正、裁后过小、植物、清退', np.sum(list(metrics.values()), axis=0), flush=True)
    Path('street-clearance.json').write_text(json.dumps(report, ensure_ascii=False))
