"""离线确定近轨立体松树的索引，保留原始树高、树种、车流和地形。"""
import argparse
import gzip
from pathlib import Path

import numpy as np
import orjson

from dalian_pines import scene_file, woodland, locations, axis, outside, random_field


def mask(coords):
    distance, nearest = axis.query(coords)
    selection = random_field(coords, 348103)
    chance = np.interp(distance, [0,20,50,78,115], [.46,.73,.60,.36,.15])
    return (distance<115) & outside[nearest] & (selection<chance)


def bake(target):
    doc = orjson.loads(gzip.decompress(scene_file.read_bytes()))
    forest, border, total = 0, 0, []
    for tile in doc['tiles'].values():
        indices = {}
        if tile['t']:
            trees = np.array(tile['t'])
            choose = (trees[:,4]==0) & (trees[:,3]>3.35) & mask(trees[:,[0,2]])
            if choose.any():
                indices['street'] = np.flatnonzero(choose).tolist()
                border += int(choose.sum())
                total.append(trees[choose][:,[0,2]])
        rows=woodland(tile)
        if len(rows):
            roots=locations(tile,rows)
            choose=((rows[:,3]&3)==0) & mask(roots)
            if choose.any():
                indices['forest']=np.flatnonzero(choose).tolist()
                forest+=int(choose.sum())
                total.append(roots[choose])
        if indices:
            tile['pineDetails']=indices
        else:
            tile.pop('pineDetails',None)
    output=target.with_suffix('.next')
    output.write_bytes(gzip.compress(orjson.dumps(doc),compresslevel=6,mtime=0))
    output.replace(target)
    xy=np.vstack(total)
    print('路旁和林缘',border,'林地',forest,'共',len(xy),'株三维松树')
    print('离最近地面轨迹米数',np.percentile(axis.query(xy)[0],[0,20,50,90,100]).round(2))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    bake(parser.parse_args().output)
