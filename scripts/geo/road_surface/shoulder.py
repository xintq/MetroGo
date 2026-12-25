"""核对路缘、桥底与护栏实际外伸的区域。空间不足处用齐边立面，不向相邻车道上方加宽。"""
import numpy as np
import shapely as sh

from streets import norm
from surfaces import compare, oriented


def joins_at_end(edges, faces):
    """相邻三角形只共用路缘端点，且整体落在这一段以外时，不截断路缘。"""
    direction = edges[:, 1] - edges[:, 0]
    length = norm(direction)
    along = direction / np.maximum(length[:, None], 1.0e-6)
    offset = faces - edges[:, :1]
    distance = np.einsum("ijk,ik->ij", offset, along)
    start = (distance.max(axis=1) < 0.001) & (np.linalg.norm(offset, axis=2).min(axis=1) < 0.001)
    end = (distance.min(axis=1) > length - 0.001) & (
        np.linalg.norm(faces - edges[:, 1:], axis=2).min(axis=1) < 0.001
    )
    return (start | end) & (length > 0.1)


def conflicts(paving, tree, first, last, outside_a, outside_b):
    touches = np.zeros(len(first),bool)
    for start in range(0,len(first),32000):
        run = slice(start,start+32000)
        corners = np.stack((first[run],last[run],outside_a[run],outside_b[run]),axis=1)
        strip = corners[:,[0,1,2,2,1,3]].reshape(-1,3,3)
        oriented(strip)
        lo = strip.min(axis=1)
        hi = strip.max(axis=1)
        i,j = tree.query(sh.box(lo[:,0],lo[:,2],hi[:,0],hi[:,2]))
        pick = (paving.hi[j,1]>lo[i,1]-5.28)&(paving.lo[j,1]<hi[i,1]+.94)
        i,j = i[pick],j[pick]
        area,low,high = compare(strip,paving.faces,i,j)
        hit = (area>.000001) & (low<5.28) & (high>-.92)
        touches[start+i[hit]//2] = True
    return touches


def crossing_street(net, xy, y):
    """电车专用大道的护栏与坡口单独绘制，旧路的墙面不能伸进新铺装。"""
    if not len(net.avenue):
        return np.zeros(len(xy),bool)
    distance,grade,_ = net.boulevard.borders(xy)
    return (distance<.67)&(abs(grade-y)<4.95)


def plain_shoulders(net, mesh, paving, mask, no_left, no_right):
    tree = paving.extent()
    segment = np.flatnonzero(~(mesh.changed|mesh.omitted))
    start = net.start[segment]
    for side,bit in enumerate((no_left,no_right)):
        choose = start[(mask[start]&bit)==0]
        ends = np.stack((choose,choose+1),axis=1)
        rim = net.rim[ends,side]
        exposed = rim+net.normal[ends]*(.305 if side else -.305)
        height = net.y[ends]
        pair = np.stack((rim[:,:,0],height,rim[:,:,1]),axis=2)
        offset = np.stack((exposed[:,:,0],height,exposed[:,:,1]),axis=2)
        bad = conflicts(paving,tree,pair[:,0],pair[:,1],offset[:,0],offset[:,1])
        if len(net.avenue):
            bad |= crossing_street(net,rim.mean(axis=1),height.mean(axis=1))
        mask[choose[bad]] |= bit
    return tree


def junction_shoulders(net, mesh, sides, paving, tree):
    # 共用开口旁各条边的方向做归一化平均，避免在曲线外侧留出三角缝。
    a,b = sides.T
    vector = mesh.xz[b]-mesh.xz[a]
    length = norm(vector)
    normal = vector[:,[1,0]]*[1.,-1.]/np.maximum(.001,length)[:,None]
    total = np.zeros_like(mesh.xz)
    np.add.at(total,a,normal)
    np.add.at(total,b,normal)
    right = total/np.maximum(.45,norm(total))[:,None]
    # 直道和路口共用横断面的外缘。沿用直道的法线，避免斜接时路缘石
    # 在分块边缘出现半个石宽的台阶。非接缝转角继续用两段外法线的平均值。
    joined = np.flatnonzero(mesh.locked)
    for sign, side in ((-1, 0), (1, 1)):
        nodes = mesh.ends[joined]
        aligned = norm(mesh.xz[joined] - net.rim[nodes, side]) < .001
        outward = net.normal[nodes] * sign
        aligned &= (right[joined] * outward).sum(axis=1) > .84
        right[joined[aligned]] = outward[aligned]
    right = np.round(right*1000.)*.001
    outer = mesh.xz+right*.223
    vertex = np.column_stack((mesh.xz[:,0],mesh.y,mesh.xz[:,1]))
    border = np.column_stack((outer[:,0],mesh.y,outer[:,1]))
    bad = conflicts(paving,tree,vertex[a],vertex[b],border[a],border[b])
    bad |= (length<.053)
    if len(net.avenue):
        bad |= crossing_street(net,(mesh.xz[a]+mesh.xz[b])*.5,(mesh.y[a]+mesh.y[b])*.5)
    return bad, right
