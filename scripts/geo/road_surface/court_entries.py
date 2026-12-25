"""与楼顶庭院接平的上层便道。站区和驾驶图沿同一段外墙开口。"""

import numpy as np


def landings(tile):
    for court in tile.get("courts", []):
        outline = np.asarray(court["outline"]).reshape(-1, 2)
        for entry in court["entrances"]:
            landing = np.asarray(entry)
            i = np.argmin(np.linalg.norm(outline - landing, axis=1))
            if np.linalg.norm(outline[i] - landing) > 0.004:
                raise ValueError("沁园便道与庭院交点不在外边缘")
            tangent = outline[(i + 1) % len(outline)] - outline[i - 1]
            tangent /= np.linalg.norm(tangent)
            yield court, landing, tangent


def gate_profile(landing, tangent, top, transverse, half):
    cosine = transverse @ tangent
    # 行车图南院的末段较长，斜交约 53 度。沿庭院边缘量取斜截面，
    # 使入口处垂直于行车方向的净宽仍与上桥时相同。
    if abs(cosine) < 0.58 or half / abs(cosine) > 3.38:
        raise ValueError("沁园入口与车道夹角异常")
    right = np.sign(cosine) * tangent
    return dict(
        x=landing[0],
        z=landing[1],
        y=top,
        half=half / abs(cosine),
        rightX=right[0],
        rightZ=right[1],
    )


def drive_entries(net):
    gates = {}
    for tile in net.tiles.values():
        for court, landing, tangent in landings(tile):
            ids = net.tail[net.enabled]
            matched = ids[net.bridge[ids] & (np.linalg.norm(net.xy[ids] - landing, axis=1) < 0.012)]
            if len(matched) != 1:
                raise ValueError(f"{net.line} 庭院 {court['way']} 上层便道未接入")
            node = int(matched[0])
            if abs(net.y[node] - court["top"]) > 0.001 or net.fixed[node]:
                raise ValueError(f"{net.line} 便道端点与庭院标高不符或另有接线")
            profile = gate_profile(landing, tangent, court["top"], net.normal[node], net.half[node])
            net.normal[node] = [profile["rightX"], profile["rightZ"]]
            net.half[node] = profile["half"]
            net.fixed[node] = True
            gates[node] = [int(net.owner[node]), court["way"], profile]
    return gates
