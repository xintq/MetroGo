"""实际道路三角网的投影相交与铺装外沿。所有尺寸以米计。"""
from dataclasses import dataclass

import numpy as np
from numba import njit
import shapely as sh

from streets import cross, norm


def heights_at(faces, xy):
    """以水平位置求斜面标高，顶点顺序为 X、Y、Z。"""
    a, b, c = faces.transpose(1,0,2)
    u = b[:,[0,2]]-a[:,[0,2]]
    v = c[:,[0,2]]-a[:,[0,2]]
    w = xy-a[:,[0,2]]
    area = cross(u,v)
    return a[:,1]+(cross(w,v)*(b[:,1]-a[:,1])+cross(u,w)*(c[:,1]-a[:,1]))/area


def oriented(faces):
    xz = faces[:,:,[0,2]]
    area = cross(xz[:,1]-xz[:,0],xz[:,2]-xz[:,0])
    faces[area<0] = faces[area<0, ::-1]
    return np.abs(area)


@dataclass
class Paving:
    faces: np.ndarray
    owner: np.ndarray
    edges: np.ndarray
    edge_owner: np.ndarray
    plain: int

    def __init__(self, net, mesh):
        group = np.flatnonzero(~(mesh.changed|mesh.omitted))
        rows = np.stack((net.start[group],net.start[group]+1),axis=1)
        edges = np.empty((len(rows),2,2,3))
        edges[:,:,:,[0,2]] = net.rim[rows]
        edges[:,:,:,1] = net.y[rows,None]
        # 与 Pavement.append 使用同一条对角线。
        points = edges.reshape(-1,4,3)
        strip = points[:,[0,1,2,2,1,3]].reshape(-1,3,3)
        self.plain = len(strip)
        junctions = np.column_stack((mesh.xz[:,0],mesh.y,mesh.xz[:,1]))
        self.faces = np.concatenate((strip,junctions[mesh.tri]))
        bindings = np.where(mesh.locked,mesh.ends,len(net.xy)+np.arange(len(mesh.xz)))
        strip_ids = rows[:,[0,0,1,1,0,1]].reshape(-1,3)
        self.nodes = np.vstack((strip_ids,bindings[mesh.tri]))
        xz = self.faces[:,:,[0,2]]
        invert = cross(xz[:,1]-xz[:,0],xz[:,2]-xz[:,0]) < 0
        self.nodes[invert] = self.nodes[invert,::-1]
        self.owner = np.r_[np.repeat(group,2),mesh.owner[mesh.tri[:,0]]]
        self.edges = np.concatenate((points[:,[0,2,1,3]].reshape(-1,2,3),junctions[mesh.sides]))
        self.edge_owner = np.r_[np.repeat(group,2),mesh.owner[mesh.sides[:,0]]]
        self.area = oriented(self.faces)*.5
        self.lo = self.faces.min(axis=1)
        self.hi = self.faces.max(axis=1)

    def extent(self):
        return sh.STRtree(sh.box(self.lo[:,0],self.lo[:,2],self.hi[:,0],self.hi[:,2]))


