"""黑石礁至海事大学。正向左侧是西尖山及书香一街一侧，黄浦路在另一侧。
沿线实拍定位狭窄的坡脚和通道，高度由两套 30 米高程和局部断面估算。
"""
import numpy as np
from survey import smooth

# 兴工街起算的米数、墙顶、后侧支路、第一排住宅地坪相对轨面高度（米）。
# 书香街、人行天桥和过轨通道之间均保留开口。分段内插，不能将整片街区统一抬高。
PROFILES = np.array([
    [6858, 0, 0, 0], [6887, .85, 4.8, 8.1], [6930, 1.5, 6.4, 9.1],
    [6962, 3.9, 6.3, 9.0], [7004, 4.9, 5.8, 7.7], [7048, 4.6, 5.1, 6.4],
    [7092, 3.9, 4.1, 5.6], [7116, 3.4, 3.7, 4.8], [7143, 1.9, 2.2, 3.7],
    [7159, 0, 0, 0], [7196, 0, 0, 0], [7226, 1.3, 1.6, 1.7],
    [7265, 2.6, 2.8, 2.9], [7304, 2.2, 2.6, 2.9], [7335, 1.6, 1.9, 2.1],
    [7351, 0, 0, 0], [7368, 0, 0, 0], [7391, 0, 2.6, 3.8],
    [7408, 0, 4.4, 5.4], [7425, 2.9, 5.5, 6.6], [7452, 3.6, 6.1, 7.3],
    [7496, 3.3, 5.9, 6.8], [7525, 2.9, 5.1, 6.2], [7554, 2.55, 4.5, 5.4],
    [7598, 2.35, 3.8, 4.25], [7630, 2.05, 3.5, 3.9], [7677, 1.7, 2.85, 3.2],
    [7716, 1.4, 2.1, 2.4], [7751, 1.1, 1.45, 1.8], [7785, .45, .6, .9],
    [7801, 0, 0, 0],
])


def section(meter):
    return [np.interp(meter, PROFILES[:, 0], row, left=0, right=0) for row in PROFILES.T[1:]]


def wall_distance(meter):
    # 站台范围比区间宽，挡墙沿站台末端退后。每侧轨旁还要保留步道和护栏。
    # 站台外侧需加上原有安全区及一个净空栅格的对角余量，过端头后再贴近轨道。
    return 9.55 + 2.98 * smooth((meter-7385)/15) * smooth((7484-meter)/36)


def ground(meter, side, height, existing, target):
    wall, road, plot = section(meter)
    toe = wall_distance(meter)
    # 墙前的草带接轨旁，背后经土坡到支路和第一排住宅。保留山上第二排及更远处的自然起伏。
    bank = wall * smooth((side - toe - .8) / 2.9)
    street = height + bank + (road - wall) * smooth((side - toe - 3.6) / 4.1)
    plateau = street + (plot - road) * smooth((side - 24) / 8.5)
    # 不将坡顶向下切回到旧路基，也不把站前人行天桥两座梯口填上。
    stairs = smooth((abs(meter-7392) - 17.8) / 9.5) + smooth((side-17.5)/4.3)
    weight = (smooth((side-toe)/2.75) * smooth((86-side)/34)
              * smooth(road/.7) * np.minimum(1, stairs))
    plateau = np.maximum(plateau, existing)
    return target * (1-weight) + plateau * weight


def raise_lanes(axis, roads):
    """支路 446 对应 OSM 33176495，保留与书香街相接的低端和接入住宅的两条小路。
    轨道、黄浦路、天桥下通道以及行车路径的横向位置不变。"""
    assert roads[446]["name"] == "书香一街" and roads[1802]["name"] == "书香街"
    result = []
    for number in [446, 173, 165, 160, 153, 663, 680, 687]:
        road = roads[number]
        assert not road["bridge"] and road["rank"] <= 1 and not road.get("transitions")
        rows = np.array(road["points"]).reshape(-1, 5)
        points = rows[:, [0, 2]] * .01 + axis.offset
        meter, side, height, _, _ = axis.locate(points)
        _, street, plot = section(meter)
        old = rows[:, 1] * .01
        top = height + street + (plot - street) * smooth((side - 24) / 14)
        # 原书香一街西端和海洋大学小路相接，南侧支路接第二排住宅。
        if number in (160, 165, 153, 687):
            top -= .52 * smooth((side - 46) / 15)
        if number == 680:
            top = np.interp(meter, [7060, 7087, 7114, 7140, 7178, 7206, 7225],
                            [34.1, 32.7, 32.4, 31.7, 30.5, 30, 29.8])
        if number == 687:
            top = np.interp(side, [19, 40, 65], [32.34, 33.2, 34.6])
        weight = smooth((88 - side) / 26) * smooth((7799 - meter)/42)
        if number in (446, 173, 165, 160, 153, 663):
            weight *= smooth((meter - 7365)/11)
        new = old + np.maximum(0, top + .12 - old) * weight
        if number in (680, 687):
            new = np.maximum(old, top)
        # 不能把相邻既有道路没有移动的端头一起抬升。
        if number in (160, 153, 663, 680):
            if number != 663:
                new[0] = old[0]
            if number != 680:
                new[-1] = old[-1]
        grade = rows[:, 3] * .01 * (.148 if road["rank"] else .153)
        new = np.minimum.accumulate(new - grade) + grade
        new = np.minimum.accumulate((new + grade)[::-1])[::-1] - grade
        rows[:, 1] = np.rint(np.maximum(new, old)*100).astype(int)
        road["points"] = rows.ravel().tolist()
        result.append((number, round(float(np.max(rows[:, 1]*.01 - old)), 2)))
    # 住宅后街有一条向南上行的支路，接点在第 160 条道路的第 4 个断面。
    link = np.array(roads[175]["points"]).reshape(-1, 5)
    step = roads[160]["points"][16] - link[0, 1]
    link[:, 1] += np.rint(step*smooth((29 - link[:, 3]*.01)/29)).astype(int)
    roads[175]["points"] = link.ravel().tolist()
    result.append((175, float(step)*.01))
    return result
