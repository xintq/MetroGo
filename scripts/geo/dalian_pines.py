"""按大连 12 号线的线路特征配置近轨松林。地类来自 WorldCover，树种比例和树高为模拟值。"""
import argparse
import gzip
from pathlib import Path

import numpy as np
import orjson
from scipy.spatial import cKDTree
import shapely as sh
from shapely.geometry import Polygon

from clear_streets import road_segments
from cover import classes, local_uv, sample
from relief import DEST
from tilelist import network, tracks

ID = 'dl12'
scene_file = DEST/'scenes'/(ID+'.gz')
line = orjson.loads((DEST/'tracks.json').read_bytes())[ID]
centerline = np.vstack(([0, 0], np.cumsum(np.array(line['d']).reshape(-1, 2), axis=0)))*.01
chain = np.linspace(0, line['at'][-1], len(centerline))
bounds = np.array(line['sections'])
outside = bounds[np.searchsorted(bounds[:, 0], chain, side='right')-1, 1] != 0
axis = cKDTree(centerline)
normal = np.gradient(centerline, axis=0)[:, [1, 0]]*[-1, 1]
normal /= np.maximum(.001, np.linalg.norm(normal, axis=1)[:, None])


def woodland(tile):
    if not tile.get('forest'):
        return np.empty((0, 4), dtype='<u2')
    name = DEST/'woodland'/(tile['forest']+'.gz')
    return np.frombuffer(gzip.decompress(name.read_bytes()), '<u2').reshape(-1, 4).copy()


def locations(tile, rows):
    c = np.array(tile['c']).reshape(4, 2)
    return c[0]+rows[:, :2]/65535 @ (c[1:3]-c[0])


def random_field(xy, salt):
    a, b = np.rint(xy.T*100).astype(np.int64)
    num = (a*73856093 ^ b*19349663 ^ salt) & 0xffffffff
    num = (((num >> 16) ^ num)*0x45d9f3b) & 0xffffffff
    num = (((num >> 16) ^ num)*0x45d9f3b) & 0xffffffff
    return ((num >> 16) ^ num)/2**32


def species(xy, roadside=False):
    """相邻山坡有连片松林，林缘和低地保留阔叶树。固定种子避免重建时树种漂移。"""
    dist = axis.query(xy)[0]
    x, z = xy.T
    patch = .52*np.sin(x*.023+z*.007)+.31*np.cos(z*.036-x*.014)+.17*np.sin(z*.004+x*.006)
    core = np.clip((420-dist)/240, 0, 1)
    chance = np.clip(.746+.129*core+patch*.112-(.058 if roadside else 0), .61, .956)
    dice = random_field(xy, 1212306)
    return np.where(dice < chance, 0, np.where(dice > .966, 1, 2))


def add_verges(tiles, roads):
    """仅在林地、灌丛和紧邻树林的草地上补小片松树，不改变田地、水体和住宅分布。"""
    previous = []
    houses = []
    for tile in tiles.values():
        rows = woodland(tile)
        previous.append(locations(tile, rows[(rows[:, 3]&3) != 3]))
        if tile['t']:
            previous.append(np.array(tile['t'])[:, [0, 2]])
        houses.extend(Polygon(np.array(row[2:]).reshape(-1, 2)) for row in tile['b'])
    roots = cKDTree(np.vstack(previous))
    buildings = sh.STRtree(houses)
    lanes, half, _ = roads
    rng = np.random.default_rng(202612)
    # 有间隙的植物群落，两侧独立撒点。靠近车站的几排按站房净空退让。
    choice = np.repeat(np.flatnonzero(outside), 4)
    side = rng.choice([-1, 1], size=len(choice))
    radius = rng.uniform(19.2, 94.5, len(choice))
    xy = centerline[choice]+normal[choice]*(side*radius)[:, None]+rng.uniform(-1.6, 1.6, (len(choice), 2))
    clearance, nearest = axis.query(xy)
    far_from_station = cKDTree(np.asarray(line['at'])[:, None]).query(chain[nearest, None])[0] > 115
    clean = (clearance>18.6) & (far_from_station | (clearance>34)) & outside[nearest]
    xy = xy[clean]
    nearest = nearest[clean]
    origin = np.array(tracks[ID]['track'][0][1:])
    tag = classes(xy[:, 0], xy[:, 1], origin)
    gap = roots.query(xy)[0]
    fringe = (tag == 30) & (gap<47)
    candidates = ((tag == 10) | (tag == 20) | fringe) & (gap>5.95)
    points = sh.points(xy)
    index, _ = buildings.query(points, predicate='dwithin', distance=6.1)
    candidates[index] = False
    i, j = lanes.query(points, predicate='dwithin', distance=half.max()+5.18)
    road_gap = sh.distance(points[i], lanes.geometries[j])
    candidates[i[road_gap<half[j]+5.18]] = False
    xy = xy[candidates]
    if not len(xy):
        return 0
    pairs = cKDTree(xy).query_pairs(5.85, output_type='ndarray')
    mask = np.ones(len(xy), bool)
    mask[pairs[:, 1]] = False
    xy = xy[mask]
    count = 0
    for tile in tiles.values():
        c = np.array(tile['c']).reshape(4, 2)
        uv = np.linalg.inv((c[1:3]-c[0]).T) @ (xy-c[0]).T
        local = np.all((uv>.0003) & (uv<.9997), axis=0)
        if not local.any():
            continue
        coords = np.rint(uv[:, local].T*65535).astype('<u2')
        aligned = locations(tile, coords)
        genuine = local_uv(tile, aligned)
        elevation = sample(tile, aligned)
        inside = np.all((genuine>0) & (genuine<1), axis=0) & (elevation>1.)
        if not inside.any():
            continue
        # 矮至中等树高作为林缘。位置固定并在下一步统一分配针叶、阔叶及高度。
        new = np.column_stack([aligned[inside, 0], elevation[inside], aligned[inside, 1],
                               6.1+3.45*random_field(aligned[inside], 1277)])
        tile['t'].extend(new.round(2).tolist())
        count += len(new)
    return count


