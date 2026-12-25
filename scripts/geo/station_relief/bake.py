"""对独立地图副本烘焙站区坡地。保留原始高程、岸线、路面和双向轨道的平面位置。"""
import argparse
from collections import defaultdict
import math
import os
import subprocess
from pathlib import Path
import orjson
import shapely
import numpy as np
from scipy.spatial import cKDTree
from scipy.ndimage import binary_dilation
from survey import (Axis, Terrain, read, save, station_id, origin, smooth, elevations,
                    interpolate, tile_points)
import cliff
import xueyuan
import walls
from wide_roofs import WideRoofs
from structures import Depot, bridge_fragment, niujiaotuo_entrance


class Roads:
    """离线查找邻近道路的边线。路面与每个地形三角形的精确净空在后续用 Bun 复核。"""
    def __init__(self, roads, mountain):
        self.mountain = mountain
        segments = []
        for road in roads:
            rows = np.asarray(road["points"]).reshape(-1, 5)
            if len(rows) < 2:
                continue
            start = rows[:-1, [0, 2, 1]] * .01
            end = rows[1:, [0, 2, 1]] * .01
            segments.append(np.column_stack((start, end-start, np.full(len(start), road["width"]*.5))))
        data = np.vstack(segments)
        self.start = data[:, :3]
        self.vector = data[:, 3:6]
        self.width = data[:, 6]
        self.square = np.maximum(.00001, (self.vector[:, :2]**2).sum(axis=1))
        self.tree = cKDTree(self.start[:, :2] + self.vector[:, :2]*.5)

    def limit(self, xy, old, target, step, wall=None):
        # 横坡从道路外缘开始。道路下原有填土不能因去除屋顶信号而被挖空。
        nearby, indices = self.tree.query(xy, k=5, distance_upper_bound=36)
        has_road = np.isfinite(nearby[:, 0])
        which = indices[has_road]
        present = np.isfinite(nearby[has_road])
        which[~present] = 0
        delta = xy[has_road, None] - self.start[which, :2]
        vector = self.vector[which, :2]
        t = np.clip(np.sum(delta*vector, axis=2) / self.square[which], 0, 1)
        gap = np.linalg.norm(delta - vector*t[:, :, None], axis=2) - self.width[which]
        surface = self.start[which, 2] + self.vector[which, 2]*t
        free = np.where(present, np.maximum(0, gap - step*.53), np.inf)
        rise = free * (1.12 if self.mountain else .72)
        if self.mountain:
            # 靠江的山腰有陡坎，不能把滨江低路的缓坡一直伸进山腰楼基。
            # 先保留路缘以外 4 米的渐坡。坡肩留给地形的额外高差只作上限，
            # 实际抬升仍需相邻去地物高程支持，并通过所有路面三角形的复检。
            rise += np.clip((free-4)*1.02, 0, 18)
        ceiling = np.min(surface - .19 + rise, axis=1)
        # 只对降坡设道路保护范围。现有桥下的地面不跟随高架桥面抬升。
        width = max(10.,step*2)
        if wall is not None:
            # 锦辉的东侧直接接成仁街路堤，坡面在商场外墙之前收住。
            width = width - wall[has_road]*(width-max(5.,step*1.35))
        down = smooth(free.min(axis=1)/width)
        past = old[has_road]
        proposed = target[has_road]
        target[has_road] = np.where(proposed > past, np.maximum(past, np.minimum(ceiling, proposed)),
                                    past + down*(proposed - past))
        return target


