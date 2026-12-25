"""对极少数窄路口或三层立交作局部线性规划。用面内梯度与真实交叠多边形，而非中心点估计。"""
import numpy as np
from numba import njit
from scipy.optimize import linprog
from scipy.sparse import coo_matrix, eye, hstack, vstack

from streets import cross,norm
from surfaces import face_pairs, overlap_one, Paving
from profile_fit import ties
from solids import bearing_room
import riverside_grade


@njit(cache=True)
def contact_weights(faces, lower, upper):
    weights = np.empty((len(lower)*6,6))
    source = np.empty(len(lower)*6, np.int32)
    count = 0
    polygon = np.empty((12,4))
    scratch = np.empty_like(polygon)
    for k in range(len(lower)):
        n = overlap_one(faces[lower[k]],faces[upper[k]],polygon,scratch)
        for j in range(n):
            for i in range(2):
                v = faces[lower[k]] if i==0 else faces[upper[k]]
                x,z = polygon[j,0]-v[0,0],polygon[j,1]-v[0,2]
                u,w = v[1,0]-v[0,0],v[1,2]-v[0,2]
                a,b = v[2,0]-v[0,0],v[2,2]-v[0,2]
                det = u*b-w*a
                fraction = (x*b-z*a)/det
                other = (u*z-w*x)/det
                sign = 1. if i==0 else -1.
                weights[count,i*3] = sign*(1.-fraction-other)
                weights[count,i*3+1] = sign*fraction
                weights[count,i*3+2] = sign*other
            source[count] = k
            count += 1
    return weights[:count],source[:count]


def gradients(paving):
    a,b,c = paving.faces[:,:,[0,2]].transpose(1,0,2)
    area = np.maximum(1.e-10,cross(b-a,c-a))[:,None]
    dx = np.stack((b[:,1]-c[:,1],c[:,1]-a[:,1],a[:,1]-b[:,1]),axis=1)/area
    dz = np.stack((c[:,0]-b[:,0],a[:,0]-c[:,0],b[:,0]-a[:,0]),axis=1)/area
    return dx,dz


