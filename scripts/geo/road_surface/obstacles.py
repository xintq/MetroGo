"""道路外沿与沿街建筑、台地及树木。按实际相交的楼层和墙段修正，保持原地图索引。"""
import gzip
import numpy as np
import shapely as sh

from sources import read
from surfaces import heights_at


def polygons(rows):
    rings = [np.asarray(row[5]).reshape(-1,2) for row in rows]
    sizes = np.asarray(list(map(len,rings)))
    corners = sh.linearrings(np.vstack(rings), indices=np.repeat(np.arange(len(rows)),sizes))
    plots = sh.polygons(corners)
    invalid = ~sh.is_valid(plots)
    if invalid.any():
        plots[invalid] = sh.buffer(plots[invalid],0.)
    return plots


def intersects(plots, limits, paving, tree):
    """分别核对落地外墙和上层屋檐。车行净高范围外的跨街顶板保留。"""
    i,j = tree.query(plots)
    select = (paving.hi[j,1]+4.4>limits[i,0]) & (paving.lo[j,1]<limits[i,1]+1.07)
    i,j = i[select],j[select]
    footprint = sh.polygons(paving.faces[j][:,:,[0,2]])
    hit = sh.intersects(footprint,plots[i])
    i,j = i[hit],j[hit]
    overlap = sh.intersection(footprint[hit],plots[i])
    areas = sh.area(overlap)
    usable = areas>.000001
    i,j = i[usable],j[usable]
    xy,owner = sh.get_coordinates(overlap[usable],return_index=True)
    road = heights_at(paving.faces[j[owner]],xy)
    floor = np.full(len(i),np.inf)
    ceiling = np.full(len(i),-np.inf)
    np.minimum.at(floor,owner,road)
    np.maximum.at(ceiling,owner,road)
    selected = (ceiling+4.4>limits[i,0]) & (floor<limits[i,1]+1.07)
    return i[selected],j[selected],areas[usable][selected]


def sections(remaining):
    """保留分成两翼的街角建筑。中间有庭院时沿内环切开，不把孔洞重新填上。"""
    for poly in sh.get_parts(remaining):
        if poly.geom_type!="Polygon" or poly.area<.44:
            continue
        if not len(poly.interiors):
            yield poly
            continue
        hole = sh.point_on_surface(sh.Polygon(poly.interiors[0]))
        x,z,u,v = poly.bounds
        for box in (sh.box(x,z,hole.x,v),sh.box(hole.x,z,u,v)):
            yield from sections(sh.intersection(poly,box))


def street_fronts(source, line, paving, tree, details):
    rows = read(source/(line+".sites.gz"))
    return clear_fronts(rows,line,paving,tree,details)


def clear_fronts(rows, line, paving, tree, details):
    """站区与行车地图使用同一套楼层及车道限界。"""
    if not rows:
        return {}
    plots = polygons(rows)
    levels = np.asarray([r[3:5] for r in rows])
    refs,faces,areas = intersects(plots,levels,paving,tree)
    revised = {}
    aprons = 0
    blocked = []
    checked = []
    limits = []
    for k in np.unique(refs):
        label,building,piece,low,top,_ = rows[k]
        patch = details.setdefault(label,{})
        if piece<0:
            # 突出的门前平台若挡住车道，收回到原有的实体基座。楼身和屋面仍在原位。
            patch.setdefault("aprons",[]).append(-piece-1)
            aprons += 1
            continue
        lot = plots[k]
        nearby = tree.query(sh.buffer(lot,1.55))
        take = (paving.hi[nearby,1]+4.45>low)&(paving.lo[nearby,1]<top+1.12)
        edge = sh.polygons(paving.faces[nearby[take]][:,:,[0,2]])
        zone = sh.union_all(edge,grid_size=.001)
        # 留出路缘、护栏和立面的外挑空间，不动其他楼层的基准高程。
        shoulder = sh.buffer(zone,.64,join_style="mitre",mitre_limit=1.62)
        left = sh.difference(lot,shoulder,grid_size=.001)
        left = sh.simplify(left,.045,preserve_topology=True)
        outlines = []
        for part in sections(left):
            ring = np.round(sh.get_coordinates(part.exterior)[:-1],3)
            if len(ring)<3 or not sh.is_valid(sh.Polygon(ring)):
                continue
            outlines.append(ring.ravel())
            checked.append(sh.Polygon(ring))
            limits.append((low,top))
        if not outlines:
            blocked.append([label,building,piece,round(lot.area,2)])
        revised.setdefault((label,building),[]).append(piece)
        patch.setdefault("plots",{}).setdefault(building,{})[piece] = outlines
    if checked:
        again,_,_ = intersects(np.array(checked),np.asarray(limits),paving,tree)
        if len(again):
            raise ValueError(f"{line} 退让后仍有 {len(again)} 处楼基进入道路")
    return dict(pieces=len(rows), buildings=len(revised), sectionCount=len(np.unique(refs))-aprons,
                aprons=aprons,occupied=round(float(areas.sum()),3),absorbed=blocked)


