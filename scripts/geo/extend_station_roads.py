"""把站外路网边界上的道路沿 OSM 共享节点接到远景。只在独立输出目录写入派生文件。"""
from collections import defaultdict
import gzip
from pathlib import Path
import sys

import numpy as np
import orjson
from scipy.spatial import cKDTree

from cover import local_uv
from region_profile import TRAMS
from station_ways import RADIUS, extract, replace_roads

# 与鸟瞰图的远景淡出范围一致，离开站区已有的高程网格时不再生成路面。
OUTER = 900
EDGE = RADIUS - 7


def covered(tiles, points):
    inside = np.zeros(len(points), dtype=bool)
    for tile in tiles.values():
        u, v = local_uv(tile, points)
        inside |= (u >= 0) & (v >= 0) & (u <= 1) & (v <= 1)
    return inside


def append_links(tiles, rows):
    """以原有道路的边界节点为起点。机动车道与步道各自延伸，不修改站前路口。"""
    middle = (rows[:, :2] + rows[:, 2:4]) * .5
    usable = covered(tiles, middle) & covered(tiles, rows[:, :2]) & covered(tiles, rows[:, 2:4])
    candidates = rows[usable]
    points = set()
    original = set()
    for tile in tiles.values():
        for width, x, _, z, xx, _, zz, lanes in tile['r']:
            if max(x*x+z*z, xx*xx+zz*zz) < EDGE*EDGE:
                continue
            points.add((x, z, lanes == 0))
            points.add((xx, zz, lanes == 0))
            original.add((x, z, xx, zz, width, lanes))
    links = defaultdict(list)
    for i, record in enumerate(candidates.tolist()):
        if tuple(record) in original:
            continue
        x, z, xx, zz, _, lanes = record
        start = (x, z, lanes == 0)
        end = (xx, zz, lanes == 0)
        links[start].append((i, end))
        links[end].append((i, start))

    selected = set()
    pending = list(points)
    while pending:
        for i, other in links.pop(pending.pop(), ()):
            if i not in selected:
                selected.add(i)
                pending.append(other)
    if not selected:
        return 0
    pieces = {key: {'c': tile['c'], 'e': tile['e']} for key, tile in tiles.items()}
    replace_roads(pieces, candidates[sorted(selected)])
    for key, tile in tiles.items():
        tile['r'].extend(pieces[key]['r'])
    return len(selected)


def main(source, output):
    if output.resolve() == (source / 'places').resolve():
        raise ValueError('请使用独立输出目录')
    output.mkdir(parents=True, exist_ok=True)
    places = orjson.loads((source / 'places.json').read_bytes())['places']
    stations = [s for s in orjson.loads(Path('station-refs.json').read_bytes()) if s.get('center')]
    cache = Path('plaza-ways.npy')
    if not cache.exists():
        np.save(cache, extract(cKDTree(np.asarray([s['center'] for s in stations]))))
    roads = np.load(cache)
    index = cKDTree((roads[:, :2] + roads[:, 2:4]) * .5)
    total = updated = 0
    for station in stations:
        key = ('dltram-' + station['name']) if TRAMS else station['key']
        point = places[key]['point']
        name = f'{point}.gz'
        data = orjson.loads(gzip.decompress((source / 'places' / name).read_bytes()))
        center = np.asarray(station['center'])
        ids = sorted(index.query_ball_point(center, OUTER))
        rows = roads[ids].copy()
        rows[:, :4] = np.round((rows[:, :4]-np.tile(center, 2))*[1, -1, 1, -1], 2)
        midpoint = (rows[:, :2]+rows[:, 2:4])*.5
        count = append_links(data['tiles'], rows[(midpoint**2).sum(axis=1) > (RADIUS-.015)**2])
        if count:
            total += count
            updated += 1
            if station['name'] == '李子坝':
                print('李子坝补入', count, '段', flush=True)
            encoded = orjson.dumps(data)
            temp = output / (name + '.next')
            temp.write_bytes(gzip.compress(encoded, compresslevel=6, mtime=0))
            temp.replace(output / name)
    print('核查', len(stations), '处站区，延伸', updated, '处，新增', total, '段', flush=True)


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('需要已发布的 api 源目录和独立输出目录')
    main(Path(sys.argv[1]), Path(sys.argv[2]))
