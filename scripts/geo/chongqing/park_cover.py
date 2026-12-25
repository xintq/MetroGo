"""提取重庆 OSM 绿地、水域和需保持开敞的地块。离线运行，输出只供补植器使用。"""
import argparse
from collections import Counter
import gzip
from hashlib import sha256
from pathlib import Path

import numpy as np
import orjson
import osmium as osm
from pyproj import Transformer
import shapely as sh

DEFAULT_SOURCE = "https://download.geofabrik.de/asia/china/chongqing-latest.osm.pbf"

def category(tags):
    nature = tags.get('natural')
    land = tags.get('landuse')
    leisure = tags.get('leisure')
    if nature == 'water' or tags.get('waterway') in ('riverbank', 'dock'):
        return 'water'
    # 果园物流枢纽和鹿栖同在一块较大的建设用地内，其中已建成的道路仍有独立的路侧绿带。
    if land == 'construction':
        return 'development'
    if land in ('railway', 'quarry', 'landfill') or \
       tags.get('aeroway') in ('runway', 'taxiway', 'apron', 'helipad') or \
       tags.get('amenity') in ('parking', 'bus_station', 'fuel', 'marketplace') or \
       leisure in ('pitch', 'track', 'swimming_pool', 'stadium') or \
       tags.get('place') == 'square' or tags.get('man_made') == 'wastewater_plant':
        return 'paved'
    if land == 'forest' or nature == 'wood':
        return 'wood'
    if nature in ('scrub', 'shrubbery') or land == 'orchard':
        return 'scrub'
    if land in ('meadow', 'grass', 'village_green') or nature in ('heath', 'grassland'):
        return 'grass'
    if leisure in ('park', 'garden', 'nature_reserve', 'dog_park'):
        return 'park'
    return None


def polygons(shape):
    if shape.is_empty:
        return
    if shape.geom_type == 'Polygon':
        yield shape
    elif hasattr(shape, 'geoms'):
        for part in shape.geoms:
            yield from polygons(part)


def extract(pbf, source, output, source_url=DEFAULT_SOURCE):
    if output.exists():
        raise FileExistsError(output)
    stations = orjson.loads((source/'station-refs.json').read_bytes())
    tracks = orjson.loads((source/'tracks.json').read_bytes())
    origins = {k: v['start'] for k, v in tracks.items()}
    stops = {record['name']: record['center'] for record in stations}
    assert len(stops) == len(stations)
    forward = Transformer.from_crs(4326, 32648, always_xy=True).transform
    geometry = osm.geom.WKBFactory()
    # 保留距线路或站区约一公里的轮廓。按格网裁开大河与山林，降低点在多边形内判断开销。
    centers = np.vstack([np.asarray(row['track'])[::16, 1:] for row in tracks.values()] + [np.array(list(stops.values()))])
    scale = 256
    cells = set()
    for x, y in np.unique(np.floor(centers/scale).astype(int), axis=0):
        for i in range(-4, 5):
            for j in range(-4, 5):
                cells.add((int(x+i), int(y+j)))
    keys = sorted(cells)
    x, y = np.array(keys).T*scale
    boxes = sh.box(x, y, x+scale, y+scale)
    grid = sh.STRtree(boxes)
    counts = Counter()
    output_cells = {}
    trees = []
    features = []
    inputs = osm.FileProcessor(str(pbf)).with_locations().with_areas()
    for feature in inputs:
        tags = feature.tags
        if feature.is_node() and tags.get('natural') == 'tree' and feature.location.valid():
            u, v = forward(feature.location.lon, feature.location.lat)
            if (int(u//scale), int(v//scale)) in cells:
                trees.append([round(u, 1), round(v, 1)])
            continue
        if not feature.is_area():
            continue
        kind = category(tags)
        if not kind:
            continue
        try:
            polygon = sh.from_wkb(geometry.create_multipolygon(feature))
        except RuntimeError:
            continue
        a, b, c, d = polygon.bounds
        if a > 107.12 or c < 105.83 or b > 30.15 or d < 29.07:
            continue
        shape = sh.transform(polygon, forward, interleaved=False)
        if not shape.is_valid:
            shape = sh.make_valid(shape)
        shape = shape.simplify(.49, preserve_topology=True)
        matches = grid.query(shape, predicate='intersects')
        if not len(matches):
            continue
        counts[kind] += 1
        label = tags.get('name')
        if label and kind in ('park', 'wood'):
            features.append([kind, label])
        for number, fragment in zip(matches, sh.intersection(shape, boxes[matches])):
            for patch in polygons(fragment):
                if patch.area < 1:
                    continue
                rings = []
                base = np.array(keys[number])*scale
                for ring in [patch.exterior, *patch.interiors]:
                    xy = np.rint((sh.get_coordinates(ring)[:-1]-base)*10).astype(int)
                    rings.append(xy.ravel().tolist())
                bucket = '%s-%s' % keys[number]
                output_cells.setdefault(bucket, []).append([kind, rings])
    record = {'source': source_url,
              'license': '© OpenStreetMap contributors, ODbL 1.0',
              'sha256': sha256(pbf.read_bytes()).hexdigest(), 'counts': dict(counts),
              'lineOrigins': origins, 'stopOrigins': stops, 'scale': scale, 'cells': output_cells, 'trees': trees}
    output.write_bytes(gzip.compress(orjson.dumps(record), compresslevel=8, mtime=0))
    print('地块', dict(counts), '网格', len(output_cells), '独立树木', len(trees))
    print('相关绿地', [label for _, label in features if any(k in label for k in ('李子坝', '佛图关', '鹅岭', '园博', '牛角沱'))])
    print('文件字节', output.stat().st_size)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('pbf', type=Path)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--source-url', default=DEFAULT_SOURCE, help='本次下载的重庆 PBF 原始地址')
    args = parser.parse_args()
    extract(args.pbf, args.source, args.output, args.source_url)
