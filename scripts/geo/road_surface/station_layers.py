"""站区分层。原始道路行号保持不变，桥面和下层车道的采样分别进行。"""

import numpy as np

# 连接线在地图源中可能分属不同道路，以下列出构成主要桥跨和引道的 OSM way 编号。
SOURCES = {
    493: [
        [
            40541141,
            1564776523,
            51325515,
            832749126,
            176512356,
            176512389,
            773885644,
            1571502541,
            247039110,
            40541136,
            1480166319,
            176482900,
            458579960,
            176512358,
            482914416,
        ]
    ],
    527: [
        [176684527, 176684551, 176684565, 176684576, 177942761, 187934495, 187934508, 835351299],
        [187934466, 187934502, 1540758222],
    ],
    553: [[993861757, 993861758, 993861759, 993861760]],
    573: [[138338474, 138338602, 773725542, 773725543]],
    619: [[345984418, 345984424, 345984427, 804790928]],
}


def sequence(*pairs):
    result = []
    for a, b in pairs:
        result.extend(range(a, b + 1))
    return result


def upper(no):
    # 索引为当前 12 月 19 日底图 tiles[].r 的道路编号。由站点中心线与 OSM
    # 的起点、中点、终点投影匹配；记录分支中共用的接头。以下高程是拟合控制值。
    if no == 493:
        return [
            (
                "嘉陵江大桥和上清寺引道",
                "14-13040-6782",
                sequence(
                    (0, 47),
                    (1494, 1498),
                    (292, 299),
                    (702, 705),
                    (344, 349),
                    (745, 763),
                    (385, 388),
                    (1781, 1784),
                    (358, 365),
                    (82, 137),
                    (138, 163),
                    (350, 357),
                    (822, 840),
                    (2471, 2503),
                    (300, 319),
                    (389, 391),
                    (402, 414),
                    (1682, 1683),
                    (1738, 1743),
                    (539, 552),
                    (990, 997),
                    (1060, 1086),
                    (1555, 1564),
                    (1597, 1605),
                    (1808, 1809),
                    (3203, 3211),
                ),
                [
                    (60.48, -81.01, 222.05),
                    (-45, -127, 217.2),
                    (-200, -194, 215.4),
                    (-303, -234, 216.2),
                    (-450, -315, 216.52),
                    (-7.61, 38.34, 195.55),
                    (74.0, -162.0, 196.0),
                    (110.0, -236.0, 195.0),
                    (133.0, -295.0, 198.0),
                ],
            )
        ]

    if no == 553:
        return [
            (
                "举人坝大桥双幅及港通大道引道",
                "14-13046-6770",
                sequence((172, 181), (261, 266), (547, 551), (614, 618), (695, 716)),
                [(-460, 103, 351.5), (-550, 108, 347.6), (-700, 112, 341.5)],
            )
        ]
    if no == 573:
        return [
            (
                "寸滩大桥、渝航大道跨海尔路及长江引桥",
                "14-13043-6779",
                sequence(
                    (0, 33),
                    (677, 683),
                    (691, 721),
                    (1224, 1231),
                    (249, 251),
                    (414, 416),
                    (147, 248),
                    (997, 1065),
                ),
                [
                    (-540.0, 8.0, 215.4),
                    (-690.0, -20.0, 216.5),
                    (410.0, -215.0, 242.0),
                    (418.0, -113.0, 240.0),
                    (423.0, 100.0, 238.0),
                    (427.0, 300.0, 235.0),
                    (440.0, 520.0, 233.0),
                    (451.0, 760.0, 232.0),
                ],
            )
        ]
    if no == 619:
        return [
            (
                "千厮门大桥、江北城南大街引道",
                "14-13042-6782",
                sequence(
                    (206, 243),
                    (249, 289),
                    (296, 300),
                    (357, 376),
                    (307, 352),
                    (1603, 1630),
                    (503, 548),
                    (1636, 1660),
                    (1873, 1875),
                ),
                [
                    (0.0, 0.0, 219.0),
                    (44.0, 110.0, 219.0),
                    (83.0, 183.0, 219.0),
                    (108.0, 262.0, 220.0),
                    (199.0, 472.0, 221.0),
                ],
            )
        ]
    if no == 527:
        return [
            (
                "菜园坝长江大桥和双峰山路匝道",
                "14-13041-6783",
                sequence(
                    (4, 64),
                    (88, 120),
                    (131, 156),
                    (160, 214),
                    (988, 1010),
                    (275, 298),
                    (320, 343),
                    (450, 479),
                    (979, 987),
                    (1129, 1162),
                    (1231, 1232),
                ),
                [
                    (-30.0, -470.0, 230.0),
                    (-20.0, -185.0, 231.0),
                    (-10.0, -50.0, 233.0),
                    (-51.0, 23.0, 239.0),
                    (18.0, 100.0, 250.0),
                ],
            ),
            (
                "铜元局上层分流引道",
                "14-13041-6783",
                sequence((0, 3), (215, 235), (299, 319), (874, 885)),
                [(26.0, 0.0, 259.0), (75.0, 107.0, 263.0), (149.0, 135.0, 274.0)],
            ),
        ]
    return []


def separate(site, no):
    tiles = site["tiles"]
    groups = upper(no)
    lifts = []
    for title, key, indices, hints in groups:
        if len(set(indices)) != len(indices) or max(indices) >= len(tiles[key]["r"]):
            raise ValueError(f"{no} {title} 路段索引与基准地图不符")
        tiles[key].setdefault("stationDeckLinks", []).extend(indices)
        lifts.append((title, key, indices, hints))
    return lifts


def evaluate(site, groups, only):
    graph = {}
    data = []
    for k, tile in site["tiles"].items():
        raised = set(tile.get("stationDeckLinks", []))
        for road in tile.get("stationDecks", []):
            raised.update(road["rows"])
        for j, r in enumerate(tile["r"]):
            if r[0] < 3.6 or not r[7]:
                continue
            label = 0 if j not in raised else -1
            for index, (_, key, indices, _) in enumerate(groups, 1):
                if k == key and j in indices:
                    label = index
            for u in [(r[1], r[3]), (r[4], r[6])]:
                graph.setdefault(u, set()).add(label)
            if label == only:
                data.append(r[:8])
    fixed = []
    for xy, uses in graph.items():
        if only in uses and len(uses) > 1 and (0 in uses or -1 in uses):
            fixed.append(xy)
    return np.asarray(data), np.asarray(fixed).reshape(-1, 2)


def restore_rows(site, groups):
    for _, key, indices, _ in groups:
        tile = site["tiles"][key]
        moved = set(indices)
        tile["stationDeckLinks"] = [j for j in tile["stationDeckLinks"] if j not in moved]
        if not tile["stationDeckLinks"]:
            del tile["stationDeckLinks"]


def endpoints(no, points, level):
    """千厮门北侧的两条匝道和两幅主路用共同的端线标高接回市区。"""
    if no != 619:
        return np.zeros(len(level))
    goals = np.asarray(
        [
            [-46.4, -78.2, 232.3],
            [-28.4, -65.8, 231.45],
            [-136.34, 50.58, 216.5],
            [96.4, -39.54, 218.5],
        ]
    )
    dist = np.linalg.norm(points[:, None, :] - goals[None, :, :2], axis=2)
    return np.maximum(0.0, goals[dist.argmin(axis=1), 2] - level)
