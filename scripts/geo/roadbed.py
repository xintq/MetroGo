"""校正穿出路面的三角形，按路面和地表的真实交点计算最少下挖量。"""
import gzip
from pathlib import Path
import sys
import orjson
import numpy as np

from cover import local_uv, sample
from relief import DEST
from roads import tile_id, tile_keys
from tilelist import tracks, outdoor


def road_points(roads):
    collected = []
    for road in roads:
        pts = np.array(road['points']).reshape(-1, 5)[:, :3]/100
        axis = np.gradient(pts[:, [0, 2]], axis=0)
        axis /= np.maximum(.001, np.linalg.norm(axis, axis=1)[:, None])
        norm = np.zeros_like(pts)
        norm[:, 0] = -axis[:, 1]
        norm[:, 2] = axis[:, 0]
        lateral = np.linspace(-road['width']*.50, road['width']*.50, 7)
        strips = pts[:, None, :] + norm[:, None, :]*lateral[None, :, None]
        middle = (strips[:-1]+strips[1:])*.5
        collected.extend([strips.reshape(-1, 3), middle.reshape(-1, 3)])
    return np.vstack(collected)


def lower_ground(tile, probe):
    if not len(probe):
        return 0
    side = round(np.sqrt(len(tile['e'])))-1
    u, v = np.clip(local_uv(tile, probe[:, [0, 2]]), 0, .999999999)*side
    i, j = u.astype(int), v.astype(int)
    a, b = u-i, v-j
    k = (side+1)*j+i
    indices = np.column_stack([k, k+1, k+side+1, k+side+2])
    weights = np.column_stack([np.maximum(0, 1-a-b), np.minimum(a, 1-b),
                               np.minimum(b, 1-a), np.maximum(0, a+b-1)])
    levels = np.array(tile['e'])*.2
    gap = (levels[indices]*weights).sum(axis=1)-probe[:, 1]
    needed = gap > -.084
    if not np.any(needed):
        return 0
    w = weights[needed]
    shift = (gap[needed]+.162) / (w**2).sum(axis=1)
    amount = np.zeros_like(levels)
    # 按重心权重分摊，最陡的一侧也能露出沥青。
    np.maximum.at(amount, indices[needed], w*shift[:, None])
    tile['e'] = np.rint((levels-amount)*5).astype(int).tolist()
    return int(np.sum(needed))


def close_borders(tiles):
    for key, tile in tiles.items():
        x, y = map(int, key.split('-'))
        for dest, from_edge, to_edge in [
                (f'{x+1}-{y}', np.s_[:, -1], np.s_[:, 0]),
                (f'{x}-{y+1}', np.s_[-1, :], np.s_[0, :])]:
            if dest not in tiles:
                continue
            n = round(np.sqrt(len(tile['e'])))
            src = np.array(tile['e']).reshape(n, n)
            dst = np.array(tiles[dest]['e']).reshape(n, n)
            common = np.minimum(src[from_edge], dst[to_edge])
            src[from_edge] = dst[to_edge] = common
            tile['e'] = src.ravel().tolist()
            tiles[dest]['e'] = dst.ravel().tolist()


def fit(line):
    dest = DEST/'scenes'/(line+'.gz')
    data = orjson.loads(gzip.decompress(dest.read_bytes()))
    tiles = data['tiles']
    points = road_points(data['roads'])
    origin = np.array(tracks[line]['track'][0][1:])
    keys = tile_keys(points[:, [0, 2]], origin)
    order = np.argsort(keys)
    sorted_keys = keys[order]
    adjusted = 0
    for name, tile in tiles.items():
        key = tile_id(name)
        a, b = np.searchsorted(sorted_keys, [key, key+1])
        adjusted += lower_ground(tile, points[order[a:b]])
    close_borders(tiles)
    for tile in tiles.values():
        if tile['t']:
            stems = np.array(tile['t'], dtype=float)
            stems[:, 1] = sample(tile, stems[:, [0, 2]])
            tile['t'] = stems.round(2).tolist()
        if 'forest' in tile:
            data_file = DEST/'woodland'/(tile['forest']+'.gz')
            raw = gzip.decompress(data_file.read_bytes())
            plants = np.frombuffer(raw, '<u2').reshape(-1, 4).copy()
            coords = np.array(tile['c']).reshape(4, 2)
            loc = coords[0]+plants[:, :2]/65535@(coords[1:3]-coords[0])
            height = np.maximum(0, sample(tile, loc))
            plants[:, 2] = np.rint(height*10)
            updated = plants.tobytes()
            if raw != updated:
                data_file.write_bytes(gzip.compress(updated, compresslevel=4, mtime=0))
    temp = dest.with_suffix('.next')
    temp.write_bytes(gzip.compress(orjson.dumps(data), compresslevel=5, mtime=0))
    temp.replace(dest)
    print(line, '已校正', adjusted, '/', len(points), flush=True)


if __name__ == '__main__':
    for name in sys.argv[1:] or outdoor:
        fit(name)
