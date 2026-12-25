"""按全局瓦片坐标重建鸟瞰图。地形滤波需读取相邻数据，车站边界两侧共用同一行高度。"""
import gzip
from functools import lru_cache

import numpy as np
import orjson
from scipy.ndimage import gaussian_filter, percentile_filter

from cover import local_uv, sample
from relief import DEST, MERC_LL, heights
from tilelist import half, size

GRID = 64
PAD = 8


@lru_cache(maxsize=256)
def station_grid(key):
    zoom, x, y = map(int, key.split('-'))
    if zoom != 14:
        raise ValueError(f'不支持的站区图层 {key}')
    step = np.arange(-PAD, GRID+1+PAD)/GRID
    east, north = np.meshgrid((x+step)*size*2-half, half-(y+step)*size*2)
    lon, lat = MERC_LL(east.ravel(), north.ravel())
    ground = heights(lon, lat).reshape(east.shape)
    smooth = gaussian_filter(percentile_filter(ground, 23, size=5), 1.25)
    return np.rint(smooth[PAD:-PAD, PAD:-PAD]*5).astype(int).ravel().tolist()


def ground(tiles, coords):
    elevation = np.full(len(coords), np.nan)
    for tile in tiles.values():
        u, v = local_uv(tile, coords)
        inside = (u >= -1e-8) & (v >= -1e-8) & (u <= 1+1e-8) & (v <= 1+1e-8)
        if np.any(inside):
            elevation[inside] = sample(tile, coords[inside])
    if not np.all(np.isfinite(elevation)):
        raise ValueError(f'站区地面缺失 {coords[np.isnan(elevation)][:3]}')
    return elevation.round(2)


def rebuild(data):
    tiles = data['tiles']
    for key, tile in tiles.items():
        tile['e'] = station_grid(key)
    data['elevation'] = float(ground(tiles, np.zeros((1, 2)))[0])
    if data['exits']:
        xy = np.array([[x, z] for _, x, _, z in data['exits']])
        for exit_item, y in zip(data['exits'], ground(tiles, xy)):
            exit_item[2] = float(y)
    for tile in tiles.values():
        if tile['r']:
            streets = np.array(tile['r'], dtype=float)
            for x, y, z in [(1, 2, 3), (4, 5, 6)]:
                streets[:, y] = ground(tiles, streets[:, [x, z]])+.39
            tile['r'] = streets.round(2).tolist()
        if tile['t']:
            stems = np.array(tile['t'], dtype=float)
            stems[:, 1] = ground(tiles, stems[:, [0, 2]])
            tile['t'] = stems.tolist()
        if tile.get('grove'):
            plants = np.array(tile['grove']).reshape(-1, 4)
            plants[:, 1] = np.rint(ground(tiles, plants[:, [0, 2]]*.1)*10)
            tile['grove'] = plants.ravel().tolist()
        if tile['b']:
            centers = np.array([np.array(house[2:]).reshape(-1, 2).mean(axis=0) for house in tile['b']])
            for house, base in zip(tile['b'], ground(tiles, centers)):
                house[0] = float(base)
    return data


if __name__ == '__main__':
    files = sorted((DEST/'places').glob('*.gz'))
    for i, file_name in enumerate(files):
        original = orjson.loads(gzip.decompress(file_name.read_bytes()))
        try:
            result = rebuild(original)
        except ValueError as problem:
            raise ValueError(f'{file_name.stem} 号站区 {problem}') from problem
        temp = file_name.with_suffix('.next')
        temp.write_bytes(gzip.compress(orjson.dumps(result), compresslevel=6, mtime=0))
        temp.replace(file_name)
        if (i+1) % 70 == 0:
            print('已更新站外高程', i+1, '/', len(files), flush=True)
