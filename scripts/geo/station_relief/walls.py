"""只在正反向实拍和书香街街景可以定位的山墙处生成连续护面，按米对齐轨道。"""
import numpy as np
from shapely import LineString, Polygon, STRtree, points as shape_points
from shapely import distance as separation
from scipy.ndimage import gaussian_filter1d
from survey import elevations, tile_uv, smooth
from xueyuan import wall_distance, section

# 各段遇到过轨通道、街口、上下天桥处留空。起止段向原地面自然收头。
RUNS = [(6920, 7150, 1), (7231, 7346, 1), (7415, 7589, 1), (7589, 7765, 0)]


def blocks(tiles, xy):
    owner = np.full(len(xy), "", dtype="U32")
    for key, tile in tiles.items():
        uv = tile_uv(tile["c"], xy)
        inside = ((uv >= 0) & (uv <= 1)).all(axis=1)
        owner[inside] = key
    return owner


def masonry(axis, tiles, origin):
    for start, stop, fence in RUNS:
        meter = np.linspace(start, stop, (stop-start+1)//2+1)
        wall = section(meter)[0]
        toe = wall_distance(meter)
        # 只在整条护面实际起止端收低，栏杆结束处不能出现豁口。
        end = 7765 if stop == 7589 else stop
        begin = 7415 if start == 7589 else start
        factor = smooth(np.minimum(meter-begin, end-meter)/8.)
        foot = axis.normal_points(meter, toe-.28) - origin
        lip = axis.normal_points(meter, toe + .18 + .115*wall) - origin
        back = axis.normal_points(meter, toe + 3.75) - origin
        floor, face, back_level = np.split(elevations(tiles, np.vstack((foot, lip, back))), 3)
        top = np.interp(meter, axis.at, axis.h) + wall + .18
        # 各道砌体的压顶按平顺坡度放样，后缘单独贴地，避免把地表小三角的起伏带到栏杆上。
        top = gaussian_filter1d(top, 2.5, mode="nearest")
        top = np.maximum(face+.23, floor + (top-floor)*factor)
        # 后缘埋入实坡，不能在墙后留悬空的水平板。
        samples = np.column_stack((meter, foot[:,0], floor-.53, foot[:,1],
                                   lip[:,0], top, lip[:,1], back[:,0], back_level-.13, back[:,1]))
        samples = np.rint(samples*100).astype(int).tolist()
        owners = blocks(tiles, (lip[1:] + lip[:-1])*.5)
        previous = None
        for i, owner in enumerate(owners):
            if not owner:
                raise ValueError("护墙缺少地形块")
            if previous != owner:
                rows = [samples[i]]
                tiles[owner].setdefault("slopeWalls", []).append({"rows":rows,"rail":bool(fence)})
            rows.append(samples[i+1])
            previous = owner


def near_objects(site, origin_xy):
    shapes = []
    pad = []
    def add(shape, width):
        shapes.append(shape)
        pad.append(width)
    for tile in site["tiles"].values():
        for entry in tile["b"]:
            coords = np.asarray(entry[2:]).reshape(-1, 2)
            if np.linalg.norm(coords[0]-origin_xy)<920:
                add(Polygon(coords), .9)
        if "roads" not in site:
            for width,x,_,z,xx,_,zz,*_ in tile["r"]:
                if np.hypot(x-origin_xy[0], z-origin_xy[1])<920:
                    add(LineString([(x,z),(xx,zz)]), width*.5+.35)
    for road in site.get("roads", []):
        coords = np.asarray(road["points"]).reshape(-1, 5)[:, [0,2]]*.01
        if np.min(np.linalg.norm(coords-origin_xy, axis=1))<920:
            add(LineString(coords), road["width"]*.5+.35)
    for x,_,z in (entry[1:4] for entry in site.get("exits", [])):
        add(LineString([(x,z), (x+.01,z)]),4.6)
    return STRtree(shapes), np.array(pad)


def hillside_plants(axis, site, origin):
    tiles = site["tiles"]
    index, widths = near_objects(site, axis.normal_points(np.array([7404.]),np.zeros(1))[0] - origin)
    rng = np.random.default_rng(2027404)
    proposals = []
    for start,stop,_ in RUNS:
        # 依实拍保留毛石面。墙脚是成簇的矮绿篱，坡肩的灌木带较密但留有开口。
        for at in np.arange(start+4,stop-3,1.31):
            if np.sin(at*.166)+np.cos(at*.42) > .3:
                proposals.append((at+rng.uniform(-.35,.35), 8.86+rng.uniform(-.1,.12), rng.uniform(.38,.78)))
            if rng.random()<.78:
                proposals.append((at+rng.uniform(-.42,.42), wall_distance(at)+rng.uniform(3.65,4.78),
                                  rng.uniform(.77,1.82)))
        for at in np.arange(start+2,stop,3.8):
            # 墙脚地被、墙后低灌木和坡顶乔木分开采样，让石面、栏杆和树冠都能看见。
            if rng.random() < .61:
                proposals.append((at+rng.uniform(-1,1), 8.53+rng.uniform(-.17,.23), rng.uniform(.47,.96)))
            for _ in range(rng.integers(1,4)):
                proposals.append((at+rng.uniform(-1.9,1.9), rng.uniform(13.45,16.3), rng.uniform(1.05,2.1)))
        for at in np.arange(start+5,stop,5.4):
            proposals.append((at+rng.uniform(-2,2), rng.uniform(14,17.2), rng.uniform(4.5,7.8)))
            proposals.append((at+rng.uniform(-2,2), rng.uniform(25,31), rng.uniform(5.5,9.2)))
        for at in np.arange(start,stop,4.7):
            proposals.append((at+rng.uniform(-1.4,1.4),rng.uniform(25,35),rng.uniform(1.55,3.21)))
    meter,side,height = np.asarray(proposals).T
    xy = np.round(axis.normal_points(meter, side) - origin, 2)
    owners = blocks(tiles, xy)
    surface = elevations(tiles, xy)
    distance = height * np.where(height>3.35,.61,.8)
    plants = shape_points(xy)
    ids, objects = index.query(plants, predicate="dwithin", distance=distance+widths.max())
    blocked = np.zeros(len(xy), dtype=bool)
    obstacle = separation(plants[ids], index.geometries[objects]) < distance[ids] + widths[objects]
    blocked[ids[obstacle]] = True
    # 乔木不能扎在护面上，墙脚灌木不得跨进轨旁栏杆。
    blocked |= (side < wall_distance(meter)+3.6) & (side > 9)
    blocked |= side-distance < 7.59
    blocked |= (meter > 7371) & (meter < 7421)
    blocked |= (meter < 7451) & (meter >= 7415) & (side < 12)
    blocked |= (meter > 7142) & (meter < 7236)
    blocked |= (meter > 7336) & (meter < 7360)
    count = 0
    for i, ((x,z), y, h) in enumerate(zip(xy, surface, height)):
        if blocked[i] or not owners[i]:
            continue
        tiles[owners[i]]["t"].append([x,round(float(y),2),z,round(float(h),2)])
        count += 1
    print("补植",count,end=" ",flush=True)


def finish(axis, site, origin):
    masonry(axis, site["tiles"], origin)
    hillside_plants(axis, site, origin)