def adjust(scene):
    tiles = scene['tiles']
    if not scene.get('pineBelt'):
        count = add_verges(tiles, road_segments(scene))
        scene['pineBelt'] = True
        print('沿线新增林缘乔木', count)
    for tile in tiles.values():
        if tile['t']:
            local = np.array([s[:4] for s in tile['t']])
            kinds = species(local[:, [0, 2]], roadside=True)
            tile['t'] = [row+[int(kind)] for row, kind in zip(local.tolist(), kinds)]
        rows = woodland(tile)
        if not len(rows):
            continue
        selection = np.flatnonzero((rows[:, 3]&3) != 3)
        xy = locations(tile, rows[selection])
        kinds = species(xy)
        x, z = xy.T
        grove = np.sin(x*.014+z*.031)*np.cos(z*.023-x*.009)
        height = np.where(kinds == 0, 8.6+1.15*grove, np.where(kinds == 1, 9.8, 6.95))
        height += 5.37*random_field(xy, 27670)
        rows[selection, 3] = np.rint(height*100).astype('<u2')*4+kinds
        dest = DEST/'woodland'/(tile['forest']+'.gz')
        blob = gzip.compress(rows.tobytes(), compresslevel=5, mtime=0)
        tmp = dest.with_suffix('.next')
        tmp.write_bytes(blob)
        tmp.replace(dest)
    tmp = scene_file.with_suffix('.next')
    tmp.write_bytes(gzip.compress(orjson.dumps(scene), compresslevel=6, mtime=0))
    tmp.replace(scene_file)


def report(scene):
    by_area = []
    for tile in scene['tiles'].values():
        rows = woodland(tile)
        trees = rows[(rows[:, 3]&3) != 3]
        by_area.append(np.column_stack([locations(tile, trees), trees[:, 3]&3]))
        if tile['t']:
            other = np.array(tile['t'])
            by_area.append(other[:, [0, 2, 4]] if other.shape[1]>4 else
                           np.column_stack([other[:, [0, 2]], np.full(len(other), 4)]))
    trees = np.vstack(by_area)
    dist, nearest = axis.query(trees[:, :2])
    right = np.sum((trees[:, :2]-centerline[nearest])*normal[nearest], axis=1)>0
    location = chain[nearest]
    pine = trees[:, 2]==0
    stations = network[ID]['stations']

    def stats(within):
        total = int(within.sum())
        count = int((pine & within).sum())
        return {'trees': total, 'pines': count, 'percent': round(100*count/max(1, total), 2)}

    results = []
    for i, (start, end) in enumerate(zip(line['at'], line['at'][1:])):
        span = {'from': stations[i]['name'], 'to': stations[i+1]['name']}
        for side, name in [(False, 'left'), (True, 'right')]:
            section = (right==side) & (location>=start) & (location<end) & outside[nearest]
            span[name] = {str(r): stats(section & (dist<r)) for r in (55, 170, 415, 1115)}
        print(span['from'], span['to'], '55 米以内松树比例',
              span['left']['55']['percent'], span['right']['55']['percent'])
        results.append(span)
    return {'line': ID, 'summary': stats(np.ones(len(trees), bool)), 'sections': results}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='仅更新大连 12 号线的树种与林带')
    parser.add_argument('--report', type=Path)
    args = parser.parse_args()
    data = orjson.loads(gzip.decompress(scene_file.read_bytes()))
    if args.apply:
        adjust(data)
    outcome = report(data)
    print(outcome['summary'])
    if args.report:
        args.report.write_bytes(orjson.dumps(outcome, option=orjson.OPT_INDENT_2)+b'\n')
