"""核对原始两股道交点是否共用节点。只有投影到该交点上的同号节点才记作相接。"""
from argparse import ArgumentParser
import gzip
from pathlib import Path

import numpy as np
import orjson
import osmium as osm
from pyproj import Transformer
from shapely import LineString, Point

from bridge_directions import PAIRS
from bridge_inventory import read


def nodes(province, source, contacts, catalog):
    rows = [(key, direction, i, hit) for key in PAIRS[province]
            for direction, hits in enumerate(contacts[key]) for i, hit in enumerate(hits)
            if hit['tags'].get('railway')]
    required = {hit[k] for *_, hit in rows for k in ('way', 'rail')}
    package = source / (province+'.osm.pbf')
    stream = osm.FileProcessor(str(package), osm.osm.WAY)
    refs = {way.id: {node.ref for node in way.nodes}
            for way in stream.with_filter(osm.filter.IdFilter(list(required)))}
    assert set(refs) == required
    in_common = [refs[hit['way']] & refs[hit['rail']] for *_, hit in rows]
    wanted = set.union(*in_common)
    stream = osm.FileProcessor(str(package), osm.osm.NODE)
    transform = Transformer.from_crs(4326, 32648 if province == 'chongqing' else 32651, always_xy=True)
    coord = {node.id: Point(*transform.transform(node.lon, node.lat))
             for node in stream.with_filter(osm.filter.IdFilter(list(wanted)))}
    assert set(coord) == wanted
    axes = {}
    for key in PAIRS[province]:
        survey = np.asarray(catalog[key]['track'])
        meters = np.r_[0, np.cumsum(np.linalg.norm(np.diff(survey[:, 1:], axis=0), axis=1))]
        axes[key] = (survey[:, 0], meters, LineString(survey[:, 1:]))
    result = []
    for (key, direction, i, hit), shared in zip(rows, in_common):
        scale, meters, line = axes[key]
        for node in sorted(shared):
            s = np.interp(line.project(coord[node]), meters, scale)
            if hit['start'] - .06 <= s <= hit['end'] + .06:
                result.append([key, direction, i, hit['way'], hit['rail'], node, round(float(s), 2)])
                break
    print(province, '铁路接触', len(rows), '共用节点', len(result), flush=True)
    return result


if __name__ == '__main__':
    parser = ArgumentParser()
    for arg in ('source', 'archive', 'output'):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    inventory = Path(__file__).with_name('direction-crossings.json.gz')
    contacts = orjson.loads(gzip.decompress(inventory.read_bytes()))
    catalog = {}
    for folder in (args.archive, args.archive/'dalian', args.archive/'cqdata'):
        catalog.update(read(folder/'tracks.json'))
    records = [row for province in PAIRS for row in nodes(province, args.source, contacts, catalog)]
    with args.output.open('xb') as stream:
        stream.write(gzip.compress(orjson.dumps(records), compresslevel=9, mtime=0))
