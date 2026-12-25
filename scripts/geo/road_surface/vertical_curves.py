"""用实铺路面的高程拟合竖曲线和路口横坡。在全部交叠约束下改变 Y，保留平面线形。"""

import clarabel as cl
import numpy as np
from scipy import sparse
from scipy.spatial import cKDTree
import shapely as sh

from finish_grade import contact_weights, gradients
from end_grades import approaches
from profile_fit import ties
from rendered import intersect, rails
from riverside_grade import passages
from streets import cross, norm
from surfaces import face_pairs, Paving


def center_samples(net, mesh, paving, *, aligned=False):
    """以重心坐标表示每个中线点所在的沥青面。合流口的旧折点本身已不控制路面。"""
    n = len(net.y)
    size = n + len(mesh.y)
    covered = np.zeros(size, dtype=bool)
    covered[paving.nodes.ravel()] = True
    needed = np.flatnonzero(~covered[:n] & net.enabled[net.owner])
    tree = paving.extent()
    row, face = tree.query(sh.points(net.xy[needed]), predicate="dwithin", distance=0.003)
    sample = needed[row]
    segment = net.seg[np.minimum(sample, net.tail[net.owner[sample]] - 1)]
    same = mesh.component[paving.owner[face]] == mesh.component[segment]
    use = same & (paving.area[face] > 1.0e-7)
    sample, face = sample[use], face[use]
    a, b, c = paving.faces[face][:, :, [0, 2]].transpose(1, 0, 2)
    d, e, t = b - a, c - a, net.xy[sample] - a
    area = cross(d, e)
    v = cross(t, e) / area
    w = cross(d, t) / area
    weights = np.column_stack([1 - v - w, v, w])

    # 同一立交的两幅路可能属于一个较大的连通分区。优先内部投影，按高度区分上下层。
    separation = abs((weights * paving.faces[face, :, 1]).sum(axis=1) - net.y[sample])
    score = separation + np.maximum(0, -weights.min(axis=1)) * 500.0
    best = np.full(n, np.inf)
    np.minimum.at(best, sample, score)
    # 第一轮的高度仍来自旧折线，跨层采样需要校验高度差。接缝已经对齐后，
    # 不能再用旧标高筛掉跨路口的真实路面，例如机场南路外侧的合流点。
    valid = np.flatnonzero((score == best[sample]) & (aligned | (separation < 3.6)))
    idx, take = np.unique(sample[valid], return_index=True)
    ref = valid[take]
    direct = np.ones(n, bool)
    direct[idx] = False
    first = np.flatnonzero(direct)
    table = sparse.coo_matrix(
        (
            np.r_[np.ones(len(first)), weights[ref].ravel()],
            (np.r_[first, np.repeat(idx, 3)], np.r_[first, paving.nodes[face[ref]].ravel()]),
        ),
        shape=(n, size),
    ).tocsr()
    table.eliminate_zeros()
    return covered, table


