"""201、202 路专用大道的接坡。两种行车方向共用一张周边路网。"""
import numpy as np
from scipy.spatial import cKDTree

from streets import norm, project
from rendered import intersect, rails
from surfaces import Paving


class Avenue:
    def __init__(self, net):
        source = net.avenue
        # 换向处可能存在两个位置相近、方向相反的断面，各自沿自己的里程内插。
        first = np.flatnonzero(np.abs(np.diff(source[:,6]))<4.)
        self.a = source[first]
        self.b = source[first+1]
        self.low = self.a[:,[0,2]]
        self.high = self.b[:,[0,2]]
        self.index = cKDTree((self.low+self.high)*.5)

    def borders(self, xy):
        # 路口里代表车道的中心点和路缘点往往相距十余米，在山路上可能相差一整个车高。
        # 同时比较最近的几个断面，用投影位置求横向距离和纵坡。
        _,idx = self.index.query(xy,k=6)
        i = idx.ravel()
        pos = np.repeat(xy,idx.shape[1],axis=0)
        t,q = project(pos,self.low[i],self.high[i])
        gap = norm(q-pos)
        best = gap.reshape(idx.shape).argmin(axis=1)+np.arange(len(xy))*idx.shape[1]
        gap = gap[best]
        i = i[best]
        profile = self.a[i]+(self.b[i]-self.a[i])*t[best,None]
        return gap-profile[:,3],profile[:,1],profile

    def bounds(self, net, lower, upper, locked):
        # 专用道路顶面优先，路网中的同名旧路只在外侧留下临街部分。
        # 正常上跨（五一路、东北路等）及高架下方原有的平行辅路保留原层。
        gap,level,profile = self.borders(net.xy)
        near = gap < net.half+2.6
        delta = net.base-level
        street = near & (delta<6.45) & (delta>-2.22)
        deck = (profile[:,11]>.5) & (delta<-.8)
        street &= ~deck
        locked[street] = False
        # 对有横坡的斜交街道，两条边分别用实际里程对应的主路标高定界。
        ids = np.flatnonzero(street)
        rim,margin,_ = self.borders(net.rim[ids].reshape(-1,2))
        available = np.where(rim<1.,margin,np.inf).reshape(-1,2)
        crest = np.minimum(level[ids],available.min(axis=1))
        target = crest-.18
        net.road_limit = np.full(len(net.xy),np.inf)
        net.road_limit[ids] = target
        # 接口下方保留路床，向后延长接坡，防止支路从人行道边缘突然折下。
        allowance = np.maximum(0.,net.base-np.minimum(net.road_limit,net.base))
        for road in np.unique(net.owner[ids]):
            subset = slice(net.head[road],net.tail[road]+1)
            meters = net.m[subset]*.059
            depth = allowance[subset]
            depth[:] = np.maximum.accumulate(depth+meters)-meters
            depth[:] = np.maximum.accumulate((depth-meters)[::-1])[::-1]+meters
        rail = net.rails[net.nearest,1]
        subgrade = (net.base+5.25<rail) & (allowance>.03) & ~net.bridge
        lower[subgrade] = np.minimum(lower[subgrade],net.base[subgrade]-allowance[subgrade]-.32)
        upper[subgrade] = np.minimum(upper[subgrade],net.base[subgrade])
        locked[subgrade] = False
        follow = (allowance>0.) & ~locked
        lower[follow] = np.minimum(lower[follow],net.base[follow]-allowance[follow]-.47)
        lower[ids] = np.minimum(lower[ids],target-.46)
        upper[ids] = np.minimum(upper[ids],target)
        net.covered = street & (gap<.5)

    def ceilings(self, xy, y):
        gap,level,profile = self.borders(xy)
        delta = y-level
        street = (gap<1.6) & (delta>-2.22) & (delta<6.45)
        street &= ~((profile[:,11]>.5)&(delta<-.8))
        return np.where(street,level-.16,np.inf)


def fit_aprons(net, mesh, folder):
    """专用大道和接街坡道由电车场景单独绘制。按两种方向的真实斜面压低旧路网重叠处。"""
    if not len(net.avenue):
        return {}
    source,attrs = rails(folder/(net.line+".corridor"))
    kinds = attrs[:,0]
    # 只取向上的步道及内侧排水沟。桥底、路缘石立面和扶手不属于平交铺装。
    tall = np.ptp(source[:,:,1],axis=1)
    flat = (kinds==5) & (tall<.48)
    a,b,c = source.transpose(1,0,2)
    normal = np.cross(b-a,c-a)
    flat &= abs(normal[:,1])>.86*np.linalg.norm(normal,axis=1)
    deck = (kinds==2) | (kinds==3) | (kinds==4) | flat
    cross = source[deck]
    use_kind = kinds[deck].astype(int)
    pavement = Paving(net,mesh)
    i,j,area,low,high = intersect(cross,pavement)
    # 轨道、主街和坡口的余量不同。真实公路上跨仍然独立，不能沿投影被压到地面。
    buffer = np.array([0.,0.,.062,.062,.015,.013])[use_kind[i]]
    limit = (low<6.45) & (high>-.52)
    amount = np.where(limit,np.maximum(high+buffer,0.),0.)
    change = np.zeros(len(net.xy)+len(mesh.y))
    for column in range(3):
        np.maximum.at(change,pavement.nodes[j,column],amount)
    # 限制沿路的一阶变化量，让同一块路面升降后不会在交叉处出现尖脊。
    changed = np.flatnonzero(change>.0001)
    if not len(changed):
        return dict(vertices=0, contacts=len(i))
    level = np.r_[net.y,mesh.y]
    delta = np.where(change>0.,np.ceil(change*1000.)*.001+.002,0.)
    active = np.any(delta[pavement.nodes]>0,axis=1)
    for _ in range(5):
        triangles = pavement.faces[active][:,:,[0,2]]
        distance = np.maximum(.001,norm((triangles-np.roll(triangles,-1,axis=1)).reshape(-1,2)))
        first = pavement.nodes[active].ravel()
        second = np.roll(pavement.nodes[active],-1,axis=1).ravel()
        prior = delta.copy()
        np.maximum.at(delta,first,prior[second]-.063*distance)
        np.maximum.at(delta,second,prior[first]-.063*distance)
        if np.max(delta-prior)<.0001:
            break
        active = np.any(delta[pavement.nodes]>0,axis=1)
    fixed = np.unique(pavement.nodes[j[limit]])
    level = np.round(level-delta,3)
    net.y = level[:len(net.xy)]
    mesh.y = level[len(net.xy):]
    mesh.y[mesh.locked] = net.y[mesh.ends[mesh.locked]]
    plain = fixed[fixed<len(net.xy)]
    inside = fixed[fixed>=len(net.xy)]-len(net.xy)
    net.upper[plain] = net.y[plain]
    net.lower = np.minimum(net.lower,net.y)
    mesh.ceiling[inside] = mesh.y[inside]
    return dict(vertices=len(changed),contacts=len(i),handled=int(np.sum(amount>0)),
                maximum=round(float(change.max()),4),area=round(float(area[amount>0].sum()),3))
