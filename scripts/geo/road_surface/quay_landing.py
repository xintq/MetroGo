"""寸滩港接岸引桥。按实绘岸坡逐排放坡，保持桥面与沿岸地形之间的通透空间。"""

import numpy as np

from portal_mesh import strip
from rendered import ground_levels
from slope_banks import smooth
from streets import unit


def quay_landing(scene, plan, file, patches):
    approach = next((row for row in plan.get("quays", []) if row["way"] == 306023592), None)
    if not approach:
        return []
    tile = scene["tiles"][approach["tile"]]
    berth = next(entry for entry in tile["berths"] if entry["way"] == approach["pier"])
    outline = np.asarray(berth["points"])
    # 两边分别按真实轮廓插值。岸侧逐渐收窄，过首排桩前收进原地形，不堵住桥孔。
    start = outline[[36, 38]]
    end = outline[[35, 39]]
    length = np.linalg.norm((end - start)[:, [0, 2]], axis=1)
    meters = np.linspace(-9.0, 13.0, 45)
    landing = int(np.searchsorted(meters, 0.0))
    row = start[None] + (end - start)[None] * (meters[:, None] / length)[..., None]
    direction = unit((row[:, 1] - row[:, 0])[:, [0, 2]])
    span = np.linalg.norm((row[:, 1] - row[:, 0])[:, [0, 2]], axis=1)
    width = 0.49 + 0.51 * smooth((meters + 9.0) / 9.0)
    half = span * width * 0.5
    rim = half - 0.18
    shoal = smooth((meters + 7.5) / 10.5) * smooth((14.0 - meters) / 11.0)
    spread = 1.13 + shoal * 2.35
    shoulder = np.column_stack((half + spread, half + spread * 0.61, half + 0.27, rim))
    across = np.hstack((-shoulder, rim[:, None] * np.linspace(-0.75, 0.75, 7), shoulder[:, ::-1]))
    xy = row.mean(axis=1)[:, None, [0, 2]] + across[:, :, None] * direction[:, None]
    surface = ground_levels(file, scene["tiles"], xy.reshape(-1, 2), margin=4.0).reshape(
        across.shape
    )
    if not np.isfinite(surface).all():
        raise ValueError("寸滩港接岸处缺少原始地形")
    bridge = row[:, 0, 1:2] + (row[:, 1, 1:2] - row[:, 0, 1:2]) * (0.5 + across / span[:, None])
    # 共边内收 18 厘米，压顶略低于斜板。桥下端部向下收拢，末排埋入地面。
    contact = bridge - 0.075
    toe = surface - 0.38
    entrance = smooth(1.0 + meters / 6.5)
    rise = smooth((13.0 - meters) / 9.0)
    fraction = (entrance * rise)[:, None]
    height = toe + (contact - toe) * fraction
    flank = np.array([0.0, 0.34, 0.83])
    height[:, :3] = toe[:, :3] + (height[:, :3] - toe[:, :3]) * flank
    height[:, -3:] = toe[:, -3:] + (height[:, -3:] - toe[:, -3:]) * flank[::-1]
    grid = np.stack((xy[:, :, 0], height, xy[:, :, 1]), axis=2)
    ids = np.arange(height.size).reshape(height.shape)
    # 接岸面及两侧地被连续延伸。接桥压顶用砌石，外侧坡脚沿用当前地块的实景贴图。
    sides = [ids[:, :3], ids[:, -3:]]
    center = ids[:, 3:-3]
    soil = np.vstack(
        [strip(part[:-1], part[1:]) for part in sides]
        + [strip(center[:landing], center[1 : landing + 1])]
    )
    walls = np.vstack(
        [
            strip(ids[:-1, 2:4], ids[1:, 2:4]),
            strip(ids[:-1, -4:-2], ids[1:, -4:-2]),
            strip(center[landing:-1], center[landing + 1 :]),
        ]
    )
    values = np.zeros_like(grid)
    values[:, :, 0] = meters[:, None] + across * 0.58
    values[:, [0, 1, 2, -3, -2, -1], 1] = [0.13, 0.88, 0.42, 0.42, 0.88, 0.13]
    patches.append(grid.reshape(-1, 3), (soil, walls, []), values.reshape(-1, 3), [], [], None)
    return [
        dict(
            way=approach["way"],
            pier=approach["pier"],
            tile=approach["tile"],
            runs=len(meters),
            length=round(float(np.ptp(meters)), 2),
            soil=len(soil),
            walls=len(walls),
        )
    ]
