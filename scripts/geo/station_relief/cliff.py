"""按临崖步道、山顶一层建筑和上清寺匝道的相对位置修正牛角沱东侧山脊。"""
import math
import numpy as np
from scipy.interpolate import PchipInterpolator
from survey import tile_points, interpolate, smooth

# OSM 704025143 楼体中心为局部坐标原点。X 向东，Z 向南，单位为米。
BASE = np.array([649305.52,-3271457.98])


def streets(roads):
    """保留滨江路双孔下穿和嘉陵江大桥桥头。按 OSM 共同节点接回三条引道和两条匝道。"""
    def rows(i):
        road = roads[i]
        assert not road["bridge"] and not road.get("transitions")
        return np.asarray(road["points"]).reshape(-1,5)

    def store(i,profile,first=0):
        points = rows(i)
        m = points[first:,3]*.01
        stations,grades = np.asarray(profile).T
        assert abs(m[0]-stations[0])<.001 and abs(m[-1]-stations[-1])<.001
        points[first:,1] = np.rint(PchipInterpolator(stations,grades)(m)*100).astype(int)
        roads[i]["points"] = points.ravel().tolist()

    # 环岛经 OSM 1576041665、40541140、1564776523 接 40541141 嘉陵江大桥。
    avenue = rows(884)
    assert avenue[-1,3]==34391 and avenue[-1,1]==roads[889]["points"][1]
    store(884,[(0,233.25),(93.45,227.25),(239.32,211.45),(320,201.88),(333.64,200.8),(343.91,200.3)])
    avenue = rows(884)

    def join(index,end,reach=.35):
        # 出入口以路口原始坐标匹配。并线的前几米按两车道共同横断面匹配。
        target = rows(index)[end,[0,2]]
        coords = avenue[:,[0,2]]
        diff = np.diff(coords,axis=0)
        t = np.clip(np.sum((target-coords[:-1])*diff,axis=1)/np.sum(diff*diff,axis=1),0,1)
        distance = np.linalg.norm(target-coords[:-1]-t[:,None]*diff,axis=1)
        k = distance.argmin()
        assert distance[k] < reach*100
        return round((avenue[k,1]+t[k]*(avenue[k+1,1]-avenue[k,1]))*.01,2)

    approach = rows(706)
    merge = join(702,0)
    assert merge==join(703,0)
    store(706,[(123.62,approach[24,1]*.01),(149,233.57),(221.21,join(706,-1))],24)
    store(702,[(0,merge),(20.74,join(702,4,5.55)),(31.11,207.97),(75,211.45),(103.04,214.37)])
    store(703,[(0,merge),(51.7,join(703,10,5.55)),(111,198.4),(177,192.65),(203,191.84),(237.03,191.94)])
    store(699,[(0,195.01),(61.01,join(699,-1))])


def plateau(tiles, patches, axis, terrain, roads):
    """以 FABDEM 的整片坡势和步道转折估算断面。数值为游戏拟合标高。"""
    keys = ("26081-13564","26081-13565")
    house = np.asarray(tiles[keys[0]]["b"][13][2:]).reshape(-1,2).mean(axis=0)
    assert np.linalg.norm(house+axis.offset-BASE)<.1
    anchor = BASE-axis.offset
    for name in keys:
        tile = tiles[name]
        grid = patches[name]
        width = len(grid)-1
        size = math.isqrt(len(tile["e"]))
        uv = np.arange(width+1)/width
        u,v = (values.ravel() for values in np.meshgrid(uv,uv))
        xy = tile_points(tile["c"],u,v)
        x,z = (xy-anchor).T
        active = (x>-162) & (x<246) & (z>-205) & (z<174)
        selected = np.flatnonzero(active)
        x,z,xy = x[active],z[active],xy[active]
        bare,surface = terrain.reference(xy+axis.offset,axis.epsg)
        original = np.asarray(tile["e"]).reshape(size,size)
        old = interpolate(original,np.column_stack((u[active],v[active])))*.2
        previous = old+grid.flat[selected]*.01
        edge = smooth((x+159)/47)*smooth((244-x)/76)*smooth((z+204)/66)*smooth((174-z)/61)
        edge *= smooth((axis.tree.query(xy+axis.offset)[0]-26)/20)
        # 近临崖步道的一侧从角部向东转，经特园后接回中山四路一带的自然地面。
        # 先接住上层住宅，再在车道外侧向下收坡，避免道路的低位沿整格传入小楼底部。
        level = bare - .55 - np.clip(surface-bare,0,20)*.048
        reference = 244.9-.036*x-.075*np.maximum(z,0)-.052*np.maximum(-x-16,0)-.085*np.maximum(-z-70,0)
        crown = np.minimum(level+.6,reference)
        blend = smooth((x+130)/23)*smooth((91-x)/40)*smooth((z+179)/53)*smooth((63-z)/31)
        target = level+(crown-level)*blend
        step = np.linalg.norm(np.subtract(tile["c"][2:4],tile["c"][:2]))/width
        limit = roads.limit(xy,old,np.maximum(old,target),step)
        proposed = np.maximum(previous,limit)
        # 上层单层矮房群的原屋顶信号造成了几处突跳，限制降幅并保留坡道。
        lower = np.minimum(previous,np.maximum(old-15.,target))
        settle = np.minimum(blend,smooth((surface-bare-1)/5))
        proposed = np.where(target<previous,previous+(lower-previous)*settle,proposed)
        adjusted = previous+edge*(proposed-previous)
        # OSM 1244287814 的西段悬在崖面。其内侧的三处地坪在同一片台地上。
        # 东端接上层街区，西侧数米内急降到滨江路匝道，不能用最低路面定楼基。
        lip = np.interp(z,[-184,-176,-141,-106,-61,-26],[-111,-105,-96.4,-97,-110,-109.5])
        terrace = np.interp(z,[-188,-156,-141,-127,-101,-71,-28,-12,-2],
                              [227.,230.,231.,234.,236.2,237.,239.,240.,241.5])
        terrace += np.clip(x-lip-12,0,45)*.046
        shelf = smooth((z+198)/32)*smooth((-2-z)/13)*smooth((-26-x)/30)*smooth((x-lip+8.5)/7)
        adjusted += (terrace-adjusted)*shelf
        # OSM 704025156 和 704025157 标成一层，按同一院落处理长屋面下的地面。
        west = np.interp(z,[-90,-73,-63,-28],[76.,80.,87.,87.])
        north = np.interp(x,[-60,-42,-23],[-115.,-124.,-140.])
        courtyard = smooth((x+west)/(west-65))*smooth((32-x)/25)
        courtyard *= smooth((z-north)/(-108-north))*smooth((-19-z)/22)
        adjusted += (246.7+.033*x+.005*(z+65)-adjusted)*courtyard
        # 临崖步道转弯处及引道另一侧的两组小楼各自收坡，留出中间的低位车道。
        forecourt = smooth((x+23)/18)*smooth((48-x)/8)*smooth((z+18)/11)*smooth((24-z)/9)
        adjusted += (244.77-.033*x-.021*z-adjusted)*forecourt
        south_side = smooth((x+65)/35)*smooth((71-x)/31)*smooth((z-60)/17)*smooth((142-z)/34)
        adjusted += (240.65-.014*x-.021*(z-90)-adjusted)*south_side
        grid.flat[selected] = np.rint((adjusted-old)*100).astype(int)