def movement(net, mesh, base, *, refine=False):
    """局部平顺留给每个顶点的上下余量。新路床在拟合后重建，轨面标高不动。"""
    n = len(net.y)
    lower = np.clip(np.r_[net.lower, mesh.y - 1.9] - base, -2.25, 0.0)
    upper = np.clip(np.r_[net.upper, mesh.ceiling] - base, 0.0, 2.25)

    # 桥下有列车经过的主跨、独立门架和跨河结构沿用固定标高。外侧引桥的普通墩
    # 从原柱脚接到新梁底，在远离交点的位置逐渐放开小范围的调整量。
    for key in sorted(net.spans):
        deck = net.girders[str(key)]
        if net.roads[key].get("waterBridge") or (deck.get("portals") and not refine):
            continue
        row = np.arange(net.head[key], net.tail[key] + 1)
        inside = (net.m[row] >= deck["from"] - 7.0) & (net.m[row] <= deck["to"] + 7.0)
        approach = inside & (np.abs(net.m[row] - deck["at"]) >= 28)
        for pier in deck.get("portals", ()):
            approach &= np.abs(net.m[row] - pier[0]) > 28
        allowed = row[approach]
        room = np.clip((net.exposed[allowed] - 25) * 0.052, 0.0, 0.86)
        lower[allowed] = np.minimum(lower[allowed], -room)
        upper[allowed] = np.maximum(upper[allowed], room)

    distance, nearest = net.rail_tree.query(mesh.xz)
    gap = np.r_[net.exposed, distance]
    level = net.rails[np.r_[net.nearest, nearest], 1]
    under = base < level
    height = base - level
    close = gap < 26
    below = close & under
    above = close & ~under
    upper[below] = np.minimum(upper[below], np.clip(-height[below] - 8.42, 0, 0.62))
    reserve = (
        np.clip(height[above] - 9.12, 0, 1.24) if refine else np.clip(height[above] - 9.62, 0, 0.72)
    )
    lower[above] = np.maximum(lower[above], -reserve)

    # 路堑可继续下切，固定支座不能随之下移。下层道路和上跨公路之间的净高
    # 还要在真实重合区域逐点约束，不能单独压低上层或抬高下层。
    adjust = np.r_[(net.upper - net.lower > 0.04) & ~net.bridge, np.ones(len(mesh.y), bool)]
    adjust &= under | (gap > 25)
    lower[adjust] = np.minimum(lower[adjust], -1.44)
    extra = (net.upper - net.lower > 0.04) & net.bridge & (net.exposed > 25)
    lower[:n][extra] = np.minimum(lower[:n][extra], -2.2)

    if refine:
        approach_room(net, height[:n], lower[:n], upper[:n])

    filename = net.survey / (net.line + ".tunnels")
    if filename.exists() and filename.stat().st_size:
        tube = np.fromfile(filename, "<f8").reshape(-1, 8)
        offset, row = cKDTree(tube[:, [0, 2]]).query(np.vstack([net.xy, mesh.xz]))
        high = tube[row, 1] < base
        above = high & (offset < 16)
        below = ~high & (offset < 16)
        if refine:
            floor = base[above] - tube[row[above], 1] - 7.71
            ceiling = tube[row[below], 1] - base[below] - 7.43
            lower[above] = np.maximum(lower[above], -np.clip(floor, 0.0, 2.2))
            upper[below] = np.minimum(upper[below], np.clip(ceiling, 0.0, 0.42))
        else:
            lower[above] = 0.0
            upper[below] = 0.0
    return lower, upper


def approach_room(net, height, lower, upper):
    """平面投影不交叠的并行匝道可以过坡。公铁合建桥只微调离开承轨结构的接坡。"""
    if len(net.avenue):
        return
    track_width = net.rails[net.nearest, 3]
    adjacent = (net.exposed > net.half + track_width + 0.24) & (net.exposed < 20.0)
    adjacent &= (abs(height) < 5.5) & (net.upper - net.lower > 0.04)
    lower[adjacent] = np.minimum(lower[adjacent], -0.81)
    upper[adjacent] = np.maximum(upper[adjacent], 2.9)
    if net.line == "cq6":
        # 804790927 在出梁后的两个断面接入上行匝道。下层轨道和最近的承台不动。
        assert net.roads[2795]["name"] == "东水门大桥"
        first = net.head[2795]
        assert np.allclose(net.xy[first + 147], [-5486.79, -7811.99], atol=0.06, rtol=0.0)
        upper[first + 146 : first + 148] = [0.32, 0.81]
    if net.line == "cq10":
        # 滨江路西南段距离单轨已逾百米。只收平站房保护范围外缘的局部拱起。
        assert net.roads[1953]["name"] == "嘉陵江滨江路"
        target = net.head[1953] + np.arange(155, 162)
        assert np.all(net.exposed[target] > 100.0)
        lower[target] = -0.32


