"""检查整段嵌轨铺装和实体桥板。弯道按四条钢轨各自的真实折线量取缺口及错台。"""

import numpy as np
from continuity import continuous


def tram_lines(site, mesh, drawing):
    arms = next(t["stationTrams"] for t in site["tiles"].values() if t.get("stationTrams"))
    owner = []
    local = []
    xyz = []
    for arm in arms:
        layout = next(a for a in mesh["tracks"] if a["line"] == arm["line"])
        track = np.asarray(layout["rows"])
        axis = np.asarray([r[:4] for r in arm["rows"]])
        for offset in (-2.968, -1.532, 1.532, 2.968):
            xy = axis[:, :2] + axis[:, 2:] * offset
            route = np.column_stack([xy[:, 0], track[:, 1], xy[:, 1]])
            owner.extend([len(xyz)] * (len(route) - 1))
            local.extend(range(len(route) - 1))
            xyz.append(np.stack([route[:-1], route[1:]], axis=1))
    return continuous(
        np.vstack(xyz), np.asarray(owner), np.asarray(local), drawing, drawing.index, max_grade=0.08
    )
