"""把建筑外环、道路弧形封口和路肩超出的相邻地块补齐。只运行在地表烘焙的工作副本上。"""
from pathlib import Path
import gzip

import numpy as np
import orjson
from scipy.ndimage import gaussian_filter

from relief import DEST, MERC_LL, heights
from station_ground import station_grid
from tilelist import half, size, tracks, utm


def edges(key, n):
    col, row = map(int, key.split('-')[-2:])
    for i in range(n+1):
        for x, y in ((0, i), (n, i), (i, 0), (i, n)):
            yield (col*n+x, row*n+y), y*(n+1)+x


def extend(dataset, keys, refs):
    station = dataset.isdigit()
    origin = np.array(refs[int(dataset)]['center'] if station else tracks[dataset]['track'][0][1:])
    dest = DEST / ('places' if station else 'scenes') / (dataset+'.gz')
    doc = orjson.loads(gzip.decompress(dest.read_bytes()))
    tiles = doc['tiles']
    n = round(np.sqrt(len(next(iter(tiles.values()))['e'])))-1
    step = size * (2 if station else 1)
    shared = {}
    for key, tile in tiles.items():
        for position, i in edges(key, n):
            shared[position] = tile['e'][i]
    count = 0
    for key in keys:
        if key in tiles:
            continue
        tx, ty = map(int, key.split('-')[-2:])
        west, north = tx*step-half, half-ty*step
        coords = [utm(west+step*x, north-step*y) for y in range(2) for x in range(2)]
        local = ((np.asarray(coords)-origin)*[1, -1]).round(1 if station else 2)
        if station:
            samples = station_grid(key).copy()
        else:
            samples_1d = np.arange(-8, n+9)/n
            x, y = np.meshgrid(west+samples_1d*step, north-samples_1d*step)
            lon, lat = MERC_LL(x.ravel(), y.ravel())
            raw = heights(lon, lat).reshape(x.shape)
            smoothed = gaussian_filter(raw, n/92)[8:-8, 8:-8]
            samples = np.rint(smoothed*5).astype(int).ravel().tolist()
        # 已有路床优先。按全局采样编号拼接，位于四个地块交界的顶点也只有一个高程。
        for position, i in edges(key, n):
            samples[i] = shared.setdefault(position, samples[i])
        tiles[key] = dict(c=local.ravel().tolist(), e=samples, b=[], r=[], t=[])
        count += 1
    if count:
        temp = dest.with_suffix('.next')
        temp.write_bytes(gzip.compress(orjson.dumps(doc), compresslevel=5, mtime=0))
        temp.replace(dest)
    print(dataset, '补齐外缘', count, '块', flush=True)


if __name__ == '__main__':
    stations = orjson.loads(Path('station-refs.json').read_bytes())
    extension = orjson.loads(Path(__file__).with_name('outer-tiles.json').read_bytes())
    for name, additions in extension.items():
        extend(name, additions, stations)
