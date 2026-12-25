"""对补齐的山路同时预留挖方和填方，避免将最高点的高程单向传递到谷底。"""

from pathlib import Path

import numpy as np

from survey import read


def upper_envelope(levels, budget):
    """经过各个采样点上方，且坡度受限的最低纵断面。"""
    front = np.maximum.accumulate(levels + budget) - budget
    back = np.maximum.accumulate((levels - budget)[::-1])[::-1] + budget
    return np.maximum(front, back)


def bounds(distance, reference, grade):
    budget = distance * grade
    return upper_envelope(reference, budget), -upper_envelope(-reference, budget)


def hill_profile(distance, terrain, base, grade):
    """在山脊与谷底两个方向分别计算纵坡限制，用同一段里程分摊挖填高差。"""
    reference = terrain + 0.26
    above, below = bounds(distance, reference, grade)
    # 只有原图单向抬高已形成高路堤时才放开山脊开挖。以相邻路床渐变接回原路。
    influence = upper_envelope(base - reference - 3.2, distance * 0.062)
    weight = np.clip(influence / 3.5, 0.0, 1.0)
    proposed = np.minimum(base, (above + below) * 0.5)
    return base + weight * (proposed - base)


def linked_rows(section):
    """串联同一原图道路被裁开的多段，避免在中间的接头重新取坡。"""
    following = {first: second for first, second, _ in section["links"]}
    if len(following) != len(section["links"]) or len(set(following.values())) != len(following):
        raise ValueError("同一张图的道路断口不能分叉")
    covered = set()
    for row in sorted(set(following) - set(following.values())):
        group = [row]
        while group[-1] in following:
            group.append(following[group[-1]])
        covered.update(group)
        yield group
    if set(following) - covered:
        raise ValueError("补图道路中存在循环接线")
    for row, *_ in [*section["pairs"], *section.get("junctions", [])]:
        if row not in covered:
            yield [row]
            covered.add(row)


def hill_sections(net):
    """使用完整道路的连续里程，接缝两侧的两个原图点会得到相同的里程值。"""
    section = read(Path(__file__).with_name("fringe-routes.json"))[net.line]
    for rows in linked_rows(section):
        for a, b in zip(rows, rows[1:]):
            if not np.array_equal(net.xy[net.tail[a]], net.xy[net.head[b]]):
                raise ValueError(f"{net.line} 道路 {a} 至 {b} 未按原图补齐")
        nodes = np.concatenate([np.arange(net.head[r], net.tail[r] + 1) for r in rows])
        if np.any(net.bridge[nodes] | net.fixed[nodes] | net.deck_levels[nodes]):
            raise ValueError("补图山路不应包含有固定标高的桥梁或匝道")
        ground = net.ground.heights(net.xy[nodes])
        if not np.isfinite(ground).all():
            raise ValueError("山路挖填断面没有对应地表")
        distance = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(net.xy[nodes], axis=0), axis=1))]
        rank = int(net.rank[nodes[0]])
        yield rows, nodes, distance, ground, rank


def balance_hills(net):
    """在路口分层之前计算山路的起始标高。底图、轨道、建筑和原有桥梁均保持不动。"""
    changed = []
    for rows, nodes, distance, ground, rank in hill_sections(net):
        if np.max(net.slack[nodes]) < 2:
            continue
        original = net.base[nodes]
        grade = 0.078 if rank >= 3 else 0.105 if rank == 2 else 0.129
        fit = hill_profile(distance, ground, original, grade)
        # 近轨段交由车站、桥台及轨道净空控制，沿公路里程收窄调整幅度。
        allowance = np.clip((net.exposed[nodes] - 95.0) / 170, 0.0, 1.0)
        delta = np.round((fit - original) * allowance, 3)
        if not np.any(delta):
            continue
        net.y[nodes] += delta
        net.base[nodes] = net.y[nodes]
        net.slack[nodes] += delta
        changed.append(
            dict(
                rows=rows,
                points=int(np.count_nonzero(delta)),
                before=round(float(np.max(original - ground)), 3),
                fill=round(float(np.max(net.y[nodes] - ground)), 3),
                cut=round(float(np.max(ground - net.y[nodes], initial=0.0)), 3),
            )
        )
    return changed


def terrain_controls(net):
    """对离轨较远的长坡设置填高目标。立交、站房、轨道和真实接线的安全约束优先。"""
    indices = []
    ceilings = []
    targets = []
    for _, nodes, distance, ground, rank in hill_sections(net):
        reference = ground + 0.26
        # 陡坡区段允许山地小路较干道多爬升一些，避免将平缓主路的纵坡强加到支路上。
        grade = (0.147, 0.142, 0.113, 0.083)[min(rank, 3)]
        above, below = bounds(distance, reference, grade)
        goal = (above + below) * 0.5
        select = (net.exposed[nodes] > 330) & (
            (above - below > 4.0) | (net.base[nodes] - ground > 4.0)
        )
        indices.append(nodes[select])
        ceilings.append(np.maximum(reference[select] + 2.4, goal[select] + 0.55))
        targets.append(goal[select])
    if not indices:
        return np.empty(0, int), np.empty(0), np.empty(0)
    return np.concatenate(indices), np.concatenate(ceilings), np.concatenate(targets)
