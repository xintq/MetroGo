"""直接对两幅原始轨道求交，复查单向绕行及分线区间。仅在求交后换算游戏里程。"""
from argparse import ArgumentParser
import gzip
from pathlib import Path

import numpy as np
import orjson
import shapely
from pyproj import Transformer
from shapely import LineString, STRtree

from bridge_crossings import map_objects, AREAS, FIELDS
from bridge_directions import read_rails, PAIRS
from bridge_inventory import read, elevated_hint


def collect(province, source, catalog):
    pairs = PAIRS[province]
    package = source / (province + '.osm.pbf')
    tracks, routes = read_rails(package, pairs)
    if 'dl201' in pairs:
        routes[pairs['dl201'][1]].add(1206241363)
    transform = Transformer.from_crs(4326,32648 if province == 'chongqing' else 32651,always_xy=True).transform
    areas = [AREAS[city] for city in {key[:2] for key in pairs}]
    own = {key:routes[first] | routes[back] for key,(first,back) in pairs.items()}
    segments, labels = [], []
    hits = {key:[[],[]] for key in pairs}
    axes = {}
    for key, directions in pairs.items():
        points = np.asarray(catalog[key]['track'])
        measure = np.r_[0,np.cumsum(np.linalg.norm(np.diff(points[:,1:],axis=0),axis=1))]
        axes[key] = (points[:,0],measure,LineString(points[:,1:]))
        for side,relation in enumerate(directions):
            for ref in sorted(routes[relation]):
                if ref not in tracks:
                    continue
                _,tags,coords = tracks[ref]
                # 普通隧道内没有露天桥面。站楼通道、路堑、明桥及未标结构的地段一并保留。
                if tags.get('tunnel')=='yes' and elevated_hint(tags)!='bridge':
                    continue
                line = LineString(coords)
                if line.length==0:
                    continue
                labels.append((key,side,ref,tags))
                segments.append(line)
    index = STRtree(segments)
    for way,tags,shape in map_objects(package,areas):
        for i in index.query(shape,predicate='intersects'):
            key,side,rail,properties = labels[i]
            if way in own[key]:
                continue
            axis,measure,route = axes[key]
            for part in shapely.get_parts(segments[i].intersection(shape)):
                pts = shapely.get_coordinates(part)
                if not len(pts):
                    continue
                local = shapely.points(np.column_stack(transform(*pts.T)))
                chainage = np.interp(shapely.line_locate_point(route,local),measure,axis)
                a,b = round(float(chainage.min()),1),round(float(chainage.max()),1)
                # 两端站心以外的折返、在建延伸线不属于游戏可驾驶范围。
                if b<=.1 or a>=axis[-1]-.1:
                    continue
                hits[key][side].append(dict(start=a,end=b,way=way,rail=rail,
                    railClass=elevated_hint(properties),railLayer=properties.get('layer'),
                    tags={k:tags[k] for k in FIELDS if k in tags}))
    for key,(first,back) in hits.items():
        for rows in (first,back):
            rows.sort(key=lambda hit:(hit['start'],hit['end'],hit['way'],hit['rail']))
        print(key,len(first),len(back),flush=True)
    return hits


def main(source,archive,output):
    catalog = {}
    for folder in (archive,archive/'dalian',archive/'cqdata'):
        catalog.update(read(folder/'tracks.json'))
    results = {}
    for province in PAIRS:
        results.update(collect(province,source,catalog))
    assert set(results)==set(catalog)
    data = orjson.dumps(results,option=orjson.OPT_SORT_KEYS)
    with output.open('xb') as stream:
        stream.write(gzip.compress(data,compresslevel=9,mtime=0))


if __name__ == '__main__':
    parser = ArgumentParser()
    for arg in ('source','archive','output'):
        parser.add_argument(arg,type=Path)
    main(**vars(parser.parse_args()))