def finish(net, ends, mesh):
    paving = Paving(net,mesh)
    base = np.r_[net.y,mesh.y]
    faces = paving.nodes
    n = len(net.y)
    dx,dz = gradients(paving)
    slope = np.hypot((dx*base[faces]).sum(axis=1),(dz*base[faces]).sum(axis=1))
    i,j,area,low,high = face_pairs(paving)
    layer = np.maximum(low,-high)
    valid = (layer > .1) & (area>.000001)
    below = np.where(low>0,j,i)
    above = np.where(low>0,i,j)
    p,q,distance = ties(net,ends)
    linked = distance<.085
    # 只细化依然过陡、净空不足的交叉及邻近控制点。
    errors = (slope>.216) & (paving.area > .0001)
    active = np.zeros(len(base),bool)
    overhead = bearing_room(net.survey/(net.line+".substructure"),paving,len(base))
    active[overhead>0.] = True
    active[faces[errors].ravel()] = True
    short = valid & (layer<5.455)
    active[faces[i[short]].ravel()] = True
    active[faces[j[short]].ravel()] = True
    steep = net.start[np.abs(np.diff(net.y)[net.start])>.175*net.len]
    active[steep] = active[steep+1] = True
    river = riverside_grade.controls(net, mesh, paving)
    active[river[0]] = active[river[0]+1] = True
    active[faces[river[2]].ravel()] = True
    if not active.any():
        return dict(vertices=0,slopes=0,spans=0)
    for _ in range(17):
        active[faces[np.any(active[faces],axis=1)].ravel()] = True
        touch = (active[p]|active[q]) & linked
        active[p[touch]] = active[q[touch]] = True
    which = np.flatnonzero(active)
    labels = np.cumsum(active,dtype=int)-1
    size = len(which)
    blocks = []
    remaining = []
    weights = []

    def limit(nodes,values,ceiling,penalty,paired=False):
        if not len(nodes):
            return
        values = np.broadcast_to(np.asarray(values),nodes.shape)
        parts = active[nodes]
        rows = np.broadcast_to(np.arange(len(nodes))[:,None],parts.shape)
        m = coo_matrix((values[parts],(rows[parts],labels[nodes[parts]])),shape=(len(nodes),size)).tocsr()
        m.eliminate_zeros()
        use = m.getnnz(axis=1)>0
        if not use.any():
            return
        original = (values*base[nodes]).sum(axis=1)
        w = np.broadcast_to(np.asarray(penalty),len(nodes))
        blocks.append(m[use])
        remaining.append((ceiling-original)[use])
        weights.append(w[use])
        if paired:
            blocks.append(-m[use])
            remaining.append((ceiling+original)[use])
            weights.append(w[use])

    # 八个方向共同约束每个可修改三角形的最陡边。斜坡接入平路后，横向也不能留下台阶。
    nearby = np.any(active[faces],axis=1)
    ids = np.flatnonzero(nearby & (paving.area>.0000001))
    radius = np.full(len(ids),.181)
    cost = np.minimum(1.,np.sqrt(paving.area[ids]))
    for angle in np.linspace(0,np.pi,8,endpoint=False):
        component = np.cos(angle)*dx[ids]+np.sin(angle)*dz[ids]
        limit(faces[ids],component,radius,220*cost,True)
        limit(faces[ids],component,.212,21000*np.maximum(.04,cost),True)
    # 接头与道路自身的里程同时约束，避免只把最大坡度推到邻段。
    along = net.start
    select = active[along]|active[along+1]
    row = along[select]
    rate = np.where(net.rank[row]>=3,.114,.146)
    axial = np.column_stack((row,row+1))
    limit(axial,[1.,-1.],net.len[select]*rate,450.,True)
    limit(axial,[1.,-1.],net.len[select]*.173,85000.,True)
    nodes = np.column_stack((p,q))
    edges = active[p]|active[q]
    limit(nodes[edges],[1.,-1.],.081*distance[edges],np.where(linked[edges],85000.,38.),True)
    # 高架净空按两个三角形交集的每个顶点表示为重心坐标。同时解算上下两层和接坡。
    selected = valid & (layer<11.) & (nearby[i] | nearby[j])
    lower,upper = below[selected],above[selected]
    if len(lower):
        coeff,which_face = contact_weights(paving.faces,lower,upper)
        anchors = np.column_stack((faces[lower],faces[upper]))
        limit(anchors[which_face],coeff,-5.51,2400.)
        limit(anchors[which_face],coeff,-5.36,55000.)
    # 未触及的地面和专用桥保持原样。有轨电车道和单轨净空沿用主求解的界限。
    first = np.maximum(-6.,np.r_[net.lower-net.y,np.full(len(mesh.y),-6.)])
    last = np.minimum(6.,np.r_[net.upper-net.y,mesh.ceiling-mesh.y])
    # 路床可在相邻小范围随切坡再下调，铁路上方、专用结构和桥梁控制点不允许额外开挖。
    rail = net.rails[net.nearest,1]
    under = (net.base+5.25 < rail) & ~net.bridge
    unlocked = (net.upper-net.lower>.04) & ((net.exposed>net.half+15.) | under)
    first[:n][unlocked] = np.minimum(first[:n][unlocked],-3.6)
    # 轨下贴坡转角（例如福宏大道掉头口）有时仅留了几毫米下调空间。
    # 允许非固定的地面来路局部切坡，避免在两条近乎垂直的开口间挤出陡折。
    corner = under & (net.upper>net.lower+.0001) & ~net.fixed & ~net.deck_levels
    first[:n][corner] = np.minimum(first[:n][corner],-.59)
    bounds = np.column_stack((np.minimum(0.,first[which]),np.maximum(0.,last[which])))
    # 只有横梁外端出现真实冲突时才下调该处。保留公铁合建桥的固定控制点。
    restricted = overhead[which]>0.
    fixed = np.r_[net.deck_levels | net.fixed,np.zeros(len(mesh.y),bool)]
    restricted &= ~fixed[which]
    bound = -overhead[which[restricted]]
    bounds[restricted,0] = np.minimum(bounds[restricted,0],bound-.18)
    bounds[restricted,1] = bound
    riverside_grade.constrain(net, faces, limit, dx, dz, river)
    matrix = vstack(blocks,format="csr")
    err = np.concatenate(remaining)
    penalty = np.concatenate(weights)
    # 绝对改动量加带优先级的松弛量。原本合格的街道留在可行域内。
    identity = eye(size,format="csr")
    restriction = hstack((matrix,-matrix,-eye(len(err))),format="csr")
    positive = hstack((identity,-identity,coo_matrix((size,len(err)))),format="csr")
    equations = vstack([restriction,positive,-positive],format="csr")
    rhs = np.r_[err,bounds[:,1],-bounds[:,0]]
    objective = np.r_[np.ones(size*2),penalty]
    solution = linprog(objective,A_ub=equations,b_ub=rhs,method="highs")
    if not solution.success:
        raise ArithmeticError(solution.message)
    delta = solution.x[:size]-solution.x[size:2*size]
    base[which] += delta
    net.y = np.round(base[:n],3)
    mesh.y = np.round(base[n:],3)
    mesh.y[mesh.locked] = net.y[mesh.ends[mesh.locked]]
    return dict(vertices=size,slopes=int(errors.sum()),spans=int(short.sum()),changed=int((abs(delta)>.001).sum()),
                beamVertices=int(restricted.sum()),beamShift=round(float(overhead.max()),4))
