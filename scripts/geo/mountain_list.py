from tilelist import *
def remote_tiles(line,zoom=12):
    pts=np.column_stack(merc(*focus(line).T))
    side=half*2/(2**zoom)
    radius=(12500 if line=='dl12' else 8800)*1.32
    keys=set()
    for x,y in pts[::12]:
        ox=(half+x)/side
        oy=(half-y)/side
        for tx in range(math.floor(ox-radius/side),math.floor(ox+radius/side)+1):
            for ty in range(math.floor(oy-radius/side),math.floor(oy+radius/side)+1):
                if math.hypot(max(0,abs(tx+.5-ox)-.5),max(0,abs(ty+.5-oy)-.5))<radius/side:keys.add((tx,ty))
    return sorted(keys)
if __name__=='__main__':
    alltiles=set()
    for key in outdoor:
        tiles=remote_tiles(key)
        alltiles.update(tiles)
        print(key,len(tiles))
    print('total',len(alltiles))
    Path('mountain_tiles.txt').write_text(''.join(f'{x} {y}\n' for x,y in sorted(alltiles)))
    if 'dl12' in outdoor:Path('dl12_slope_tiles.txt').write_text(''.join(f'{x} {y}\n' for x,y in remote_tiles('dl12',13)))
