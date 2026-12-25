import osmium as osm,sys,json
from pathlib import Path
lines={'dl1':6185548,'dl2':7890239,'dl3':7908038,'dl3b':3124525,'dl5':15611910,'dl12':5492211,'dl13':13633614,'sy1':7894480,'sy2':7894588,'sy3':18482203,'sy4':16393679,'sy9':9893303,'sy10':11123210,'qd1':13067814,'qd2':7844334,'qd3':7883241,'qd4':15051219,'qd6':17518144,'qd8':13068448,'qd11':10467352,'qd13':9287539}
bbox={'dl':(121.07,38.72,122.11,39.52),'sy':(123.06,41.49,123.78,42.01),'qd':(119.6,35.6,120.9,36.57)}
if 'chongqing' in sys.argv[1:]:
    from chongqing.lines import LINES
    lines.update({key:ref for key,_,ref,*_ in LINES})
    bbox['cq']=(105.90,29.13,107.06,29.99)

def place(x,y):
    for city,(x1,y1,x2,y2) in bbox.items():
        if x1<=x<=x2 and y1<=y<=y2: return city
def relation(region):
    data={}
    for rel in osm.FileProcessor(region+'.osm.pbf',osm.osm.RELATION).with_filter(osm.filter.IdFilter(list(lines.values()))):
        key=next(k for k,v in lines.items() if v==rel.id)
        data[key]=[[m.type,m.ref,m.role] for m in rel.members
                       if region!='chongqing' or (m.type=='w' and not m.role) or m.role=='stop']
    return data
for region in sys.argv[1:]:
    routes=relation(region)
    ways={i:[] for i in ('tracks','houses','roads','water','trees','land','stations')}
    link=set(m[1] for l in routes.values() for m in l)
    processor=osm.FileProcessor(region+'.osm.pbf').with_locations()
    for obj in processor.with_filter(osm.filter.KeyFilter('railway','building','highway','natural','landuse','waterway','leisure','building:part')):
        tag=obj.tags
        if obj.is_node():
            if tag.get('railway') in ('station','halt','stop') and obj.location.valid() and (city:=place(obj.location.lon,obj.location.lat)):
                ways['stations'].append([obj.id,city,tag.get('name'),obj.location.lon,obj.location.lat])
            continue
        if not obj.is_way() or not obj.nodes or not obj.nodes[0].location.valid():continue
        point=obj.nodes[0].location
        city=place(point.lon,point.lat)
        if not city:continue
        kind=None
        if obj.id in link or tag.get('railway') in ('subway','light_rail','monorail'):
            kind='tracks'; meta=[obj.id,tag.get('name'),tag.get('tunnel'),tag.get('bridge'),tag.get('layer')]
        elif tag.get('building') or tag.get('building:part'):
            kind='houses';meta=[obj.id,tag.get('height'),tag.get('building:levels'),tag.get('building'),tag.get('name')]
        elif tag.get('highway') in ('residential','service','primary','motorway','primary_link','secondary','trunk','tertiary','unclassified'):
            kind='roads';meta=[tag.get('highway'),tag.get('lanes'),tag.get('tunnel'),tag.get('bridge')]
        elif tag.get('natural') in ('water','coastline') or tag.get('waterway') in ('riverbank','river','canal'):
            kind='water';meta=[tag.get('natural'),tag.get('waterway')]
        elif tag.get('landuse') in ('forest','grass','orchard','meadow') or tag.get('natural') in ('wood','scrub') or tag.get('leisure') in ('park','garden'):
            kind='trees';meta=[tag.get('landuse'),tag.get('natural')]
        elif tag.get('landuse') in ('residential','industrial','commercial','farmland'):
            kind='land';meta=[tag.get('landuse')]
        if not kind: continue
        coords=[[node.location.lon,node.location.lat] for node in obj.nodes if node.location.valid()]
        if len(coords)>1:ways[kind].append([city,meta,coords])
    print(region, {k:len(v) for k,v in ways.items()},list(routes),flush=True)
    Path(region+'.geo').write_text(json.dumps({**ways,'routes':routes},ensure_ascii=False,separators=(',',':')))