def evidence(terrain, points, epsg, old):
    """复核持续的坡势和明显的屋顶信号。缺少有效高程的区域和岸线保留原地表。"""
    reference, surface = terrain.reference(points, epsg)
    offsets = np.array([[63, 0], [-63, 0], [0, 63], [0, -63]])
    flank = (points[:, None] + offsets).reshape(-1, 2)
    nearby = terrain.heights(flank, epsg, "fabdem").reshape(-1, 4)
    swing = np.maximum(abs(nearby[:, 0]-nearby[:, 1]), abs(nearby[:, 2]-nearby[:, 3]))
    confidence = smooth((swing-3)/6.5)
    # 高层建筑群造成的孤立高点仍可能残留在去地物模型中。
    steep = smooth((swing-14)/27) if epsg==32648 else np.zeros(len(old))
    confidence *= 1 - (.9-.65*steep)*smooth((surface-reference-7)/10)
    valid = (old > 1) & (reference > 1) & (surface > 1) & (nearby.min(axis=1) > 0)
    # 原地图的轨面与街道按 GLO-30 定标，保留极小的一部分局部高程基准差。
    candidate = reference + .2*np.clip(surface-reference, 0, 5)
    error = candidate - old
    # 抬升需约一个米级以上的证据。下调更保守，避免把既有填方当作楼顶。
    scale = np.where(error > 0, smooth((error-1.25)/1.9), smooth((-error-3.1)/3.3)*.65)
    limit = np.minimum(13 + 13*steep, 1.8 + swing*.58)
    change = np.where(valid, np.clip(error, -5., limit) * scale * confidence, 0.)
    shoulder = np.median(nearby, axis=1)
    if epsg == 32648:
        # 从嘉陵江边向上，平坦的山腰和江岸之间可相差数十米。只有同一高度能延续
        # 到相邻像元时才恢复这个台阶，避免将一栋塔楼或局部树冠扩成山坡。
        sustained = np.minimum(reference, shoulder) - old
        # 地表与裸地的分歧越大，越要给屋顶和树冠保留余量。
        allowance = 1.65 + np.clip(surface-reference, 0, 24) * .19
        raised = np.clip(sustained-allowance, 0., 36.)
        change = np.where(valid & (sustained > 3), np.maximum(change, raised * smooth((sustained-3)/7)), change)
    # 地势很平缓时，原始地表里的大型屋面也会形成孤立的土包。仅在
    # 中心和相邻裸地像元都低、屋顶偏差又明显时，才温和降低这类突起。
    excess = old - np.maximum(reference, shoulder)
    roof = smooth((surface-reference-5)/8) * (1-smooth((swing-6)/14))
    cut = np.clip(excess-1.65,0.,8.5)*smooth((excess-3.5)/4.5)*roof
    change = np.where(valid & (cut>0), np.minimum(change, -cut), change)
    return change, reference-old


def corrections(terrain, axes, points, old):
    change = np.zeros(len(points))
    reference_delta = np.zeros(len(points))
    strength = np.zeros(len(points))
    available = np.ones(len(points))
    focus = None
    for axis in axes:
        meter, side, height, distance, index = axis.locate(points)
        spread = 26 if axis.key in ("dl201", "dl202") else 22
        along = smooth((515-axis.gap[index])/110)
        if axis.key == "cq2":
            # 李子坝西侧到佛图关的前景是贴线山腰。东侧临江立交、站楼和站台仍保留原退距。
            hills = smooth((meter-5450)/86)*smooth((6260-meter)/94)*(side>0)
            spread -= 9*hills*smooth((axis.gap[index]-115)/75)
        # 终点以外仍有车长及引道，保护宽度按到轨道切线的垂距计算。
        lateral = smooth((abs(side)-spread)/24) * smooth((225-distance)/58)
        extent = smooth((meter+180)/108) * smooth((axis.end+180-meter)/108)
        influence = lateral * along * extent * axis.visible[index]
        strength = np.maximum(strength, influence)
        # 换乘站内另一条线也可以经过这一侧，不能把它的轨道或站台填掉。
        available = np.minimum(available, smooth((distance-spread)/4))
        if axis.parallel is not None:
            opposite = axis.parallel.query(points,distance_upper_bound=24)[0]
            available = np.minimum(available, smooth((opposite-12)/12))
        if axis.key == "dl202":
            local = (meter >= 6858) & (meter <= 7801) & (side > 8) & (side < 93)
            if local.any():
                focus = local, meter[local], side[local], height[local]
    chosen = strength > 0
    if chosen.any():
        correction, reference_delta[chosen] = evidence(terrain, points[chosen], axes[0].epsg, old[chosen])
        change[chosen] = strength[chosen] * correction * available[chosen]
    if focus:
        local, meter, side, height = focus
        previous = old[local]
        change[local] = xueyuan.ground(meter, side, height, previous, previous + change[local]) - previous
        # 影像中可辨的挡墙和住宅台地比 30 米网格窄，保留该断面的实景约束。
        reference_delta[local] = change[local]
    return change, strength * available, reference_delta


