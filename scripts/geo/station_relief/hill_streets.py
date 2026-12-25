"""按同一组道路断面校正重庆山坡住宅。局部坐标与巷道编号依据 OSM，标高为游戏估算。"""
import math
import numpy as np
from scipy.interpolate import PchipInterpolator
from survey import grid_delta, interpolate, smooth, tile_points, tile_uv
from bake import pack, sew
from lots import StreetEdges
from bounded import constrain

# OSM 583427238 从西向东通往 583628684、583628685 两栋住宅。东侧没有机动车出口。
LANE = np.array([648085.494,-3270035.832])
LANE_LEVEL = PchipInterpolator([-20.,0.,12.,44.,81.,108.,136.,157.,194.,217.],
                              [336.88,336.88,336.5,333.4,331.1,332.2,334.7,336.55,338.3,338.8])
# OSM 888485334 由南向北接 888485333，在西面折回。两条行车线路采用同一坐标。
COURT = np.array([649115.784,-3270842.903])

# 天江苑 583427159、鹅岭公园步道、嘉陵新路及桂花园路和四新路的核查中心。
RIVER_HOME = np.array([648990.80,-3271116.65])
PARK = np.array([648498.53,-3270187.81])
JIALING = np.array([648301.2,-3270305.3])
GUIHUAYUAN = np.array([648559.5,-3270424.1])
SIXIN = np.array([649123.8,-3271267.2])


def courtyard_level(x,z):
    return 258.72 + .0665*z - .01*x


def adjust_lanes(key, data, offset):
    if key not in ("cq2","cq3"):
        return
    roads = data["roads"]
    if key == "cq2":
        lane = roads[2219]
        assert lane["name"] == "鹅颈巷" and not lane["bridge"]
        points = np.array(lane["points"]).reshape(-1,5)
        xy = points[:,[0,2]]*.01 + offset - LANE
        assert np.linalg.norm(xy[0]) < .1 and abs(xy[-1,0]-156.3) < .1
        points[:,1] = np.rint(LANE_LEVEL(xy[:,0])*100)
        lane["points"] = points.ravel().tolist()
    main, branch = (292,294) if key == "cq2" else (856,864)
    for index in (main, branch):
        road = roads[index]
        assert road["width"] == 6.44 and not road["bridge"] and not road.get("transitions")
        rows = np.array(road["points"]).reshape(-1,5)
        x,z = (rows[:,[0,2]]*.01 + offset - COURT).T
        assert abs(x[0] - (0. if index==main else -19.48))<.1
        rows[:,1] = np.rint(courtyard_level(x,z)*100)
        if index == branch:
            # 支路起点距主路中心约 1.4 米，标高取相邻主路断面。
            rows[0,1] = 25244
        road["points"] = rows.ravel().tolist()


def lane(x,z,level,aerial):
    # 北面按 OSM 1467206236、583430768 的山崖退坡。崖下另有架空步道。
    lip = np.interp(x, [0,37,52,71,100,124,148,165,204],[-37,-47,-52,-49.5,-54.4,-63.5,-78.2,-83,-86])
    edge = smooth((z-lip+5)/9)*smooth((8-z)/17)
    blend = smooth((x-3)/43)*smooth((210-x)/44)
    road = np.interp(x,[0,1,42,86,123,156],[-7,-13.5,-22.1,-24.7,-38.2,-43.2])
    if not aerial:
        blend = np.maximum(blend, smooth((x+4)/12)*smooth((171-x)/12)*smooth((17-abs(z-road))/8))
    grade = LANE_LEVEL(x) - (.48 if aerial else .94)
    if aerial:
        edge *= smooth((-z-3.)/10.)
        # 站区西端在下一级街道，沿首段上坡，保持西口现有平交。
        grade = np.minimum(grade, 326.15+.087*np.maximum(x,0))
    return level + (grade-level)*blend*edge


def court(x,z,level,aerial):
    # 地势由南向北下降，西侧路段平顺退回原车道。
    edge = smooth((x+94)/25)*smooth((66-x)/25)
    edge *= smooth((z+173)/33)*smooth((-z-3)/23)
    grade = courtyard_level(x,z) - (.46 if aerial else .92)
    if aerial:
        grade = np.minimum(grade,253.31+.008*z)
        edge *= smooth((x+87.)/53.)
    else:
        edge = np.maximum(edge,smooth((15-np.abs(x))/7)*smooth((-z+6)/7)*smooth((z+128)/12))
        # 原道路的西端与桂花园路方向的另一条小路相邻。开挖需延伸到弧形封口，
        # 填土则只能到两条路之间，不能抬起西侧另一条车道。
        west = smooth((x+103.)/15.)*smooth((-z-22.)/40.)
        west *= smooth((z+131.)/18.)*smooth((62.-x)/25.)
        edge = np.where(grade < level, np.maximum(edge,west), edge*smooth((x+77.)/20.))
    return level + (grade-level)*edge


def jialing(x,z,level):
    # 60104526 是山上的嘉陵新路。北侧李子坝正街和单轨仍由模型的低位地形承接。
    road = np.interp(x,[-138,-82,-40.5,-29,-17.8,-6.5,15,37,77,107],
                     [48.,23.,4.7,.8,-3.1,-6.9,-7.7,-10.,-26.,-53.])
    edge = smooth((x+144)/88)*smooth((129-x)/96)
    edge *= smooth((z-road+12)/7.5)*smooth((35-z+road)/18)
    return level + (223.65-.014*x-level)*edge