def bridge_transitions(net, active, lower, upper):
    """在主梁和支点之间的短接坡上允许厘米级的起伏调整。不能改变桥头共点或主跨标高。"""
    # 依次为道路、名称、起止断面、首点坐标和调整余量。坐标用于拒绝改版后失效的索引。
    # 这几段是先前整体锁定的变宽段和公铁桥引道。车辆和支座均随最终路面重新定位。
    sites = {
        "cq2": [
            (1944, "李子坝正街", 270, 272, (-3200.30, -358.49), 0.36),
            (1651, "鱼洞长江大桥", 2, 11, (-6904.78, 18461.00), 0.33),
            (1650, "鱼洞长江大桥", 358, 375, (-6925.20, 18160.52), 0.29),
            (1650, "鱼洞长江大桥", 400, 415, (-6922.70, 18378.48), 0.30),
            (370, "黄花园大桥", 205, 206, (-837.93, -958.20), 0.24),
        ],
        # 菜园坝长江大桥北岸的分流匝道，OSM 825341815。
        "cq3": [(1420, "", 65, 73, (4173.25, -18980.10), 0.34)],
        "cq4": [(1088, "渝航大道", 46, 57, (-22068.42, 16946.49), 0.29)],
    }
    for key, name, first, last, start, allowance in sites.get(net.line, []):
        indices = net.head[key] + np.arange(first, last + 1)
        if (
            net.roads[key]["name"] != name
            or indices[-1] >= net.tail[key]
            or not np.allclose(net.xy[indices[0]], start, rtol=0.0, atol=0.02)
            or net.deck_levels[indices].any()
        ):
            raise ValueError(f"{net.line} 道路 {key} 的接坡或固定梁已变动")
        lower[indices] = -allowance
        upper[indices] = allowance
        active[indices] = True


def tram_margins(net, paving, base, active, lower, upper, nearest, row):
    """用双向轨槽、嵌轨路面、接街坡和人行道的真实交叠区约束调整量。"""
    track, records = rails(net.survey / (net.line + ".corridor"))
    rows, patch, _, low, high = intersect(track, paving)
    editable = nearest < 22
    under = editable & (base - net.avenue[row, 1] < -3.98)
    lower[under] = np.minimum(lower[under], -0.48)
    upper[under] = np.maximum(upper[under], 0.39)
    upper[editable] = np.minimum(upper[editable], 0.39)
    lower[editable] = np.maximum(lower[editable], -0.54)
    caps = np.array([0.0, 0.0, 0.094, 0.088, 0.034, 0.029])[records[rows, 0].astype(int)]
    below = high < 0.02
    np.minimum.at(
        upper, paving.nodes[patch[below]], np.maximum(0, -high[below] - caps[below])[:, None]
    )
    np.maximum.at(lower, paving.nodes[patch[~below]], np.minimum(0.0, 8.3 - low[~below])[:, None])
    # 保留终点街口的专门接线和侧道汇入位置。
    chain = net.avenue[row, 6]
    active[editable & ((chain < 125.0) | (chain > net.avenue[:, 6].max() - 125.0))] = False


class Adjustment:
    """只给选中的顶点分配变量。固定顶点保留在原始高差中，包括调整区的外边缘。"""

    def __init__(self, active):
        self.active = active
        self.indices = np.flatnonzero(active)
        self.label = active.cumsum() - 1
        self.size = len(self.indices)
        self.tests = []
        self.caps = []

    def matrix(self, vertices, values):
        terms = np.broadcast_to(values, vertices.shape)
        mask = self.active[vertices]
        return sparse.coo_matrix(
            (terms[mask], (np.nonzero(mask)[0], self.label[vertices[mask]])),
            shape=(len(vertices), self.size),
        ).tocsr()

    def restrict(self, field, current, bounds, symmetric=True):
        """现状已受固定结构限制时，以不得继续恶化为硬约束，另在目标函数中要求改善。"""
        if not field.shape[0]:
            return
        self.tests.append(field)
        self.caps.append(np.maximum(0, bounds - current))
        if symmetric:
            self.tests.append(-field)
            self.caps.append(np.maximum(0, bounds + current))

    def solve(self, lower, upper, shape, linear, excess, threshold, penalty):
        """二次规划优先减小相邻坡差。超出道路等级目标的斜率另加平方罚项。"""
        size = len(threshold)
        cost = sparse.triu(
            sparse.block_diag((sparse.eye(self.size) + shape.T @ shape, sparse.diags(penalty))),
            format="csc",
        )
        target = np.r_[linear, np.zeros(size)]
        slopes = sparse.hstack([excess, -sparse.eye(size)])
        rules = sparse.vstack(self.tests, format="csr")
        rules.eliminate_zeros()
        slack = np.concatenate(self.caps)
        identity = sparse.eye(self.size, format="csr")
        top = upper[self.indices]
        floor = lower[self.indices]
        needed = slack < 0.00001
        settings = cl.DefaultSettings()
        settings.verbose = False
        settings.max_threads = 1
        # 一幅路几百万条候选不等式。先解已到边界的约束，再用全部不等式逐轮复核。
        for _ in range(28):
            mat = sparse.vstack([identity, -identity, rules[needed]], format="csc")
            padded = sparse.hstack([mat, sparse.csr_matrix((mat.shape[0], size))])
            constraints = sparse.vstack([padded, slopes], format="csc")
            rhs = np.r_[top, -floor, slack[needed], threshold]
            solution = solve_profile(cost, target, constraints, rhs, settings)
            delta = solution[: self.size]
            more = (rules @ delta > slack + 0.000001) & ~needed
            if not more.any():
                return delta
            needed |= more
        raise ArithmeticError("竖曲线与桥面限界没有收敛")


