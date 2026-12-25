"""电车终点外的接线路面。只读原路网和实绘路面，保留列车在站台范围内的线形。"""

import numpy as np
import shapely as sh
from scipy.interpolate import CubicHermiteSpline, CubicSpline, PchipInterpolator
from scipy.ndimage import gaussian_filter1d

from end_grounds import Surface, terrain_faces
from obstacles import polygons
from rendered import models
from surfaces import oriented
from survey import read

# 街心到人行道外缘、街心到近旁汽车轴线，单位米。
FRONT = 15.361
MOTOR = 10.085


def track_length(v):
    return np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(v, axis=0), axis=1))]


def regular(points, step=0.5):
    run = track_length(points)
    return CubicSpline(run, points)(np.arange(0.0, run[-1] - 0.001, step))


def blend(x):
    u = np.clip(x, 0.0, 1.0)
    return (3.0 - 2.0 * u) * u * u


class Terminal:
    def __init__(self, line, end, reverse, source, roads, ground, houses):
        self.line = line
        self.end = end
        self.reverse = reverse
        self.key = line + ("-" if reverse else "+") + str(end)
        self.xiaoping = line == "dl202" and end == 1
        self.xinggong_201 = line == "dl201" and end == 0
        self.huale = line == "dl201" and end == 1
        self.data = source[line + ("-" if reverse else "+")][end]
        self.y = self.data["height"]
        self.step = np.asarray(self.data["step"])
        self.gate = np.array(self.data["anchor"])
        self.zero = self.gate - self.step * self.data["reach"]
        tangent = self.step / np.linalg.norm(self.step)
        self.rotation = np.vstack((tangent, [-tangent[1], tangent[0]]))
        self.start = self.data["reach"] * np.linalg.norm(self.step)
        self.native = roads
        self.ground = ground
        self.houses = houses
        self.exit = 81.0 if self.xinggong_201 else (71.0 if self.huale else 77.0)
        # 里程沿弯道量取。这个长度同时决定接入原路时标线的收束点。
        self.length = (
            108 if self.xiaoping else (54 if self.xinggong_201 else (38 if self.huale else 36))
        )

    def xy(self, uv):
        return self.zero + uv @ self.rotation

    def uv(self, xy):
        return (xy - self.zero) @ self.rotation.T

    def native_line(self, key, first, last):
        street = self.native[key]
        names = {
            399: "长江路",
            461: "兴工街",
            1570: "小平岛路",
            1307: "华乐街",
            1308: "华乐街",
            1530: "西安路",
            1531: "西安路",
        }
        if street["name"] != names[key] or street["one"] != (key != 461):
            raise ValueError(f"{self.key} 接街道路 {key} 的路名或方向已变更")
        verts = np.asarray(street["points"]).reshape(-1, 5) * 0.01
        ids = np.arange(first, last + (1 if last >= first else -1), 1 if last >= first else -1)
        return self.uv(verts[ids][:, [0, 2]])

    def host(self, side):
        """按实绘车道取出站外轴线。side 为站心朝外看时的相对左右，单行路按行车方向选取。
        对应底图更新时必须按路名、方向、车道数量重新确认序号。
        """
        # 201 兴工街。长江路的同一条折线先到西安路交叉口，再折返。
        # 穿过交叉口后汽车驶上双向的兴工街，入口、出口分别使用对应半幅。
        if self.xinggong_201:
            if side == 1:
                line = self.native_line(399, 311, 336)
                tie = [[151.0, line[-1, 1] - 1.15], [156.0, line[-1, 1] - 1.62]]
            else:
                line = self.native_line(399, 363, 342)
                # 西安路路中岛的东角。后轮内切时车体外沿也要留在铺装内。
                tie = [[148.0, line[-1, 1] + 1.14], [155.0, line[-1, 1] + 4.37]]
            next_road = self.native_line(461, 96, 44)
            next_road[:, 1] += side * 1.78
            return np.vstack((line, tie, next_road))
        # 小平岛路的两幅路与站前路斜交，出站和进站分开转弯。
        if self.xiaoping:
            return (
                self.native_line(1570, 233, 310) if side == 1 else self.native_line(1570, 201, 125)
            )
        # 华乐广场外沿华乐街转向山坡。202 兴工街以西安路为准。
        if self.huale:
            return (
                self.native_line(1307, 138, 237) if side == 1 else self.native_line(1308, 188, 77)
            )
        return self.native_line(1530, 192, 276) if side == 1 else self.native_line(1531, 184, 80)

    def vehicle(self, side):
        """站前停车标外按半米间距放样，连接车道与原路相切。"""
        lane = self.host(side)
        initial = side * MOTOR
        if not self.xiaoping:
            # 一段三次曲线接到有实测中心线的城市车道。两车道分别计算，不能一同拉直。
            before = lane[lane[:, 0] < self.exit + 25]
            reference = PchipInterpolator(before[:, 0], before[:, 1])
            limit = self.exit - 2
            end = np.array([limit, reference(limit)])
            slope = reference(limit, 1)
            t = np.arange(self.start, limit, 0.6)
            lateral = CubicHermiteSpline([self.start, limit], [initial, end[1]], [0, slope])(t)
            prefix = np.column_stack([t, lateral])
            suffix = lane[lane[:, 0] > limit + 0.9]
            curve = np.vstack((prefix, end, suffix))
        else:
            t = np.arange(self.start, 91.0, 0.5)
            middle = side * 2.35 + 0.7
            along = initial + (middle - initial) * blend((t - self.start) / (88.0 - self.start))
            a = np.array([91.0, middle])
            b = lane[0]
            target = (lane[1] - b) / np.linalg.norm(lane[1] - b)
            turns = CubicHermiteSpline([0.0, 1.0], [a, b], [[63.0, 0.0], target * 46.0])(
                np.arange(0.0, 1.0, 0.025)
            )
            curve = np.vstack([np.column_stack([t, along]), turns, lane])
        # 均匀里程使前后轮在弧形车道中使用同一段路面。
        line = regular(curve)
        smooth = gaussian_filter1d(line, 3.8, axis=0, mode="nearest")
        weight = blend((np.arange(len(line)) * 0.5 - 5.0) / 12.0)
        line += weight[:, None] * (smooth - line)
        return regular(line)[:691]


def environment(api, root, source, line):
    scene = read(api / "scenes" / (line + ".gz"))
    roads = scene["roads"]
    limits = sh.union_all(
        [
            sh.Polygon(np.asarray(tile["c"]).reshape(4, 2)[[0, 1, 3, 2]])
            for tile in scene["tiles"].values()
        ]
    )
    terrain = Surface(
        terrain_faces(root / "drawn" / (line + ".ground"), scene["tiles"], limits.bounds)
    )
    paving = np.vstack([v for _, _, v in models(root / "drawn" / (line + ".rendered"))]).astype(
        float
    )
    native = Surface(paving[oriented(paving) > 1.0e-8])
    buildings = polygons(read(root / "source" / (line + ".sites.gz")))
    homes = sh.STRtree(buildings)
    for end in (0, 1):
        for reverse in (False, True):
            yield Terminal(line, end, reverse, source, roads, terrain, homes), native
