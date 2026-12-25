"""较大的屋面可能跨过多个高程像元。把屋顶造成的局部土包与自然山坡分开。"""
import numpy as np
import shapely
from survey import elevations, transform, smooth

# OSM 232926433 为六层锦辉购物广场。大楼西临西安路，南为黄河路，另一侧为成仁街。
# 以同一投影位置匹配行车图和站区图，避免依赖两份地图里的建筑序号。
JINHUI = np.array(transform(4326,32651)(121.583602,38.910450))*[1,-1]


class WideRoofs:
    def __init__(self, tiles, axes, origin, terrain):
        self.plots = None
        outlines = []
        points = []
        for tile in tiles.values():
            skip = set(tile.get("railBuildings", ()))
            for index, row in enumerate(tile["b"]):
                if index in skip:
                    continue
                vertices = np.asarray(row[2:]).reshape(-1,2)
                extent = np.ptp(vertices,axis=0).max()
                if not 60 <= extent <= 420:
                    continue
                polygon = shapely.Polygon(vertices)
                if polygon.area < 2000:
                    continue
                center = vertices.mean(axis=0)
                if np.linalg.norm(center+origin-JINHUI)<4:
                    assert 145 < extent < 164 and 10000 < polygon.area < 12500
                    tile.setdefault("surveyed",{})[str(index)] = [232926433,"retail"]
                outlines.append(polygon)
                points.append(center)
        if not outlines:
            return
        centers = np.array(points)+origin
        close = np.zeros(len(centers),dtype=bool)
        for axis in axes:
            close |= np.isfinite(axis.zone.query(centers,distance_upper_bound=226)[0])
        indices = np.flatnonzero(close)
        if not len(indices):
            return
        # 等间隔采样外墙和内圈，不能让轮廓节点密集的一角决定整栋楼的高度。
        shapes = np.array(outlines,dtype=object)[indices]
        borders = shapely.get_exterior_ring(shapes)
        marks = np.arange(16)/16
        outer = shapely.line_interpolate_point(borders[:,None],marks,normalized=True)
        ring = shapely.get_coordinates(outer).reshape(-1,len(marks),2)
        mid = centers[indices,None]-origin
        probes = np.concatenate((ring, .55*ring+.45*mid, mid),axis=1)
        local = probes.reshape(-1,2)
        old = elevations(tiles,local).reshape(probes.shape[:2])
        bare, surface = terrain.reference(local+origin,axes[0].epsg)
        bare = bare.reshape(old.shape)
        roof_signal = surface.reshape(old.shape)-bare
        q10,level,q90 = np.percentile(bare,[10,50,90],axis=1)
        high = np.percentile(old-bare,85,axis=1)
        # 仅修正明显的屋顶信号，保留原本横跨山腰或河岸的起伏。
        reliable = (q10>1) & (q90-q10<9) & (high>4.4) & (np.percentile(roof_signal,75,axis=1)>6)
        priority = np.linalg.norm(centers[indices]-JINHUI,axis=1)<4
        keep = reliable | priority
        if not keep.any():
            return
        self.plots = shapely.STRtree(shapes[keep])
        self.level = level[keep]
        self.priority = priority[keep]
        self.origin = origin

    def fit(self, xy, old, target, weight, reference, step):
        if self.plots is None:
            return
        allowed = np.flatnonzero(weight>0)
        if not len(allowed):
            return
        halo = max(15., step*3.2)
        pairs, distance = self.plots.query_nearest(shapely.points(xy[allowed]),max_distance=halo,
                                                  return_distance=True,all_matches=False)
        rows, buildings = pairs
        chosen = allowed[rows]
        # 一般街区只撤去高于参考地形的部分。靠近路面时仍由实际道路约束收坡。
        floor = np.maximum(reference[chosen]+.45,self.level[buildings]-1.7)
        current = target[chosen]
        corrected = np.minimum(current,np.maximum(floor,old[chosen]-12.))
        specific = self.priority[buildings]
        if specific.any():
            # 西安路约 17 米，黄河路东段约 14 至 15 米。北侧住宅另有自己的台地。
            # 主入口层沿一整座商场连通，南面地坪向较低的黄河路收下去。
            east,south = (xy[chosen[specific]]+self.origin-JINHUI).T
            east_fraction = np.clip((east+77)/154,0,1)
            lower = smooth((south-2)/37)
            corrected[specific] = 17.45+.40*east_fraction - lower*(.67+2.25*east_fraction)
        blend = smooth(weight[chosen]/.70) * smooth((halo-distance)/(halo-step*1.25))
        target[chosen] = current+(corrected-current)*blend
        if specific.any():
            wall = np.zeros(len(xy))
            wall[chosen[specific]] = blend[specific]
            return wall