def solve_profile(cost, target, constraints, rhs, settings):
    """在原单位下复核每项限制。狭长三角面与缓坡的导数相差数个数量级时，逐行平衡后重算。"""
    matrix, bounds = constraints, rhs
    for scale in (None, 0.5, 1.0):
        if scale is not None:
            # 每行和对应右端同乘正数，保持坡度、净高及固定支座的可行域不变。
            peak = abs(constraints).max(axis=1).toarray().ravel()
            factors = np.clip(peak, 1.0e-7, 1.0e6) ** -scale
            matrix = (sparse.diags(factors) @ constraints).tocsc()
            bounds = factors * rhs
        solver = cl.DefaultSolver(
            cost, target, matrix, bounds, [cl.NonnegativeConeT(len(rhs))], settings
        )
        answer = solver.solve()
        solution = np.asarray(answer.x)
        error = np.max(constraints @ solution - rhs)
        if str(answer.status) in ("Solved", "AlmostSolved") and error <= 1.0e-6:
            return solution
    raise ValueError(f"竖曲线求解失败 {answer.status}，最大超限 {error:.6g}")


def protect_decks(problem, paving, base):
    """用上下两层铺装面相交多边形的顶点控制最小净高。"""
    i, j, _, low, high = face_pairs(paving)
    spacing = np.maximum(low, -high)
    faces = paving.nodes
    near = np.any(problem.active[faces], axis=1)
    pairs = (spacing > 1.8) & (spacing < 10) & (near[i] | near[j])
    below = np.where(low[pairs] > 0, j[pairs], i[pairs])
    above = np.where(low[pairs] > 0, i[pairs], j[pairs])
    if not len(below):
        return
    coeff, which = contact_weights(paving.faces, below, above)
    owner = np.column_stack([faces[below], faces[above]])[which]
    problem.restrict(problem.matrix(owner, coeff), (base[owner] * coeff).sum(axis=1), -5.51, False)


