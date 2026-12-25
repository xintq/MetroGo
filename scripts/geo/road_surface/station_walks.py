"""两座桥头的人行道按实绘车道宽度收边。站区原始的机动车道、步道索引不变。"""

import numpy as np
from court_entries import gate_profile, landings
from station_grid import Grid
from station_furniture import level_tiles


def landing(site, plan):
    # 北端跨地块，东侧步道从江边向西拐上桥。最后一段正对桥面，拐角留出足够宽度。
    key = "14-13041-6781"
    tile = site["tiles"][key]
    road = tile["r"][5]
    assert road[7] == 0 and road[4:7:2] == [5.83, -476.78]
    p, q = np.asarray(tile["r"][6])[[1, 3, 4, 6]].reshape(2, 2)
    axis = (q - p) / np.linalg.norm(q - p)
    east = axis[[1, 0]] * [1.0, -1.0]
    head = np.array(road)[[1, 3]]
    row = np.concatenate(
        (head, p - axis * 1.98 + east * 1.82, p - axis * 1.98 + east * 0.57, p - axis * 1.55, p)
    )
    plan["walks"] = {key: {5: row.tolist()}}
    # 桥上人行道首排高程为 221.20 m。当地地形有横坡，只抬升贴近首排的路床，
    # 把 12 厘米面层扣除后再按厘米写入，房屋、墩底和岸坡不随之改变。
    deck = next(
        r
        for t in site["tiles"].values()
        for r in t.get("stationDecks", [])
        if r["overpass"]["way"] == 1292124026
    )
    target = deck["points"][1] * 0.01 - 0.12
    grid = Grid(site["tiles"])
    grid.observe(p + np.linspace(-0.97, 0.97, 9)[:, None] * east)
    coords, base = grid.coordinates()
    raised = Grid(level_tiles(site, plan))
    raised.ids = grid.ids
    _, prior = raised.coordinates()
    goal = target - ((coords - p) @ axis) * 0.349
    assert np.min(goal - prior) > -0.02
    offset = np.rint((goal - base) * 100).astype(np.int32)
    for k, data in grid.overlay(offset).items():
        # overlay 在每个完整小格中取值，把这个站区其他路堤上的增量一同保留。
        old = plan["surfaces"].setdefault(k, dict(divisions=grid.d, cells={}))
        assert not {str(c) for c in data["cells"]}.intersection({str(c) for c in old["cells"]})
        old["cells"].update({str(c): v for c, v in data["cells"].items()})


def footpaths(site, no):
    if no not in (492, 619):
        return
    plan = next(t["stationPaving"][0] for t in site["tiles"].values() if t.get("stationPaving"))
    if no == 492:
        landing(site, plan)
        return
    # 千厮门北侧的两条匝道在上层分流。紧挨桥头的一段步道应走桥板外缘，
    # 随后从有足够净高的位置回到桥下。岔路与主步道同步移动，共用端点。
    key = next(
        k
        for k, t in site["tiles"].items()
        if len(t["r"]) > 1159 and t["r"][1158][1:4:2] == [-25.79, -69.35]
    )
    tile = site["tiles"][key]
    shift = np.array([0.85, -0.527])
    offset = {(-29.92, -76.7): 1.9, (-25.79, -69.35): 2.32, (-21.44, -62.17): 2.65}
    walks = {}
    for i, road in enumerate(tile["r"]):
        start, end = tuple(road[1:4:2]), tuple(road[4:7:2])
        if start not in offset and end not in offset:
            continue
        assert road[7] == 0
        a = np.array(start) + shift * offset.get(start, 0.0)
        b = np.array(end) + shift * offset.get(end, 0.0)
        walks[i] = np.r_[a, b].round(4).tolist()
    plan["walks"] = {key: walks}


def court_entries(site):
    """便道最后一段斜接沁园的上层庭院。端线沿顶板边缘切齐，防止板角盖过坡面。"""
    for tile in site["tiles"].values():
        for court, landing, tangent in landings(tile):
            for road in tile["stationDecks"]:
                centers = np.asarray(road["points"]).reshape(-1, 5)[:, [0, 2]] * 0.01
                if np.linalg.norm(centers[-1] - landing) > 0.012:
                    continue
                v = centers[-1] - centers[-2]
                transverse = v[[1, 0]] * [-1.0, 1.0] / np.linalg.norm(v)
                road.setdefault("transitions", {})[len(centers) - 1] = gate_profile(
                    landing, tangent, court["top"], transverse, road["width"] * 0.5
                )
                break
            else:
                raise ValueError("沁园上层便道未接入")
