"""按 OSM 节点原文核对车站出入口编号。只认明确的编号，不从中文地点名截取尾部。"""
from region_profile import PROVINCES, CHONGQING
import gzip
from pathlib import Path
import re
import unicodedata

import orjson
import osmium as osm

from relief import DEST


def entrance_tag(tags):
    for key in ('ref', 'local_ref', 'name:zh', 'name'):
        value = unicodedata.normalize('NFKC', tags.get(key) or '').strip()
        match = re.search(r'(?:^|[\s\-\u4e00-\u9fff])([A-Z]\d?(?:-\d)?)(?:出入口|出口|口)?$', value)
        if match:
            return match.group(1)
        if CHONGQING:
            number = re.fullmatch(r'(?:.*站)?(\d{1,2}[A-Z]?(?:-\d)?)(?:号)?(?:出入口|出口|口)?', value)
            if number:
                return number.group(1)
        if value in ('电梯', '尚未开通'):
            return value
    return ''


def main():
    stops = orjson.loads(Path('station-refs.json').read_bytes())
    indexed = {record[3] for stop in stops for record in stop.get('exits', [])}
    names = {}
    for region in PROVINCES:
        file_name = region+'.osm.pbf'
        stream = osm.FileProcessor(file_name, osm.osm.NODE)
        entrances = osm.filter.TagFilter(('railway', 'subway_entrance'), ('public_transport', 'entrance'))
        for node in stream.with_filter(entrances):
            if node.id in indexed:
                names[node.id] = entrance_tag(node.tags)
    if names.keys() != indexed:
        raise ValueError('站口索引与当前 OpenStreetMap 批次不一致')
    changed = 0
    for station in stops:
        if not station.get('exits'):
            continue
        file_name = DEST/'places'/(str(station['index'])+'.gz')
        info = orjson.loads(gzip.decompress(file_name.read_bytes()))
        for row, (_, x, z, osm_id) in zip(info['exits'], station['exits'], strict=True):
            if row[1] != x or row[3] != z:
                raise ValueError('站口位置发生变化，请重新建立索引')
            if names[osm_id] and row[0] != names[osm_id]:
                row[0] = names[osm_id]
                changed += 1
        temp = file_name.with_suffix('.next')
        temp.write_bytes(gzip.compress(orjson.dumps(info), compresslevel=6, mtime=0))
        temp.replace(file_name)
    print('核对出入口', len(indexed), '处，修订名称', changed, '处，已知编号',
          sum(bool(re.match('[A-Z0-9]', tag)) for tag in names.values()), '处')


if __name__ == '__main__':
    main()
