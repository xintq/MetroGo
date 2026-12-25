from region_profile import EPSG
import orjson,math,numpy as np
from pathlib import Path
from pyproj import Transformer
tracks=orjson.loads(Path('tracks.json').read_bytes())
network={line['id']:line for line in orjson.loads(Path('live-network.json').read_bytes())}
outdoor=[key for key,rec in tracks.items() if any(kind!=0 for _,kind in rec['sections'])]
merc=Transformer.from_crs(EPSG,3857,always_xy=True).transform
utm=Transformer.from_crs(3857,EPSG,always_xy=True).transform
half=20037508.342789244
size=2*half/(2**15)
def focus(line):
    data=tracks[line]
    geo=np.array(data['track'])
    stops=network[line]['stations']
    arr=[s['at'] for s in stops if s['type']!='tunnel']
    # 只有一个高架车站的区段可能在地面延伸数公里。按实际进出洞里程补齐覆盖范围。
    segments=np.array(data['sections'])
    kinds=segments[np.searchsorted(segments[:,0],geo[:,0],side='right')-1,1]
    outdoor_steps=geo[kinds!=0,0]
    start=min(min(arr)-1700,outdoor_steps.min()-420) if arr else outdoor_steps.min()-420
    finish=max(max(arr)+1700,outdoor_steps.max()+420) if arr else outdoor_steps.max()+420
    return geo[(geo[:,0]>start)&(geo[:,0]<finish)][::4,1:]

def get_tiles(line):
    points=np.column_stack(merc(*focus(line).T))
    tiles=set()
    for x,y in points[::4]:
        ox=(half+x)/size
        oy=(half-y)/size
        for tx in range(math.floor(ox-1),math.floor(ox+1)+1):
            for ty in range(math.floor(oy-1),math.floor(oy+1)+1):
                if math.hypot(max(0,abs(tx+.5-ox)-.5),max(0,abs(ty+.5-oy)-.5))<.84:tiles.add((tx,ty))
    return sorted(tiles)
if __name__=='__main__':
    alltiles=set()
    for key in outdoor:
        tiles=get_tiles(key)
        alltiles.update(tiles)
        print(key,len(tiles))
    print('total',len(alltiles))
    Path('tiles.txt').write_text(''.join(f'{x} {y}\n' for x,y in sorted(alltiles)))