def protect_shore(tile, grid):
    """只冻结实际裁切的三角形和它的三条边。对角线的另一侧依然是可放样的完整陆地。"""
    if "shore" not in tile:
        return
    side = math.isqrt(len(tile["e"])) - 1
    n = (len(grid) - 1) // side
    u, v = np.meshgrid(np.arange(n+1), np.arange(n+1))
    protected = (u+v <= n, u+v >= n)
    for tri in tile["shore"]["skip"]:
        cell, half = divmod(tri, 2)
        row, col = divmod(cell, side)
        patch = grid[row*n:(row+1)*n+1, col*n:(col+1)*n+1]
        patch[protected[half]] = 0


STREET_AREAS = ("cq2", "cq3", 493, 494, 495)


def local_fields(key, data, offset, rails):
    """按道路与山崖的相对位置接坡，在楼基约束下求每个顶点允许的填挖量。"""
    specs = []
    if key in ("cq2",495):
        specs.append((LANE,[-27,-100,225,32],"lane"))
    if key in ("cq2","cq3",493):
        specs.append((COURT,[-112,-180,80,30],"court"))
        specs.append((RIVER_HOME,[-62,-65,62,65],"home"))
        specs.append((SIXIN,[-42,-42,42,42],"sixin"))
    if key in (494,495):
        specs.append((JIALING,[-146,-68,126,101],"jialing"))
        specs.append((PARK,[-38,-38,38,38],"park"))
    if key in ("cq2",494):
        specs.append((GUIHUAYUAN,[-62,-53,62,53],"guihua"))
    assert specs, key
    adjust_lanes(key, data, offset)
    aerial = isinstance(key,int)
    tiles = data["tiles"]
    edges = StreetEdges(data,None)
    park_edges = None
    if key in (494,495):
        # 公园石阶和人行小径随山势上行，机动车道边缘依旧受保护。
        car_streets = {k:{"r":[r for r in t["r"] if r[7]]} for k,t in tiles.items()}
        park_edges = StreetEdges({"tiles":car_streets}, None)

    changes = {}
    for name,tile in tiles.items():
        coarse = math.isqrt(len(tile["e"]))-1
        factor = tile.get("slopes",{}).get("divisions",8 if aerial else 256//coarse)
        n = coarse*factor
        grid = grid_delta(tile) if "slopes" in tile else np.zeros((n+1,n+1),np.int16)
        step = np.linalg.norm(np.subtract(tile["c"][2:4],tile["c"][:2]))/n
        for anchor,box,kind in specs:
            center = anchor-offset
            uv = tile_uv(tile["c"],np.asarray(box).reshape(-1,2)+center)*n
            left,top = np.clip(np.floor(uv.min(axis=0)-2),0,n+1).astype(int)
            right,bottom = np.clip(np.ceil(uv.max(axis=0)+2),0,n+1).astype(int)
            if right<=left or bottom<=top:
                continue
            i,j = (a.ravel() for a in np.meshgrid(np.arange(left,right),np.arange(top,bottom)))
            uv = np.column_stack((i,j))/n
            coords = tile_points(tile["c"],*uv.T)
            x,z = (coords-center).T
            raw = interpolate(np.asarray(tile["e"]).reshape(coarse+1,coarse+1),uv)*.2
            existing = raw + grid[j,i]*.01
            distance = rails.query(coords)[0]
            protect = smooth((distance-12.)/(6.2 if kind in ("home", "jialing") else 13.))
            if kind == "lane":
                goal = lane(x,z,existing,aerial)
            elif kind == "court":
                goal = court(x,z,existing,aerial)
            elif kind == "jialing":
                goal = jialing(x,z,existing)
            else:
                safety = (park_edges if kind=="park" else edges).setback(coords,step)
                if kind == "park":
                    grade = 361.8+.06*x+.045*z
                    weight = smooth((33.-np.hypot(x,z))/20.)
                elif kind == "home":
                    grade = 210.2+.088*x+.05*z
                    weight = smooth((53.-np.hypot(x,z))/23.)
                elif kind == "guihua":
                    grade = 240.8+.078*x-.026*z
                    weight = smooth((51.-np.hypot(x,z*1.65))/18.)
                else:
                    grade = 219.9+.12*x-.044*z
                    weight = smooth((34.-np.hypot(x,z))/19.)
                goal = existing + (grade-existing)*safety*weight
            motion = (goal-existing)*protect
            if np.max(abs(motion),initial=0.)<.005:
                continue
            grid[j,i] += np.rint(motion*100).astype(np.int16)
            protect_shore(tile, grid)
            changes[name] = grid
    patches = {name:(changes[name] if name in changes else grid_delta(t))
               for name,t in tiles.items() if name in changes or "slopes" in t}
    sew(patches)
    constrain(tiles,patches)
    for name, grid in patches.items():
        tile=tiles[name]
        pack(tile,grid,(len(grid)-1)//(math.isqrt(len(tile["e"]))-1))