class BuildingPads:
    """根据同一栋楼的中心和轮廓决定小块地坪。大体量建筑仍沿坡地分栋。"""
    def __init__(self, tiles, axes, offset, terrain, roads):
        self.wide = WideRoofs(tiles,axes,offset,terrain)
        self.plots = None
        outlines = []
        samples = []
        for tile in tiles.values():
            for index,building in enumerate(tile["b"]):
                if index in tile.get("railBuildings", ()):
                    continue
                vertices = np.asarray(building[2:]).reshape(-1,2)
                if np.ptp(vertices,axis=0).max()>92:
                    continue
                outlines.append(vertices)
                indices = np.linspace(0,len(vertices),8,endpoint=False).astype(int)
                samples.append(np.vstack((vertices.mean(axis=0), vertices[indices])))
        if not samples:
            return
        points = np.array(samples)
        keep = np.zeros(len(outlines),bool)
        for axis in axes:
            keep |= axis.zone.query(points[:,0]+offset, distance_upper_bound=238)[0]<np.inf
        candidates = np.flatnonzero(keep)
        if not len(candidates):
            return
        xy = points[keep].reshape(-1,2)
        base = elevations(tiles, xy)
        change, weight, _ = corrections(terrain, axes, xy+offset, base)
        proposed = base + change
        if roads:
            proposed = roads.limit(xy,base,proposed,3.8)
        values = proposed.reshape(-1,9)
        relief = np.ptp(values,axis=1)
        effective = np.max(abs(change).reshape(-1,9),axis=1)
        # 局部起伏足以把一面外墙整个楼层架到空中时，也需要修整原本就有坡度的地基。
        include = ((effective>.35) | (relief>3.1)) & (weight.reshape(-1,9)[:,0]>.2)
        include &= (relief>.85) & (np.min(values,axis=1)>1)
        if not np.any(include):
            return
        shapes = [shapely.Polygon(outlines[i]) for i in candidates[include]]
        self.plots = shapely.STRtree(shapes)
        # 公路边缘可能低于住宅后院，使用中位数而非最低角点，避免一条小路削平一排楼。
        floor = np.median(values[include],axis=1)
        # 贴近山脚车道的楼不能沿后山抬高几十米。低侧可达的楼层约束住宅入口，
        # 对高侧则允许撤销新增填土，再按原地面和边坡余量有限开挖。
        street = np.min(values[include],axis=1)
        original = np.median(base.reshape(-1,9)[include],axis=1)
        self.level = np.minimum(floor, np.maximum(street+3.3,original-1.4))
        self.strength = .95*smooth((relief[include]-.85)/1.9)
        self.limit = np.clip(relief[include]*.51, 1.1, 5.2)
        self.halo = 6.5 + 6*smooth((relief[include]-4)/16)

    def fit(self, xy, old, change, weight):
        if self.plots is None:
            return
        chosen = np.flatnonzero(weight>0)
        if not len(chosen):
            return
        points = shapely.points(xy[chosen])
        indices, gap = self.plots.query_nearest(points,max_distance=12.5,return_distance=True,all_matches=False)
        pt, building = indices
        active = chosen[pt]
        edge = smooth((self.halo[building]-gap)/(self.halo[building]-1.5))
        edge *= smooth(weight[active]/.6)*self.strength[building]
        addition = change[active]
        lower = np.minimum(0,addition) - self.limit[building]
        upper = np.maximum(0,addition) + self.limit[building]
        desired = np.clip(self.level[building]-old[active],lower,upper)
        change[active] += (desired-addition)*edge


def grid(tile, divisions, terrain, axes, offset, roads, pads, aerial, is_xueyuan, depot, point):
    n = math.isqrt(len(tile["e"]))
    side = n-1
    full = side * divisions
    corners = np.asarray(tile["c"]).reshape(4, 2)
    size = np.linalg.norm(corners[1]-corners[0])/side
    radius = 515 if not is_xueyuan else 745
    # 首先在原粗格上筛选，远景不计算细网格。
    u, v = np.meshgrid(np.arange(n)/side, np.arange(n)/side)
    xy = tile_points(corners, u.ravel(), v.ravel())
    absolute = xy + offset
    mask = np.zeros(len(xy), dtype=bool)
    for axis in axes:
        mask |= axis.zone.query(absolute, distance_upper_bound=227+size*1.65)[0] < np.inf
    if aerial:
        mask &= np.linalg.norm(xy, axis=1) < radius+size*1.6
    if not mask.any():
        return None
    near = mask.reshape(n, n)
    selected = near[:-1,:-1] | near[:-1,1:] | near[1:,:-1] | near[1:,1:]
    if not selected.any():
        return None
    rows, cols = np.nonzero(selected)
    squares = np.arange(divisions+1)
    nodes = ((rows*divisions*(full+1)+cols*divisions)[:, None, None]
             + squares[None, :, None]*(full+1) + squares[None, None, :])
    keys = np.unique(nodes)
    j, i = np.divmod(keys, full+1)
    uv = np.column_stack((i,j))/full
    xy = tile_points(corners, *uv.T)
    base = interpolate(np.asarray(tile["e"]).reshape(n,n), uv)*.2
    acc, fit_weight, reference_delta = corrections(terrain, axes, xy+offset, base)
    original = acc.copy()
    pads.fit(xy, base, acc, fit_weight)
    # 小地坪只在原地面和高程证据允许的范围内收坡。防止修整楼角时把平地误抬为山丘，
    # 也不能为了拉平低侧，把旧地面继续挖到去地物高程以下。
    minimum = np.minimum(np.minimum(original, reference_delta), 0.)
    maximum = np.maximum(np.maximum(original, reference_delta), 0.)
    acc = np.clip(acc,minimum-.08,maximum+.08)
    wall = None
    if pads.wide.plots is not None:
        proposed = base+acc
        wall = pads.wide.fit(xy,base,proposed,fit_weight,base+reference_delta,size/divisions)
        acc = proposed-base
    if aerial:
        acc *= smooth((radius-np.linalg.norm(xy, axis=1))/78)
    if roads:
        chosen = np.flatnonzero(abs(acc) > .005)
        if len(chosen):
            near_wall = wall[chosen] if wall is not None else None
            acc[chosen] = roads.limit(xy[chosen], base[chosen], base[chosen]+acc[chosen], size/divisions, near_wall)-base[chosen]
    if depot:
        acc = depot.surface(xy,base+acc)-base
    if point==493:
        acc = niujiaotuo_entrance(xy,base+acc)-base
    delta = np.zeros((full+1, full+1), dtype=np.int16)
    delta[j,i] = np.rint(acc * 100).astype(np.int16)
    return delta if np.any(delta) else None


