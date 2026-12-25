"""用真实铺面检查第二次分层。上下层之间施加净空时，同步约束两侧接头、纵坡和弯道内缘。"""
import numpy as np

from junction_mesh import smooth_faces
from limits import Limits
from profile_fit import ties
from streets import norm
from surfaces import face_pairs, Paving


def corners(paving, current):
    # 对三角形非共用顶点，坡度由两条平行横断面之间的垂距决定，不能用道路中心长度代替。
    a,b,c = paving.nodes.T
    i,j = np.r_[a,b,c], np.r_[b,c,a]
    xz = paving.faces[:,:,[0,2]]
    length = norm((xz-np.roll(xz,-1,axis=1)).reshape(-1,2))
    width = length.reshape(-1,3)
    across = i == j
    height = 2*paving.area
    opposite = np.r_[c,a,b]
    distance = np.tile(height,3)/np.maximum(.001,width.T.ravel())
    first = i[across]
    last = opposite[across]
    allow = distance[across]
    inner = (i!=j) & (i>=len(current))
    return np.r_[first,i[inner]],np.r_[last,j[inner]],np.r_[allow,width.T.ravel()[inner]]


def vertical(paving):
    a,b,_,low,high = face_pairs(paving)
    clearance = np.maximum(low,-high)
    take = (clearance>1.8) & (clearance<9.5)
    upper = np.where(low[take]>0, a[take], b[take])
    lower = np.where(low[take]>0, b[take], a[take])
    down = paving.nodes[lower].repeat(3,axis=1).ravel()
    top = np.tile(paving.nodes[upper],(1,3)).ravel()
    return down,top,np.repeat(clearance[take],9)


def balance(net, ends, mesh):
    paving = Paving(net,mesh)
    base = np.r_[net.y,mesh.y]
    n = len(net.y)
    lower = np.r_[np.maximum(net.y-2.65,net.lower),mesh.y-2.65]
    upper = np.r_[np.minimum(net.y+2.65,net.upper),np.minimum(mesh.y+2.65,mesh.ceiling)]
    # 毫米取整不能迫使一条已验过的专用接线再次改变标高。
    lower = np.minimum(base,lower)
    upper = np.maximum(base,upper)
    constraints = Limits(lower,upper)
    p = net.start
    step = np.abs(base[p]-base[p+1])
    constraints.add(p,p+1,-np.maximum(step,.17*net.len),"street",True)
    own,other,run = ties(net,ends)
    diff = np.abs(base[own]-base[other])
    constraints.add(own,other,-np.maximum(diff,.076*run),"connections",True)
    a,b,distance = corners(paving,net.y)
    current = np.abs(base[a]-base[b])
    constraints.add(a,b,-np.maximum(current,.223*distance),"rims",True)
    lo,hi,gap = vertical(paving)
    # 只有两个面同时倾斜时，某个尖角才可能低于剖面检查所测净空。
    # 用同一投影范围内最小值计算增量，维持其余斜交面的相对高差。
    required = base[hi]-base[lo]+5.53-gap
    constraints.add(lo,hi,np.minimum(required,base[hi]-base[lo]),"protected")
    critical = gap<5.53
    constraints.add(lo[critical],hi[critical],required[critical],"underpass")
    constraints.add(own,other,-.043*run,"entries",True)
    constraints.add(p,p+1,-.169*net.len,"center",True)
    for gradient in (.192,.143):
        constraints.add(a,b,-gradient*distance,"slope",True)
    constraints.add(p,p+1,-np.where(net.rank[p]>=3,.094,.134)*net.len,"roll",True)
    # 便道及下穿车道有固定梁底。只在已求出的实际余量内上移。
    fit, stats = constraints.evaluate(base)
    net.y = np.round(fit[:n],3)
    y = fit[n:]
    locked = mesh.locked
    y[locked] = net.y[mesh.ends[locked]]
    floor = np.maximum(lower[n:],y-.24)
    ceiling = np.minimum(upper[n:],y+.24)
    floor[locked] = ceiling[locked] = y[locked]
    smooth_faces(mesh.xz,mesh.tri,y,floor,ceiling,.192)
    mesh.y = np.round(y,3)
    return stats
