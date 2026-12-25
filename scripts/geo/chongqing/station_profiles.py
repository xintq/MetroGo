"""用公开站型表修正站房内的 OSM tunnel 标识，限于有站台的区间。"""
from pathlib import Path
import orjson


# 站房通道、路堑、路堤没有架空桥孔。里程按首站站心计，区间右端不含在内。
# OSM 1112325319 是童家院子站前后无桥标志的低位单轨，兴胡线在地下穿过。
# 悦港北路后的两股道分别在 39383.7、39393.2 米出洞。共用梁从第一股道开始，
# 后出洞的 1097248912 保留额外的 9 米顶盖。
SURFACE_LIMITS = {
    'cq3': [(37135.2, 37601, 2)],
    'cq9': [(17852.4, 17990, 2), (39135.8, 39384, 0)],
    'cq15': [(47087, 47555, 2)],  # 1365014787
    'cqjt': [(8256, 8397.9, 1)],  # 1536997009 九龙园高架站房直连 734142327
    'cqloop': [(33504.1, 33517.3, 2), (33562.7, 33957.6, 2)],
}


def replace_section(track, first, last, kind):
    changes = track['sections']
    after = [level for start, level in changes if start <= last][-1]
    keep = [(start, level) for start, level in changes if start < first or start > last]
    sections = []
    for start, level in sorted(keep + [(first, kind), (last, after)]):
        if not sections or sections[-1][1] != level:
            sections.append([start, level])
    track['sections'] = sections


def apply(records, lines):
    table = orjson.loads(Path(__file__).with_name('platforms.json').read_bytes())
    for line in lines:
        if line['id'] not in table:
            continue
        track = records[line['id']]
        for first, last, kind in SURFACE_LIMITS.get(line['id'], ()):
            replace_section(track, first, last, kind)
        for station in line["stations"]:
            desc = table[line['id']][station['name']]
            station["right"] = ('侧式' in desc or '側式' in desc) and '岛' not in desc
            environment = {'地下':'tunnel','高架':'elevated','地面':'ground'}.get(desc.split(' ')[-1])
            if not environment:
                continue
            station['type']=environment
            # 海峡路为下沉式封闭侧站台。两端路堑中间的 1112647197 是站房通道。
            if line['id'] == 'cqloop' and station['name'] == '海峡路':
                station['enclosedHall'] = True
            if (line['id'],station['name']) not in {('cq9','土湾'),('cq4','唐家沱')}:
                continue
            at=station['at']
            # 唐家沱后勤路 (1085235061) 在隧道上方，站房缓冲不能越过道路。
            replace_section(track, at-130, at+130, 2)
            if line['id'] == 'cq4':
                replace_section(track, at+110, at+130, 0)

if __name__ == '__main__':
    records = orjson.loads(Path('tracks.json').read_bytes())
    network = orjson.loads(Path('live-network.json').read_bytes())
    apply(records,network)
    Path('tracks.json').write_bytes(orjson.dumps(records))
    Path('live-network.json').write_bytes(orjson.dumps(network))
    Path('public/api/network.json').write_bytes(orjson.dumps(network))