def keep_shore(tile, delta, value=0, *, lots=False):
    if tile.get("shore"):
        # 保护所有水岸裁切单元及其共边。地坪细调时在陆侧额外留两个细格，
        # 避免将整条 33 米宽的沿江街区误作水面，让坡上的巷道悬在低地上。
        side = math.isqrt(len(tile["e"])) - 1
        divisions = (len(delta)-1)//side
        water = np.zeros((side,side), dtype=bool)
        water.flat[np.asarray(tile["shore"]["skip"], dtype=int)//2] = True
        margin = 2 if lots else 0
        frozen = water if lots else binary_dilation(water)
        for row,col in zip(*np.nonzero(frozen)):
            top = max(0,row*divisions-margin)
            left = max(0,col*divisions-margin)
            delta[top:(row+1)*divisions+1+margin,left:(col+1)*divisions+1+margin] = value


def sew(patches):
    """共边只允许一个值。遇到水域或未覆盖地块时收回到底图；四块交点也同时合并。"""
    corners = defaultdict(list)
    mixed = []
    for key, delta in patches.items():
        parts = list(map(int,key.split("-")))
        x,y = parts[-2:]
        def neighbor(dx,dy):
            return patches.get("-".join(map(str, [*parts[:-2], x+dx, y+dy])))
        for dx,dy in [(1,0),(0,1),(-1,0),(0,-1)]:
            other = neighbor(dx,dy)
            edge = delta[:, -1 if dx>0 else 0] if dx else delta[-1 if dy>0 else 0]
            if other is None:
                edge[:] = 0
            elif dx+dy > 0:
                opposite = other[:,0] if dx else other[0]
                if len(edge) != len(opposite):
                    coarse, fine = sorted((edge, opposite), key=len)
                    ratio = (len(fine)-1)//(len(coarse)-1)
                    assert len(fine) == ratio*(len(coarse)-1)+1
                    knots = fine[::ratio]
                    common = np.where(abs(coarse)<abs(knots),coarse,knots)
                    # 取向零的整倍数，保证中间插入的点也能用整数厘米无损表示。
                    coarse[:] = np.trunc(common/ratio).astype(int)*ratio
                    knots[:] = coarse
                    mixed.append((coarse, fine, ratio))
                    continue
                shared = np.where(np.abs(edge)<np.abs(opposite), edge, opposite)
                edge[:] = shared
                opposite[:] = shared
        for i,j in [(0,0),(0,1),(1,0),(1,1)]:
            corners[(x+i,y+j)].append(delta[-j::len(delta), -i::len(delta)])
    for entries in corners.values():
        level = min((int(row.item()) for row in entries), key=abs)
        if mixed:
            level = int(level/2)*2
        for row in entries:
            row[:] = level
    for coarse,fine,ratio in mixed:
        fine[:] = np.rint(np.interp(np.arange(len(fine))/ratio, np.arange(len(coarse)), coarse))


def pack(tile, delta, divisions):
    n = math.isqrt(len(tile["e"])) - 1
    active = np.zeros((n, n), dtype=bool)
    for row_off in range(divisions+1):
        for col_off in range(divisions+1):
            active |= delta[row_off::divisions,col_off::divisions][:n,:n] != 0
    cells = {}
    for row,col in zip(*np.nonzero(active)):
        j,i = row*divisions,col*divisions
        cells[int(row*n+col)] = delta[j:j+divisions+1,i:i+divisions+1].ravel().tolist()
    if cells:
        tile["slopes"] = {"divisions":divisions,"cells":cells}
    return len(cells)


def bake(terrain, site, axes, point=None):
    aerial = point is not None
    tiles = site["tiles"]
    epsg = axes[0].epsg
    offset = origin(tiles, epsg)
    xue = any(axis.key == "dl202" and (not aerial or np.linalg.norm(
        axis.normal_points(np.array([7404.]),np.zeros(1))[0] - offset) < 220) for axis in axes)
    if xue and not aerial:
        print("书香一街及相连支路", xueyuan.raise_lanes(axes[0], site["roads"]),flush=True)
    near = math.isqrt(len(next(iter(tiles.values()))["e"]))-1
    roads = None if aerial else Roads(site["roads"], epsg==32648)
    depot = Depot.locate(axes,site,offset)
    pads = BuildingPads(tiles, axes, offset, terrain, roads)
    patches = {}
    for key,tile in tiles.items():
        if tile.get("slopes"):
            raise ValueError("源目录必须为修改前的地图包")
        # 只在贯穿书香街与西尖山的四块地形上采用约 1.86 米的网格。
        detailed = xue and (aerial or key in ("27446-12537","27446-12538","27447-12537","27447-12538"))
        divisions = 16 if detailed else (8 if aerial else 256//near)
        adjustment = grid(tile, divisions, terrain, axes, offset, roads, pads, aerial, xue, depot, point)
        if adjustment is not None:
            patches[key] = adjustment
    if depot and not aerial:
        depot.streets(site["roads"])
    if not aerial and axes[0].key=="cq2":
        cliff.streets(site["roads"])
        cliff.plateau(tiles, patches, axes[0], terrain, Roads(site["roads"], True))
    for key,delta in patches.items():
        keep_shore(tiles[key],delta)
    sew(patches)
    count = sum(pack(tiles[key], val, (len(val)-1)//near) for key,val in patches.items())
    if xue:
        walls.finish(next(axis for axis in axes if axis.key=="dl202"), site, offset)
    cells = sum(len(t["slopes"]["cells"])*t["slopes"]["divisions"]**2 for t in tiles.values() if "slopes" in t)
    print(len(patches), "块", count, "格", cells, "细格", flush=True)
    return count


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=Path("public/api"))
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--lines", nargs="+")
    parser.add_argument("--sites", nargs="+", type=int)
    args = parser.parse_args()
    source, target = args.source.resolve(), args.target.resolve()
    if target in (Path("public/api").resolve(), Path("dist/api").resolve(), source):
        parser.error("必须传入未发布的独立工作副本")
    lines = read(source / "network.json")
    tracks = read(source / "tracks.json")
    places = read(source / "places.json")["places"]
    terrain = Terrain(args.reference)
    script = Path(__file__).with_name("parallel.ts")
    parallel = orjson.loads(subprocess.check_output(
        ["bun",str(script)],env={**os.environ,"METRO_DIR":str(source)}))
    areas = defaultdict(list)
    for line in lines:
        key = line["id"]
        stops = [i for i,s in enumerate(line["stations"]) if s["type"]!="tunnel"]
        if not stops or (args.lines and key not in args.lines):
            continue
        name = f"scenes/{key}.gz"
        scene = read(source / name)
        axis = Axis(key, tracks[key], scene["tiles"], stops)
        if key in parallel:
            axis.parallel = cKDTree(np.array(parallel[key])+axis.offset)
        for i in stops:
            point = station_id(places, line, line["stations"][i])
            areas[point].append(axis)
        if key == "dl202":
            # 站外重叠的地铁 1 号线出口也要与同一坡面相接。
            areas[places["dl-学苑广场"]["point"]].append(axis)
        if not args.sites:
            print(key,end=" ",flush=True)
            count = bake(terrain, scene, [axis])
            if count:
                save(target / name, scene)
    for point, axes in areas.items():
        if args.sites and point not in args.sites:
            continue
        name = f"places/{point}.gz"
        area = read(source / name)
        if point==492:
            bridge_fragment(area)
        print(point,end=" ",flush=True)
        if bake(terrain, area, axes, point):
            save(target / name, area)


if __name__ == "__main__":
    main()
