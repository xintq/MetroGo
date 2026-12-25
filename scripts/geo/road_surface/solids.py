"""把运行时的实例矩阵还原为凸体，量取它在道路正上方实际占用的高度。"""
import numpy as np
import shapely as sh

from rendered import intersect, models
from surfaces import compare, oriented


def unit_shape(kind):
    # 与 Three.js BoxGeometry、CylinderGeometry、七棱撑杆的断面一致。
    if kind==2:
        outline = np.array([[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5]])
    else:
        theta = np.arange(12 if kind==3 else 7)
        theta = theta*(2.*np.pi/len(theta))
        outline = np.stack((np.sin(theta),np.cos(theta)),axis=1)*.5
    n = len(outline)
    p = np.empty((n*2,3))
    p[:n,1],p[n:,1] = -.5,.5
    p[:n,[0,2]] = p[n:,[0,2]] = outline
    indices = []
    for i in range(n):
        j = (i+1)%n
        indices.extend([(i,j,i+n),(j,j+n,i+n)])
        if 0<i<n-1:
            indices.extend([(0,i,j),(n,i+n,j+n)])
    return p,np.asarray(indices)


def vertical_range(matrices,kind,paving,limit):
    """以每个路面小三角为单位，对相交表面上所有极值求上下界，不依赖包围盒最低角。"""
    point,indices = unit_shape(kind)
    centers = matrices[:,3,:3]
    extent = np.abs(matrices[:,:3,:3]).sum(axis=1)*.5
    lo,hi = centers-extent,centers+extent
    i,j = paving.extent().query(sh.box(lo[:,0],lo[:,2],hi[:,0],hi[:,2]))
    matched = (lo[i,1]<paving.hi[j,1]+limit) & (hi[i,1]>paving.lo[j,1]+.045)
    segments = np.flatnonzero(matched)
    for start in range(0,len(segments),5000):
        ids = segments[start:start+5000]
        if not len(ids):
            continue
        selected = i[ids]
        plots = j[ids]
        xyz = point@matrices[selected,:3,:3]+centers[selected,None]
        triangles = xyz[:,indices].reshape(-1,3,3)
        active = np.flatnonzero(oriented(triangles)>1.e-9)
        row = active//len(indices)
        area,low,high = compare(triangles,paving.faces,active,plots[row])
        above = np.full(len(ids),-np.inf)
        below = np.full(len(ids),np.inf)
        amount = np.zeros(len(ids))
        np.maximum.at(above,row,high)
        np.minimum.at(below,row,low)
        np.add.at(amount,row,area*.5)
        for k in np.flatnonzero((amount>.00008)&(above>.045)&(below<limit)):
            yield selected[k],plots[k],below[k],above[k],amount[k]


def bearing_room(file,paving,size):
    """普通轨下净空只保护轨道本身。把宽于轨道的门架横梁也带入离线约束。"""
    required = np.zeros(size)
    boxes = [batch for _,_,batch in models(file,(2,))]
    if not boxes:
        return required
    matrices = np.vstack(boxes).reshape(-1,4,4).astype(float)
    dimensions = np.linalg.norm(matrices[:,:3,:3],axis=2)
    beams = matrices[(dimensions[:,0]>5.) & (dimensions[:,1]<2.5)]
    for _,face,low,high,_ in vertical_range(beams,2,paving,4.32):
        if low<.15:
            continue
        # 局部接坡也要覆盖外缘处的净高极小值。毫米取整前额外留出 8 厘米。
        np.maximum.at(required,paving.nodes[face],4.40-low)
    return required


def instances(file,paving,kind,limit):
    batches = [(tile,items) for _,tile,items in models(file,(kind,))]
    if not batches:
        return 0,[]
    blocks = np.repeat([tile for tile,_ in batches],[len(items) for _,items in batches])
    matrices = np.vstack([rows for _,rows in batches]).astype(float).reshape(-1,4,4)
    seen = set()
    faults = []
    for i,j,low,high,area in vertical_range(matrices,kind,paving,limit):
        if i in seen:
            continue
        seen.add(i)
        center = matrices[i,3,:3]
        size = np.linalg.norm(matrices[i,:3,:3],axis=1)
        faults.append([int(blocks[i]),int(j),round(float(low),4),round(float(high),4),round(float(area),5),
                       *center.round(3).tolist(),*size.round(3).tolist()])
    return len(matrices),faults


def railworks(file,paving):
    soils = []
    count = 0
    for _,block,faces in models(file,(0,)):
        count += len(faces)
        xyz = faces.astype(float)
        active = oriented(xyz)>.00001
        if not np.any(active):
            continue
        i,j,area,low,high = intersect(xyz[active],paving)
        # intersect 总是返回铺装减参照面的高度。公路高于洞顶覆土属于正常的上跨。
        for k in np.flatnonzero((area>.0002)&(low<-.04)&(high>-4.2)):
            soils.append([block,int(j[k]),round(float(-high[k]),4),round(float(-low[k]),4),round(float(area[k]),5)])
    issues = []
    elements = 0
    for kind in (2,3,4):
        n,hits = instances(file,paving,kind,4.2)
        elements += n
        issues.extend(hits)
    issues.sort(key=lambda hit:hit[2])
    return dict(obstacles=len(issues),structures=elements,soilFaces=count,soil=len(soils),
                contacts=issues[:16],slopes=soils[:8])