@njit(cache=True)
def overlap_one(inside, clip, output, scratch):
    """双向顶点顺序下的交多边形。每项 x、z、第一个面的标高、第二个面的标高。"""
    bx = clip[1,0]-clip[0,0]
    bz = clip[1,2]-clip[0,2]
    cx = clip[2,0]-clip[0,0]
    cz = clip[2,2]-clip[0,2]
    area = bx*cz-bz*cx
    if abs(area) < 1.e-10:
        return 0
    # WebGL 朝上的三角形投到 XZ 后为顺时针。即使直接传入未转换的游戏面，
    # 裁切边也必须朝内，结果按逆时针输出。竖直面另做边墙净空检查。
    direction = 1.0 if area > 0 else -1.0
    reverse = ((inside[1,0]-inside[0,0])*(inside[2,2]-inside[0,2])
               < (inside[1,2]-inside[0,2])*(inside[2,0]-inside[0,0]))
    for k in range(3):
        vertex = 3-k if reverse and k else k
        x,z = inside[vertex,0],inside[vertex,2]
        dx,dz = x-clip[0,0], z-clip[0,2]
        b = (dx*cz-dz*cx)/area
        c = (dz*bx-dx*bz)/area
        scratch[k,0] = x
        scratch[k,1] = z
        scratch[k,2] = inside[vertex,1]
        scratch[k,3] = (1-b-c)*clip[0,1]+b*clip[1,1]+c*clip[2,1]
    size = 3
    for i in range(3):
        x,z = clip[i,0],clip[i,2]
        u,v = direction*(clip[(i+1)%3,0]-x),direction*(clip[(i+1)%3,2]-z)
        count = 0
        prev = size-1
        left = u*(scratch[prev,1]-z)-v*(scratch[prev,0]-x)
        for k in range(size):
            right = u*(scratch[k,1]-z)-v*(scratch[k,0]-x)
            if (left<0) != (right<0):
                t = left/(left-right)
                for j in range(4):
                    output[count,j] = scratch[prev,j]+(scratch[k,j]-scratch[prev,j])*t
                count += 1
            if right >= 0:
                for j in range(4):
                    output[count,j] = scratch[k,j]
                count += 1
            left = right
            prev = k
        if count < 3:
            return 0
        scratch,output = output,scratch
        size = count
    return size


@njit(cache=True)
def compare(first, second, i, j):
    """交叠区内的标高差是线性函数，所有极值均在顶点上。"""
    area = np.zeros(len(i))
    low = np.full(len(i),np.inf)
    high = np.full(len(i),-np.inf)
    polygon = np.empty((12,4))
    scratch = np.empty_like(polygon)
    for k in range(len(i)):
        n = overlap_one(first[i[k]],second[j[k]],polygon,scratch)
        if n < 3:
            continue
        a = 0.
        for m in range(2,n):
            x = polygon[m-1,0]-polygon[0,0]
            z = polygon[m-1,1]-polygon[0,1]
            a += x*(polygon[m,1]-polygon[0,1])-z*(polygon[m,0]-polygon[0,0])
        if a < .00000002:
            continue
        area[k] = .5*a
        for m in range(n):
            gap = polygon[m,2]-polygon[m,3]
            low[k] = min(low[k],gap)
            high[k] = max(high[k],gap)
    return area, low, high


def face_pairs(paving):
    tree = paving.extent()
    i,j = tree.query(tree.geometries)
    active = i > j
    i,j = i[active],j[active]
    area, low, high = compare(paving.faces,paving.faces,i,j)
    which = area > .0000001
    return i[which],j[which],area[which],low[which],high[which]


def profile_stats(net, mesh, paving):
    i,j,area,low,high = face_pairs(paving)
    clearance = np.maximum(low,-high)
    intersect = clearance < .008
    pier = (clearance >= .008) & (clearance < 4.65)
    a, b, c = paving.faces.transpose(1,0,2)
    dx = (b[:,1]-a[:,1])[:,None]*(c[:,[0,2]]-a[:,[0,2]])
    dz = (c[:,1]-a[:,1])[:,None]*(b[:,[0,2]]-a[:,[0,2]])
    slope = norm(dx-dz)/np.maximum(1.e-10,2*paving.area)
    steep = slope > .35
    result = dict(line=net.line, triangles=len(paving.faces),joins=mesh.groups,conflict=mesh.conflict,
                  degenerate=int((paving.area<.00000001).sum()),steep=int(steep.sum()),
                  cover=float(np.round(paving.area[steep].sum(),3)), overlap=int(intersect.sum()),
                  duplicate=float(np.round(area[intersect].sum(),5)),low=int(pier.sum()),
                  insufficient=float(np.round(area[pier].sum(),3)),minGap=float(np.round(clearance.min(initial=1000.),3)))
    return result, (i,j,area,low,high)
