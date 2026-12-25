"""不等距取样公路中心线。精确裁出每一块三角形覆盖的里程区间，寻找缺面和台阶。"""
import numpy as np
import shapely as sh
from numba import njit

from streets import norm


@njit(cache=True)
def clips(positions, faces, road, patch, tolerance=2.52):
    """用三条边的有符号重心坐标裁切。第四项是车辆所在层的标高范围。"""
    out = np.empty((len(road),4))
    for k in range(len(road)):
        p,q = positions[road[k]]
        a,b,c = faces[patch[k]]
        dx,dz = b[0]-a[0],b[2]-a[2]
        ux,uz = c[0]-a[0],c[2]-a[2]
        det = dx*uz-dz*ux
        out[k,0] = 2.
        if abs(det)<1.e-10:
            continue
        s = ((p[0]-a[0])*uz-(p[2]-a[2])*ux)/det
        t = ((p[2]-a[2])*dx-(p[0]-a[0])*dz)/det
        u = ((q[0]-a[0])*uz-(q[2]-a[2])*ux)/det
        v = ((q[2]-a[2])*dx-(q[0]-a[0])*dz)/det
        first = a[1]+(b[1]-a[1])*s+(c[1]-a[1])*t
        last = a[1]+(b[1]-a[1])*u+(c[1]-a[1])*v
        # 上跨与下穿的路面高度差大于五米。不能拿另一层路补下层缺口。
        low,high = 0.,1.
        before = (s,t,1.-s-t,tolerance+first-p[1],tolerance-first+p[1])
        after = (u,v,1.-u-v,tolerance+last-q[1],tolerance-last+q[1])
        for i in range(5):
            left,right = before[i],after[i]
            if left < -1.e-9:
                if right < -1.e-9:
                    high = -1.
                    break
                low = max(low,left/(left-right))
            elif right < -1.e-9:
                high = min(high,left/(left-right))
        if high-low<=1.e-9:
            continue
        out[k,0] = low
        out[k,1] = high
        out[k,2] = first+low*(last-first)
        out[k,3] = first+high*(last-first)
    return out


@njit(cache=True)
def sweep(parts, ordered, length):
    # 每行输出首尾路面标高，最大缺口、最大高度突变和沿车道最陡的一小段。
    table = np.zeros((len(length),5))
    table[:,:2] = np.nan
    table[:,2] = length
    current = -1
    stop = 0.
    for k in range(len(parts)):
        i = ordered[k]
        lo,hi,enter,leave = parts[k]
        if i!=current:
            if current>=0:
                table[current,2] = max(table[current,2],(1.-stop)*length[current])
            current = i
            table[i,2] = lo*length[i]
            table[i,0] = enter
            stop = 0.
        if hi<=stop+1.e-9:
            continue
        if stop>0:
            meet = enter+(leave-enter)*min(1.,max(0.,(stop-lo)/(hi-lo)))
            table[i,3] = max(table[i,3],abs(meet-table[i,1]))
        table[i,1] = leave
        table[i,2] = max(table[i,2],(lo-stop)*length[i])
        run = (hi-lo)*length[i]
        if run>.03:
            table[i,4] = max(table[i,4],abs(leave-enter)/run)
        stop = hi
    if current>=0:
        table[current,2] = max(table[current,2],(1.-stop)*length[current])
    return table


def continuous(positions, owner, local, paving, tree, max_grade=.265):
    results = []
    intervals = 0
    for start in range(0,len(owner),28000):
        pair = positions[start:start+28000]
        xz = pair[:,:,[0,2]]
        length = norm(xz[:,1]-xz[:,0])
        lo = xz.min(axis=1)
        hi = xz.max(axis=1)
        i,j = tree.query(sh.box(lo[:,0],lo[:,1],hi[:,0],hi[:,1]))
        rows = clips(pair,paving.faces,i,j)
        which = np.flatnonzero(rows[:,0]<=1.)
        order = np.lexsort((rows[which,0],i[which]))
        idx = which[order]
        intervals += len(idx)
        results.append(sweep(rows[idx],i[idx],length))
    joined = np.vstack(results)
    # 不能只核对单个路段的内部。同一条道路下一段的起始标高也要接住前一段的末尾。
    ids = np.flatnonzero((owner[1:]==owner[:-1]) & (np.diff(local)==1))
    difference = abs(joined[ids,1]-joined[ids+1,0])
    joined[ids,3] = np.fmax(joined[ids,3],difference)
    missing = joined[:,2]>.006
    steps = joined[:,3]>.016
    sharp = joined[:,4]>max_grade
    samples = []
    for k in np.flatnonzero(missing|steps|sharp)[:36]:
        samples.append([int(owner[k]),int(local[k]),*np.round(joined[k,2:],5).tolist()])
    return dict(segments=len(owner),pieces=intervals,missing=int(missing.sum()),steps=int(steps.sum()),
                sharp=int(sharp.sum()),maximum=np.round(joined[:,2:].max(axis=0),6).tolist(),samples=samples)


def route_segments(net,mesh,paving,tree):
    selected = np.flatnonzero(~mesh.omitted)
    xyz = np.column_stack((net.xy[:,0],net.y,net.xy[:,1]))
    start = net.start[selected]
    return continuous(np.stack((xyz[start],xyz[start+1]),axis=1),net.sid[selected],net.local[start],paving,tree)
