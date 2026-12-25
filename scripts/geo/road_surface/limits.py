"""有向高差约束。按优先级依次收缩可行高度区间，无法容纳的要求不破坏已有路桥净空。"""
import numpy as np
from numba import njit


@njit(cache=True)
def spread(source, target, step, floor, ceiling, head, following, ends, weight,
           waiting, queued, changes, keys, values):
    """加入一条 h[target] >= h[source]+step。出现正环或越界时只需恢复这一轮触及的点。"""
    initial = floor[source]+step
    if floor[target] >= initial-1.e-8:
        return 0
    if initial > ceiling[target]+1.e-8 or source == target:
        return -1
    n = len(floor)
    start, size, count = 0, 1, 1
    waiting[0] = target
    queued[target] = True
    keys[0] = target
    values[0] = floor[target]
    changes[target] = True
    floor[target] = initial
    while size > 0:
        here = waiting[start]
        start = (start+1) % n
        size -= 1
        queued[here] = False
        arc = head[here]
        while arc >= 0:
            other = ends[arc]
            limit = floor[here]+weight[arc]
            if limit > floor[other]+1.e-8:
                if limit > ceiling[other]+1.e-8 or other == source:
                    for k in range(count):
                        floor[keys[k]] = values[k]
                        queued[keys[k]] = False
                        changes[keys[k]] = False
                    return -1
                if not changes[other]:
                    keys[count] = other
                    values[count] = floor[other]
                    count += 1
                    changes[other] = True
                floor[other] = limit
                if not queued[other]:
                    waiting[(start+size) % n] = other
                    queued[other] = True
                    size += 1
            arc = following[arc]
    for k in range(count):
        changes[keys[k]] = False
    return count


@njit(cache=True)
def fit(low, high, a, b, delta, preferred):
    """正向传播最低标高，反向传播最高标高。区间确定后再选尽量接近原地势的纵断面。"""
    n = len(low)
    head = np.full(n, -1, np.int32)
    back = head.copy()
    forward = np.empty(len(a), np.int32)
    reverse = forward.copy()
    queue = np.empty(n, np.int32)
    queued = np.zeros(n, np.bool_)
    changed = queued.copy()
    keys = np.empty(n, np.int32)
    values = np.empty(n)
    accepted = np.zeros(len(a), np.bool_)
    # 反图在负高程上计算，沿用相同的下界传播。
    inverse = -high
    inverse_top = -low
    for i in range(len(a)):
        u, v, w = a[i], b[i], delta[i]
        if low[u]+w > high[v]+1.e-8:
            continue
        count = spread(u, v, w, low, high, head, forward, b, delta, queue, queued, changed, keys, values)
        if count < 0:
            continue
        for k in range(count):
            inverse_top[keys[k]] = -low[keys[k]]
        count = spread(v, u, w, inverse, inverse_top, back, reverse, a, delta,
                       queue, queued, changed, keys, values)
        if count < 0:
            raise ValueError("道路高度约束不一致")
        for k in range(count):
            high[keys[k]] = -inverse[keys[k]]
        accepted[i] = True
        forward[i] = head[u]
        head[u] = i
        reverse[i] = back[v]
        back[v] = i

    # 同时将所有可行点向原地面靠拢，最后一轮仅沿正图传递实际需要的高差。
    queue[:] = np.arange(n)
    queued[:] = True
    y = np.minimum(high, np.maximum(low, preferred))
    start, size = 0, n
    while size:
        u = queue[start]
        start = (start+1) % n
        size -= 1
        queued[u] = False
        arc = head[u]
        while arc >= 0:
            v = b[arc]
            bound = y[u]+delta[arc]
            if y[v] < bound-1.e-8:
                y[v] = bound
                if not queued[v]:
                    queue[(start+size) % n] = v
                    size += 1
                    queued[v] = True
            arc = forward[arc]
    return y, high, accepted


class Limits:
    def __init__(self, lo, hi):
        self.lo = lo
        self.hi = hi
        self.a = []
        self.b = []
        self.delta = []
        self.labels = []

    def add(self, a, b, delta, label, symmetric=False):
        a, b = np.asarray(a), np.asarray(b)
        steps = np.broadcast_to(np.asarray(delta, float), a.shape)
        self.a.append(a)
        self.b.append(b)
        self.delta.append(steps)
        self.labels.append(label)
        if symmetric:
            self.add(b, a, steps, label)

    def evaluate(self, preferred):
        a = np.concatenate(self.a).astype(np.int32)
        b = np.concatenate(self.b).astype(np.int32)
        weights = np.concatenate(self.delta)
        y, upper, accepted = fit(self.lo.copy(), self.hi.copy(), a, b, weights, preferred)
        assert np.all(y >= self.lo-1.e-6) and np.all(y <= upper+1.e-6)
        gap = y[a]+weights-y[b]
        assert gap[accepted].max(initial=0.) < 1.e-6
        counts = {}
        start = 0
        for key, rows in zip(self.labels, self.a):
            short = gap[start:start+len(rows)]
            count = counts.setdefault(key, [0, 0, 0.])
            count[0] += len(rows)
            count[1] += int((short > .002).sum())
            count[2] = max(count[2], round(float(short.max(initial=0)), 3))
            start += len(rows)
        return y, counts
