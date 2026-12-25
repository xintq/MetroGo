"""按大连有轨电车实测轨道挑选临街铺面。仅保留公开业态，不记录商户名称或联系方式。"""
from pathlib import Path
import orjson
import numpy as np
import osmium as osm
from pyproj import Transformer
from scipy.spatial import cKDTree

project=Transformer.from_crs(4326,32651,always_xy=True).transform
tracks=orjson.loads(Path('tracks.json').read_bytes())
routes={key:np.asarray(line['track']) for key,line in tracks.items()}
trees={key:cKDTree(data[:,1:]) for key,data in routes.items()}

categories={
    'convenience':'超市','supermarket':'超市','bakery':'面包坊','greengrocer':'果蔬',
    'florist':'鲜花','books':'书店','optician':'眼镜','hairdresser':'理发','kiosk':'便利店',
    'clothes':'服饰','restaurant':'餐馆','fast_food':'快餐','cafe':'咖啡','pharmacy':'药房',
    'bank':'银行','post_office':'邮政','laundry':'洗衣','bicycle':'自行车','sports':'运动用品',
    'hotel':'宾馆','tea':'茶庄','mobile_phone':'通信','department_store':'商场',
    'stationery':'文具','pastry':'糕点','mall':'商场','shoes':'鞋店','toys':'玩具',
    'ice_cream':'冰淇淋','confectionery':'糖果','seafood':'海鲜','pet':'宠物用品',
}
records={key:[] for key in tracks}
data=osm.FileProcessor('liaoning.osm.pbf').with_locations()
for item in data.with_filter(osm.filter.KeyFilter('amenity','tourism','shop')):
    category=next((categories[tag] for kind in ['shop','amenity','tourism']
                   if (tag:=item.tags.get(kind)) in categories),None)
    if not category:continue
    if item.is_node() and item.location.valid():
        lon,lat=item.location.lon,item.location.lat
    elif item.is_way() and len(item.nodes)>1:
        node=item.nodes[len(item.nodes)//2]
        if not node.location.valid():continue
        lon,lat=node.lon,node.lat
    else:continue
    if not (121.45<lon<121.76 and 38.8<lat<38.98):continue
    point=project(lon,lat)
    for service,tree in trees.items():
        distance,index=tree.query(point)
        if distance>68:continue
        rows=routes[service]
        x,z=(point-rows[0,1:])*[1,-1]
        records[service].append([int(round(rows[index,0])),round(float(x),2),round(float(z),2),category])
for name,rows in records.items():
    rows.sort()
    print(name,len(rows),'处公开业态')
Path('frontages.json').write_bytes(orjson.dumps(records))
