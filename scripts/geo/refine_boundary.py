"""按每一栋建筑外环、道路有效宽度和封口补齐离线场景的外侧高程。"""
import gzip
from pathlib import Path
import numpy as np
import orjson
from relief import DEST
from extend_terrain import extend
from tilelist import half, merc, size, tracks


def boundary(doc, origin, station):
    step = size * (2 if station else 1)
    wanted = set()

    def include(xz, margin):
        x, y = merc(origin[0]+xz[:, 0], origin[1]-xz[:, 1])
        for sx in (-1, 1):
            for sy in (-1, 1):
                keys = ((x+half+sx*margin)/step).astype(int)*65536 + ((half-y+sy*margin)/step).astype(int)
                for key in np.unique(keys):
                    wanted.add(('14-' if station else '')+str(key//65536)+'-'+str(key%65536))

    outlines = [house[2:] for tile in doc['tiles'].values() for house in tile['b']]
    if outlines:
        include(np.concatenate(outlines).reshape(-1, 2), .35)
    if doc.get('roads'):
        points = [np.array(way['points']).reshape(-1, 5)[:, [0, 2]]*.01 for way in doc['roads']]
        # 米制路肩转 Web Mercator 距离，含折线的斜接外扩量。
        margins = [np.full(len(row), way['width']*1.35+1.) for row, way in zip(points, doc['roads'])]
        include(np.vstack(points), np.concatenate(margins))
    return sorted(wanted.difference(doc['tiles']))


stations = orjson.loads(Path('station-refs.json').read_bytes())
extensions = {}
for directory in ('places', 'scenes'):
    for file_name in sorted((DEST/directory).glob('*.gz')):
        code = file_name.stem
        origin = stations[int(code)]['center'] if code.isdigit() else tracks[code]['track'][0][1:]
        data = orjson.loads(gzip.decompress(file_name.read_bytes()))
        keys = boundary(data, origin, code.isdigit())
        if keys:
            extensions[code] = keys
            extend(code, keys, stations)
Path('boundary.json').write_bytes(orjson.dumps(extensions))
