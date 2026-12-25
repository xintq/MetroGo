"""牛角沱求精中学的临崖校舍、巷道和上方街区。坐标采用重庆地图的 UTM 48N。"""
import numpy as np
from scipy.interpolate import PchipInterpolator
import shapely
from survey import smooth

# OSM 1467796830 校舍轮廓中心。巷道 583430773 接中山四路，靠近崖线 583430782。
CENTER = np.array([649294.43,-3271717.13])
WAY = np.array([[240.6,44.5],[229.8,41.1],[169.9,19.9],[154.4,-11.9],[147.2,-22.3],
                [139.1,-30.8],[127.3,-67.1],[116.3,-91.4],[106.1,-97.9],[68.8,-77.6],
                [60.2,-72.0],[50.6,-65.4],[26.5,-49.0],[-15.1,-11.0],[-18.5,-7.6],
                [-22.1,-2.5],[-57.9,37.3]])
AXIS = shapely.LineString(WAY)
PROFILES = {"cq2":1279,"cq3":1689,"cq10":1029}
# 巷口及中段参考 3、10 号线的同一条上层巷道。校舍外侧临崖，不能下接滨江路。
LEVEL = PchipInterpolator([0.,42.,94.,173.,219.,257.,308.,357.,390.,424.],
                          [248.15,244.7,243.4,238.4,233.9,232.45,234.3,234.55,234.2,232.5])


def shifted(xy):
    """巷道中心向外略退，给路缘和校舍转角之间留出步行间隙。"""
    at = shapely.line_locate_point(AXIS,shapely.points(xy))
    shift = smooth((at-314)/16)*smooth((403-at)/21)
    return xy - shift[:,None]*[1.43,1.43],at


class Campus:
    def __init__(self, site, key, offset):
        self.origin = CENTER-offset
        self.lanes = set()
        self.route = PROFILES.get(key)
        self.avenue = None
        if self.route is not None:
            road = site["roads"][self.route]
            # 中山四路与巷道共用街角。原 2 号线把巷道接回坡顶时，仍可能在交口留下深坑。
            main = site["roads"][{"cq2":2223,"cq3":3270,"cq10":2351}[key]]
            assert main["name"]=="中山四路" and not main["bridge"]
            self.avenue = np.array(main["points"]).reshape(-1,5)*.01
            assert not road["bridge"] and road["width"]==4
            profile = np.array(road["points"]).reshape(-1,5)
            xy = profile[:,[0,2]]*.01-self.origin
            assert np.linalg.norm(xy[0]-WAY[0])<.1 and np.linalg.norm(xy[-1]-WAY[-1])<.1
            adjusted,at = shifted(xy)
            profile[:,[0,2]] = np.rint((adjusted+self.origin)*100)
            profile[:,1] = np.rint(LEVEL(at)*100)
            profile[0,1] = 24815
            lengths = np.linalg.norm(np.diff(profile[:,[0,2]],axis=0),axis=1)
            profile[1:,3] = np.rint(np.cumsum(lengths))
            road["points"] = profile.ravel().tolist()
        else:
            name = "14-13040-6782"
            tile = site["tiles"][name]
            for i,r in enumerate(tile["r"]):
                if r[0]!=3.9 or r[7]!=-1:
                    continue
                xy = np.array([[r[1],r[3]],[r[4],r[6]]])-self.origin
                if shapely.distance(AXIS,shapely.points(xy)).max()>.26:
                    continue
                self.lanes.add((name,i))
                adjusted,_ = shifted(xy)
                r[1],r[3],r[4],r[6] = np.round(adjusted+self.origin,2).ravel().tolist()
            assert len(self.lanes)==39,(key,len(self.lanes))

        self.footprint = None
        for tile in site["tiles"].values():
            for i,row in enumerate(tile["b"]):
                ring = np.array(row[2:]).reshape(-1,2)-self.origin
                if np.linalg.norm(ring.mean(0))>2.:
                    continue
                self.footprint = shapely.Polygon(ring)
                assert 1740<self.footprint.area<1790
                # 沿用站区中这栋校舍的高度。OSM 未提供楼层数。
                row[1] = 14.
                tile.setdefault("surveyed",{})[str(i)] = [1467796830,"school"]

    def surface(self, points, now, reference, safety):
        xy = points-self.origin
        x,z = xy.T
        active = (x> -110)&(x<295)&(z> -165)&(z<123)
        if not active.any():
            return
        x,z = x[active],z[active]
        pts = shapely.points(xy[active])
        at = shapely.line_locate_point(AXIS,pts)
        lane = shapely.distance(AXIS,pts)
        grade = LEVEL(at)-.45
        cliff = np.interp(x,[-89,-46,6,89,95,197,300],[59.3,21.5,-39.5,-95.,-97.9,-149.2,-192.])
        edge = smooth((z-cliff+15)/14)
        # 原道路图的中心线按折点简化。贴近崖边的几处弯道按实际铺装宽度退让。
        weight = np.maximum(edge,smooth((17.-lane)/10))
        access = smooth((50.-lane)/34)*smooth((x+106)/38)*smooth((290-x)/46)
        ground = np.clip(reference[active]-.65,grade-2.6,grade+5.2)
        target = ground+(grade-ground)*smooth((26-lane)/19)
        if self.footprint is not None:
            curb = shapely.distance(self.footprint,pts)
            floor = 234.27+.014*z+.005*x
            platform = smooth((31-curb)/23)
            target += (floor-target)*platform
            access = np.maximum(access,platform)
        # 只改校内、巷道及两者之间的坡顶。江边车道和单轨投影保留防护带。
        before = now[active]
        now[active] = before+(target-before)*weight*access*safety[active]
        if self.avenue is None:
            return

        # 中山四路和巷口各用自己的铺装标高，交会处在两条路中较低的一条下方收口。
        main = self.avenue[:,[0,2]]
        length = np.r_[0,np.cumsum(np.linalg.norm(np.diff(main,axis=0),axis=1))]
        route = shapely.LineString(main)
        junction = shapely.points(points[active])
        position = shapely.line_locate_point(route,junction)
        distance = shapely.distance(route,junction)
        height = np.interp(position,length,self.avenue[:,1])-.69
        surface = np.minimum(height,grade+np.maximum(0,lane-4.2)*.84)
        reach = smooth((88.-np.linalg.norm(xy[active]-WAY[0],axis=1))/37.)
        reach *= smooth((40.-distance)/28.)
        updated = now[active]
        now[active] = updated+np.maximum(0,surface-updated)*reach
