"""保留 OSM 路口的共享节点，按站区重新裁切车道、辅路及步行通道。"""
from region_profile import EPSG, PROVINCES
import gzip
from pathlib import Path
import re
import sys

import numpy as np
import orjson
import osmium as osm
from pyproj import Transformer
from scipy.spatial import cKDTree

from cover import local_uv
from relief import DEST
from station_ground import ground

# 道宽为米。没有车道标签时使用此级别的道路宽度估计。
WIDTH = {'primary': 13.4, 'secondary': 10.1, 'trunk': 13.9, 'tertiary': 7.4,
         'residential': 5.85, 'motorway': 14.8, 'service': 3.9, 'unclassified': 5.4,
         'living_street': 4.35, 'road': 5.4, 'busway': 6.9, 'pedestrian': 3.25,
         'footway': 1.91, 'cycleway': 2.4, 'path': 1.62}
MAIN = ('motorway', 'trunk', 'primary', 'secondary', 'tertiary')
for name in MAIN:
    WIDTH[name+'_link'] = 5.4
WALK = ('pedestrian', 'footway', 'path', 'cycleway')
TO_METERS = Transformer.from_crs(4326, EPSG, always_xy=True).transform
RADIUS = 547


def road_layout(tags):
    kind = tags['highway']
    width = WIDTH[kind]
    if kind in WALK:
        return width, 0
    one = tags.get('oneway') in ('yes', '1', 'true', '-1') or tags.get('junction') == 'roundabout'
    lanes = re.match(r'\d+', tags.get('lanes', ''))
    if lanes:
        count = min(8, max(1, int(lanes.group())))
        width = count*(3.52 if kind == 'motorway' else 3.16)+.56
    else:
        if one and kind in MAIN:
            width = max(4.05, width*.6)
        count = 1 if width < 5.55 else (2 if width < 10.5 else 4)
    if kind == 'service' and tags.get('service') in ('driveway', 'parking_aisle'):
        width, count = 3.55, 1
    return round(width, 2), count if one else -count


def extract(stations):
    groups = []
    for region in PROVINCES:
        file_name = region+'.osm.pbf'
        processor = osm.FileProcessor(file_name).with_locations()
        records = []
        for obj in processor.with_filter(osm.filter.KeyFilter('highway')):
            if not obj.is_way() or obj.tags.get('highway') not in WIDTH or len(obj.nodes)<2:
                continue
            tags = obj.tags
            if (tags.get('tunnel') not in (None, 'no') or tags.get('indoor') == 'yes' or
                    tags.get('area') == 'yes' or tags.get('location') == 'underground'):
                continue
            pairs = [(node.lon, node.lat) for node in obj.nodes if node.location.valid()]
            if len(pairs) < 2:
                continue
            if tags.get('oneway') == '-1':
                pairs.reverse()
            width, lanes = road_layout(tags)
            records.append((pairs, width, lanes))
        coordinates = np.vstack([np.asarray(row[0]) for row in records])
        xy = np.column_stack(TO_METERS(*coordinates.T))
        near = stations.query(xy, distance_upper_bound=RADIUS+610)[0]
        offset = 0
        for coords, width, lanes in records:
            count = len(coords)
            if np.min(near[offset:offset+count]) < RADIUS+610:
                points = xy[offset:offset+count]
                lengths = np.linalg.norm(np.diff(points, axis=0), axis=1)
                # 拆分长线段时保留两端 OSM 原始路口，避免采样后支路末端接不上主路。
                parts = np.ceil(lengths/13).astype(int)
                active = (lengths>.15) & (np.minimum(near[offset:offset+count-1], near[offset+1:offset+count])<RADIUS+610)
                if np.any(active):
                    groups.append(np.column_stack([points[:-1][active], points[1:][active],
                                  np.full(active.sum(), width), np.full(active.sum(), lanes), parts[active]]))
            offset += count
        print(region, '已读道路', len(records), flush=True)
    records = np.vstack(groups)
    count = records[:, 6].astype(int)
    idx = np.repeat(np.arange(len(count)), count)
    step = (records[idx, 2:4]-records[idx, :2])/count[idx, None]
    order = np.arange(len(idx))-np.repeat(np.cumsum(count)-count, count)
    start = records[idx, :2]+order[:, None]*step
    return np.column_stack((start, start+step, records[idx, 4:6]))


def replace_roads(tiles, local):
    start, end = local[:, :2], local[:, 2:4]
    xy = (start+end)*.5
    remain = np.ones(len(start), dtype=bool)
    low = ground(tiles, start)+.39
    high = ground(tiles, end)+.39
    rows = np.column_stack([local[:, 4], start[:, 0], low, start[:, 1], end[:, 0], high, end[:, 1], local[:, 5]])
    for tile in tiles.values():
        u, v = local_uv(tile, xy)
        mask = remain & (u>=0) & (v>=0) & (u<=1) & (v<=1)
        tile['r'] = rows[mask].round(2).tolist()
        remain[mask] = False
    if np.any(remain):
        raise ValueError(f'道路越界，共有 {np.sum(remain)} 段')


def main():
    stops = [s for s in orjson.loads(Path('station-refs.json').read_bytes()) if s.get('center')]
    source = Path('plaza-ways.npy')
    if not source.exists() or '--refresh' in sys.argv:
        lines = extract(cKDTree(np.asarray([s['center'] for s in stops])))
        np.save(source, lines)
    else:
        lines = np.load(source)
    index = cKDTree((lines[:, 0:2]+lines[:, 2:4])*.5)
    total = 0
    for station in stops:
        file_name = DEST/'places'/(str(station['index'])+'.gz')
        info = orjson.loads(gzip.decompress(file_name.read_bytes()))
        center = np.array(station['center'])
        ids = sorted(index.query_ball_point(center, RADIUS))
        selected = lines[ids].copy()
        if not len(selected):
            raise ValueError(station['key']+' 缺少路网数据')
        selected[:, :4] = np.round((selected[:, :4]-np.tile(center, 2))*[1,-1,1,-1], 2)
        total += len(selected)
        replace_roads(info['tiles'], selected)
        temp = file_name.with_suffix('.next')
        temp.write_bytes(gzip.compress(orjson.dumps(info), compresslevel=6, mtime=0))
        temp.replace(file_name)
    print('已更新', len(stops), '处站外道路，共', total, '段')


if __name__ == '__main__':
    main()
