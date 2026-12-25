"""生成与 12 级高程块精确配准的 WorldCover 地类权重，游戏仅载入附近的块。"""
import gzip
from pathlib import Path
import numpy as np
from scipy.ndimage import gaussian_filter

from relief import DEST, TILE_SIDE, MERC_LL
from tilelist import half
from cover import sample_lonlat

# 一个 12 级墨卡托块，在当地纬度跨度约 7.5 千米。
# 每个网格约 10 米，保留与 WorldCover 相当的细节。
GRID = 768


def run():
    target = DEST / 'cover'
    target.mkdir(exist_ok=True)
    total = 0
    cells = 0
    keys = {tuple(map(int, item.stem.split('-'))) for item in (DEST / 'elevation').glob('*.gz')}
    for item in (DEST.parent / 'world/places').glob('14-*.jpg'):
        _, x, y = map(int, item.stem.split('-'))
        keys.add((x//4, y//4))
    # 分区构建时影像保存在成品目录，直接按站区、场景索引补齐所有边缘地块。
    import orjson
    for folder, factor in [('places',4), ('scenes',8)]:
        for record in (DEST/folder).glob('*.gz'):
            scene = orjson.loads(gzip.decompress(record.read_bytes()))
            for code in scene['tiles']:
                x, y = map(int, code.split('-')[-2:])
                keys.add((x//factor, y//factor))
    for ix, iy in sorted(keys):
        dest = target / f'{ix}-{iy}.gz'
        if dest.exists():
            total += dest.stat().st_size
            continue
        uv = (np.arange(GRID) + .5) / GRID
        # 避免创建巨型投影数组。墨卡托纵横坐标分离，纹理第 0 行对应北侧。
        lon, lat = MERC_LL((ix+uv)*TILE_SIDE-half, half-(iy+uv)*TILE_SIDE)
        classes = sample_lonlat(*np.meshgrid(lon, lat))
        trees = np.where(classes == 10, 255., np.where(classes == 20, 107., 0.))
        green = np.where(np.isin(classes, [10, 20, 30, 90, 95]), 255.,
                         np.where(classes == 40, 112., 0.))
        data = np.stack([gaussian_filter(trees, .72), gaussian_filter(green, .8)], axis=-1)
        out = np.rint(data).astype('u1')
        compressed = gzip.compress(out.tobytes(), compresslevel=5, mtime=0)
        dest.write_bytes(compressed)
        total += len(compressed)
        cells += int(np.sum(classes == 10))
    print('地表数据', len(list(target.glob("*.gz"))), '块', total, '字节，森林样本', cells)


if __name__ == '__main__':
    run()