def plants(api, line, tiles):
    park_file=api/"parks"/(line+".gz")
    chongqing=line.startswith("cq") or (line.isdigit() and park_file.is_file())
    parks = read(park_file) if chongqing else {}
    verges = read(api/"tram-verges"/(line+".gz")) if line in ("dl201","dl202") else {}
    for label,tile in tiles.items():
        close = tile.get("railExclude",{})
        extras = parks.get(label,{})
        city = extras.get("cnExclude",tile.get("cnExclude",{}))
        lots = {}
        if tile["t"]:
            lots["street"] = np.asarray([row[:4] for row in tile["t"]],float)
        if tile.get("grove"):
            lots["grove"] = np.asarray(tile["grove"]).reshape(-1,4)*.1
        if extras.get("cnPlants"):
            lots["planted"] = np.asarray(extras["cnPlants"])[:,:4]*[.1,.01,.1,.01]
        if verges.get(label,{}).get("plants"):
            lots["verge"] = np.asarray(verges[label]["plants"])[:,:4]
        if "forest" in tile:
            filename = api/"woodland"/(tile["forest"]+".gz")
            wood = np.frombuffer(gzip.decompress(filename.read_bytes()),"<u2").reshape(-1,4)
            c = np.asarray(tile["c"]).reshape(4,2)
            xy = c[0]+(wood[:,:2]/65535.)@(c[1:3]-c[0])
            h = (wood[:,3]>>2)*.01
            if chongqing:
                h[(wood[:,3]&3)<2] /= 1.28
            lots["forest"] = np.column_stack((xy[:,0],wood[:,2]*.1,xy[:,1],h))
        for key,data in lots.items():
            idx = np.arange(len(data))
            street=tile.get("streetSites",{}).get("trees",{})
            skipped = list(close.get(key,()))+list(city.get(key,()))+list(street.get(key,()))
            if skipped:
                idx = idx[~np.isin(idx,skipped)]
            if len(idx):
                yield label,key,idx,data[idx]


def roadsides(api, line, tiles, paving, tree, details):
    counts = {}
    total = 0
    for label,group,idx,data in plants(api,line,tiles):
        total += len(idx)
        # 只对树干与下层树冠计算通行范围。高过车顶的树枝可以自然遮阴。
        site = data[:,[0,2]]
        radius = np.clip(.11+data[:,3]*.041,.22,.71)
        i,j = tree.query(sh.box(*(site-radius[:,None]).T,*(site+radius[:,None]).T))
        if not len(i):
            continue
        ground = data[i,1]
        take = (ground+data[i,3]+.28>paving.lo[j,1]-.96) & (ground<paving.hi[j,1]+4.48)
        i,j = i[take],j[take]
        if not len(i):
            continue
        distance = sh.distance(sh.polygons(paving.faces[j][:,:,[0,2]]),sh.points(site[i]))
        which = np.unique(i[distance<radius[i]])
        if not len(which):
            continue
        details.setdefault(label,{}).setdefault("trees",{})[group] = idx[which]
        counts[group] = counts.get(group,0)+len(which)
    return dict(checked=total,adjusted=counts)


def obstacles(api, source, line, tiles, paving):
    details = {}
    tree = paving.extent()
    buildings = street_fronts(source,line,paving,tree,details)
    trees = roadsides(api,line,tiles,paving,tree,details)
    return details,dict(lots=buildings,trees=trees)