def relax(net, ends, mesh, *, refine=False):
    """平顺短折角与陡坡，同时约束车行纵向、路口横向、面内最大坡度和层间净空。"""
    paving = Paving(net, mesh)
    base = np.r_[net.y, mesh.y]
    faces = paving.nodes
    n = len(net.y)
    covered, levels = center_samples(net, mesh, paving, aligned=refine)
    start = net.start
    run = net.len
    # 依次为支路、普通道路、架空引道、干路。每项均为模型拟合目标。
    priority = np.where(
        net.rank[start] >= 3,
        3,
        np.where(net.bridge[start], 2, np.where(net.rank[start] >= 2, 1, 0)),
    )
    grade = (
        (levels[start + 1] - levels[start]).multiply((1.0 / np.maximum(0.05, run))[:, None]).tocsr()
    )
    interior = np.flatnonzero((start[1:] == start[:-1] + 1) & (run[1:] > 0.19) & (run[:-1] > 0.19))
    first, second, sign = approaches(net, mesh)
    curve_start = np.r_[interior, first]
    curve_end = np.r_[interior + 1, second]
    weight = np.r_[-np.ones(len(interior)), sign]
    curve = grade[curve_start] + grade[curve_end].multiply(weight[:, None])
    curve_class = np.maximum(priority[curve_start], priority[curve_end])
    rise = grade @ base
    bend = curve @ base
    threshold = np.array([0.145, 0.112, 0.10, 0.079])[priority]
    corner = np.array([0.089, 0.066, 0.059, 0.046])[curve_class]
    steep = abs(rise) > (0.168 if refine else threshold)
    sharp = np.flatnonzero(abs(bend) > (0.091 if refine else corner))
    steep[curve_start[sharp]] = steep[curve_end[sharp]] = True
    dx, dz = gradients(paving)
    axis = net.dir[paving.owner]
    across = axis[:, 1:] * dx - axis[:, :1] * dz
    transverse = (across * base[faces]).sum(axis=1)
    broad = net.half[start[paving.owner]] > 3.0
    side = (paving.area > 0.16) & (abs(transverse) > np.where(broad, 0.061, 0.095))
    active = np.zeros(len(base), bool)
    if not refine:
        active[faces[side].ravel()] = True
    # 每条道路按自己的里程向前后过渡。不能从上一条路的末端平滑到下一条路的起点。
    pick = np.zeros(n, bool)
    pick[start[steep]] = pick[start[steep] + 1] = True
    for _ in range(18 if refine else 14):
        pick |= pick[net.left] | pick[net.right]
    active[levels[pick].indices] = True
    for _ in range(4 if refine else 2):
        active[faces[np.any(active[faces], axis=1)].ravel()] = True

    lower, upper = movement(net, mesh, base, refine=refine)
    active[:n] &= ~net.fixed & ~net.deck_levels
    if refine:
        bridge_transitions(net, active, lower, upper)
    special = passages(net)
    if len(special):
        ids = np.unique(np.r_[start[special], start[special] + 1])
        if refine:
            ids = ids[net.fixed[ids]]
        active[levels[ids].indices] = False
    if len(net.avenue):
        distance, nearest = cKDTree(net.avenue[:, [0, 2]]).query(np.vstack([net.xy, mesh.xz]))
        if refine:
            tram_margins(net, paving, base, active, lower, upper, distance, nearest)
        else:
            active[distance < 22] = False
    active &= covered & (upper - lower > 0.002)
    problem = Adjustment(active)
    if not problem.size:
        return dict(vertices=0, changed=0)

    # 回车弧经过重新剖分，中心线控制点有时不再属于铺装的真实顶点。
    # 用实绘面的重心坐标约束路端，避免竖曲线再次把已落地的入口向上抬。
    if len(net.landings):
        landings = levels[net.landings]
        problem.restrict(
            landings[:, active], landings @ base, net.upper[net.landings], symmetric=False
        )

    support = grade[:, active]
    take = support.getnnz(axis=1) > 0
    axial = support[take]
    slope = rise[take]
    grades = [0.15, 0.132, 0.125, 0.104] if refine else [0.142, 0.117, 0.099, 0.085]
    problem.restrict(axial, slope, np.array(grades)[priority[take]])
    if refine and len(special):
        fixed_slope = np.isin(np.flatnonzero(take), special)
        problem.restrict(axial[fixed_slope], slope[fixed_slope], 0.0682)
    connected = curve[:, active]
    touched = connected.getnnz(axis=1) > 0
    flex = connected[touched]
    change = bend[touched]
    transitions = [0.078, 0.072, 0.064, 0.057] if refine else [0.071, 0.058, 0.048, 0.036]
    problem.restrict(flex, change, np.array(transitions)[curve_class[touched]])
    a, b, d = ties(net, ends)
    joins = levels[a] - levels[b]
    pair = joins[:, active]
    match = pair.getnnz(axis=1) > 0
    problem.restrict(pair[match], (joins @ base)[match], d[match] * 0.119 + 0.001)

    use = np.flatnonzero(active[faces].any(axis=1) & (paving.area > 1e-6))
    sx, sz = dx[use], dz[use]
    y = base[faces[use]]
    for theta in np.linspace(0, np.pi, 8, endpoint=False):
        coeff = np.cos(theta) * sx + np.sin(theta) * sz
        field = problem.matrix(faces[use], coeff)
        problem.restrict(field, (y * coeff).sum(axis=1), 0.178)
    crossing = use[(use >= paving.plain) & (paving.area[use] > 0.025)]
    lateral = problem.matrix(faces[crossing], across[crossing])
    angle = transverse[crossing]
    importance = priority[paving.owner[crossing]]
    influence = np.clip(paving.area[crossing] / 6.0, 0.035, 1.0)
    tilt = np.array([2.5, 4.0, 7.0, 16.0])[importance] * influence
    problem.restrict(lateral, angle, np.where(broad[crossing], 0.084, 0.123))
    protect_decks(problem, paving, base)

    # 沿三角网的各边限制相邻抬升量之差，避免接线相邻面出现孤立高点。
    verts = paving.faces[use][:, :, [0, 2]]
    length = norm((verts - np.roll(verts, -1, axis=1)).reshape(-1, 2))
    knots = faces[use]
    edges = np.stack((knots, np.roll(knots, -1, axis=1)), axis=2).reshape(-1, 2)
    reserve = (
        problem.matrix(edges, [1.0, -1.0])
        .multiply((1.0 / np.clip(length, 1.0, 9.0))[:, None])
        .tocsr()
    )
    linear = np.array([2, 4, 8, 11])[priority[take]]
    tension = np.array([402.0, 940.0, 1720.0, 2710.0])[curve_class[touched]]
    shape = sparse.vstack(
        [
            lateral.multiply(np.sqrt(tilt)[:, None]),
            axial.multiply(np.sqrt(linear)[:, None]),
            flex.multiply(np.sqrt(tension)[:, None]),
            reserve * (1.15 if refine else 1.35),
        ],
        format="csr",
    )
    gradient = lateral.T @ (tilt * angle) + axial.T @ (linear * slope) + flex.T @ (tension * change)

    targets = np.array([0.129, 0.105, 0.093, 0.076])[priority[take]]
    penalty = np.array([4000.0, 7300.0, 15500.0, 36000.0])[priority[take]]
    selected = (abs(slope) > targets - 0.004) & (run[take] > 0.18)
    longitudinal = axial[selected].multiply(np.sign(slope[selected])[:, None])
    targets2 = np.where(broad[crossing], 0.054, 0.084)
    select2 = abs(angle) > targets2 - 0.003
    crossfall = lateral[select2].multiply(np.sign(angle[select2])[:, None])
    penalty2 = np.array([90.0, 240.0, 680.0, 1250.0])[importance] * influence
    # 第一轮限制坡度。在同层路口全部对齐后，对仍突变的短坡追加局部竖曲线约束。
    excess = sparse.vstack([longitudinal, crossfall], format="csr")
    cap = np.r_[targets[selected] - abs(slope[selected]), targets2[select2] - abs(angle[select2])]
    weights = np.r_[penalty[selected], penalty2[select2]]
    if refine:
        kink = abs(change) > 0.064
        extra = flex[kink].multiply(np.sign(change[kink])[:, None])
        excess = sparse.vstack([excess, extra], format="csr")
        cap = np.r_[cap, 0.072 - abs(change[kink])]
        weights = np.r_[weights, np.full(np.sum(kink), 550000.0)]
    delta = problem.solve(lower, upper, shape, gradient, excess, cap, weights)
    base[problem.indices] += delta
    net.y = np.round(base[:n], 3)
    # 原折线在合流口处只作行车参考。将这些点也带到实际表面，再由接头程序校准。
    internal = np.flatnonzero(~covered[:n])
    net.y[internal] = np.round((levels @ base)[internal], 3)
    mesh.y = np.round(base[n:], 3)
    mesh.y[mesh.locked] = net.y[mesh.ends[mesh.locked]]
    return dict(vertices=problem.size, changed=int((abs(delta) > 0.001).sum()))
