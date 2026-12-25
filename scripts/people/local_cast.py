"""离线制作城市通勤角色。复用已校准的动作与骨架，按网格缝合颈线并造型。"""
from pathlib import Path
import argparse

import networkx as nx
import numpy as np
from scipy.spatial import cKDTree

from school_uniform import Model

# 身体与动画、脸型参考、面颊宽度差、下颌宽度差、鼻尖前后差（米）、发型、镜框。
CAST = {
    'Male_Chen': ('Male_Adult_12', 'Male_Adult_08', .032, .046, -.006, 'crop', None),
    'Male_Lin': ('Male_Adult_01', 'Male_Adult_01', -.032, -.068, -.005, 'part', 'round'),
    'Female_Han': ('Female_Adult_08', 'Female_Adult_08', -.031, -.074, -.003, 'bob', None),
    'Female_Zhou': ('Female_Adult_02', 'Female_Adult_02', .049, .045, -.005, 'tail', 'oval'),
    'Male_Gao': ('Male_Adult_11', 'Male_Adult_11', .025, .058, -.003, 'crop', 'square'),
    'Female_Deng': ('Female_Adult_11', 'Female_Adult_11', -.032, -.05, -.0035, 'bun', None),
}


def fade(x):
    clamped = np.clip(x, 0, 1)
    return clamped*clamped*(3-2*clamped)


def seam(mesh):
    """以无向边的引用次数找出领口。重合的 UV 顶点归并后再取边环。"""
    positions, ids, merged = np.unique(mesh['POSITION'].round(5), axis=0, return_index=True, return_inverse=True)
    triangles = merged[mesh['indices'].reshape(-1, 3)]
    segments = np.concatenate([triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]])
    edges, counts = np.unique(np.sort(segments, axis=1), return_counts=True, axis=0)
    boundary = nx.Graph(edges[counts == 1].tolist())
    loops = [loop for loop in nx.cycle_basis(boundary) if 1.47 < positions[loop, 1].mean() < 1.56]
    if len(loops) != 1:
        raise ValueError('没有找到唯一领口')
    return ids[loops[0]]


def join_neck(body, head):
    upper, lower = seam(head), seam(body)
    if len(upper) != len(lower):
        raise ValueError('领口拓扑不相容')
    old = head['POSITION'][upper]
    # 搜索起点和方向，避免两圈顶点错开一格造成拧转。
    choices = (np.roll(order, i) for order in (lower, lower[::-1]) for i in range(len(lower)))
    lower = min(choices, key=lambda order:np.square(body['POSITION'][order]-old).sum())
    target = body['POSITION'][lower]
    dist, near = cKDTree(old).query(head['POSITION'], k=4)
    influence = 1/np.maximum(dist, 1.e-5)**2
    influence /= influence.sum(axis=1)[:, None]
    shift = ((target-old)[near]*influence[:, :, None]).sum(axis=1)
    head['POSITION'] += shift*fade(1-dist[:, :1]/.057)
    # 接缝两侧的权重也一致，转头、起身时保持连接。
    edge = dist[:, 0] < .00002
    for field in ('POSITION', 'WEIGHTS_0', 'JOINTS_0'):
        head[field][edge] = body[field][lower[near[edge, 0]]]
    return len(lower)


def sculpt(mesh, male, cheek, jaw, nose, hair):
    x, y, z = mesh['POSITION'].T.copy()
    center = 1.686 if male else 1.612
    depth = .094 if male else .030
    sx, sy, sz = np.abs(x), y-center, z-depth
    # 从颊骨外侧过渡到下巴。避开眼眶、眼球、唇缝与颈口。
    outer = fade((sx-.025)/.028)*fade((sz+.064)/.069)
    cheeks = np.exp(-((sy+.035)/.032)**2)*outer
    chin = np.exp(-((sy+.076)/.028)**2)*outer
    widen = (cheek*cheeks+jaw*chin)*fade((sy+.112)/.022)
    tip = np.exp(-((sy+.035)/.018)**2-(sx/.016)**2)*fade((sz-.022)/.015)
    x *= (1+widen)
    z += nose*tip
    if hair == 'crop':
        y -= .012*fade((sy-.069)/.067)
    elif hair == 'part':
        y += (.004+.12*x)*fade((sy-.066)/.05)
    elif hair == 'bob':
        lift = fade((-sy-.009)/.13)*fade((sx-.058)/.027)*fade((-sz+.045)/.055)
        y += lift*.031
        x *= 1-lift*.085
    elif hair in ('tail', 'bun'):
        z += (.022 if hair == 'tail' else .012)*fade((-sz-.114)/.052)
    mesh['POSITION'][:] = np.stack((x,y,z), axis=1)


def glasses(male, style, bone):
    """按鼻托、上框外缘和耳根的位置造实体镜框。与头骨刚性绑定，避免转头时错位。"""
    y0 = 1.684 if male else 1.611
    z0 = .142 if male else .065
    half = .033 if male else .0315
    rx = .0265 if male else .0246
    ry = {'round':.0217, 'oval':.0162, 'square':.0169}[style]
    exponent = {'round':.98, 'oval':.82, 'square':.52}[style]
    points, normals, triangles = [], [], []

    def pipe(curve, radius, loop=False):
        points_in = np.array(curve)
        start = len(points)
        sides = 6
        for i, site in enumerate(points_in):
            before = points_in[i-1] if loop or i else site
            after = points_in[(i+1) % len(curve)] if loop or i+1 < len(curve) else site
            forward = (after-before)/np.linalg.norm(after-before)
            n = np.cross(forward, [0,0,1] if loop else [0,1,0])
            n /= np.linalg.norm(n)
            tangent = np.cross(forward,n)
            for s in range(sides):
                angle = s*2*np.pi/sides
                normal = np.cos(angle)*n+np.sin(angle)*tangent
                normals.append(normal)
                points.append(site+radius*normal)
                if i+1 < len(curve) or loop:
                    a = start+i*sides
                    b = start+((i+1)%len(curve))*sides
                    t = (s+1)%sides
                    triangles.extend([(a+s,a+t,b+s),(b+s,a+t,b+t)])

    for sign in (-1,1):
        angle = np.arange(32)*2*np.pi/32
        u = np.sign(np.cos(angle))*np.abs(np.cos(angle))**exponent
        v = np.sign(np.sin(angle))*np.abs(np.sin(angle))**exponent
        rim = np.column_stack((sign*(half+rx*u),y0+ry*v,z0-.009*u-.003*u*u))
        pipe(rim, .00145 if style=='square' else .0012, True)
        ear_z = .03 if male else -.036
        temple = .078 if male else .073
        pipe([(sign*(half+rx-.001),y0+.005,z0-.012),
              (sign*(half+rx+.006),y0+.005,z0-.014),
              (sign*temple,y0+.003,z0-.055),
              (sign*(temple+.002),y0-.002,ear_z),
              (sign*temple,y0-.018,ear_z-.017)], .00135)
    bridge = half-rx+.0004
    pipe([(-bridge,y0+.003,z0+.006),(0,y0+.006,z0+.009),(bridge,y0+.003,z0+.006)], .0011)
    return {'POSITION':np.asarray(points,'<f4'), 'NORMAL':np.asarray(normals,'<f4'),
            'JOINTS_0':np.tile(np.array([[bone,0,0,0]],'u1'),(len(points),1)),
            'WEIGHTS_0':np.tile(np.array([[1.,0.,0.,0.]],'<f4'),(len(points),1)),
            'indices':np.asarray(triangles,'<u2').reshape(-1,1)}


def bind_names(model):
    return [model.doc['nodes'][i]['name'] for i in model.doc['skins'][0]['joints']]


def compact(model):
    """剔除替换前的网格数据，保留动作关键帧和关节逆绑定矩阵。"""
    links = []
    for primitive in model.parts:
        links.extend((primitive['attributes'], key) for key in primitive['attributes'])
        links.append((primitive, 'indices'))
    links.extend((skin, 'inverseBindMatrices') for skin in model.doc['skins'])
    for action in model.doc['animations']:
        for channel in action['samplers']:
            links.extend((channel, key) for key in ('input','output'))
    retained = sorted(set(owner[key] for owner,key in links))
    remap = {key:i for i,key in enumerate(retained)}
    for owner,key in links:
        owner[key] = remap[owner[key]]
    accessors = [model.doc['accessors'][i] for i in retained]
    used = sorted(set(a['bufferView'] for a in accessors))
    remap = {key:i for i,key in enumerate(used)}
    for a in accessors:
        a['bufferView'] = remap[a['bufferView']]
    raw = bytearray()
    views = []
    for index in used:
        view = model.doc['bufferViews'][index].copy()
        start = view.get('byteOffset', 0)
        view['byteOffset'] = len(raw)
        raw.extend(model.raw[start:start+view['byteLength']])
        raw.extend(bytes(-len(raw)%4))
        views.append(view)
    model.doc.update(accessors=accessors, bufferViews=views)
    model.raw = bytes(raw)


def produce(source, dest, key):
    body, portrait, cheek, jaw, nose, hair, frames = CAST[key]
    model = Model(source/(body+'.glb'))
    donor = Model(source/(portrait+'.glb'))
    male = key.startswith('Male')
    if bind_names(model) != bind_names(donor):
        raise ValueError(f'{key} 骨骼不兼容')
    for index in range(1,len(donor.parts)):
        mesh = {k:a.copy() for k,a in donor.mesh(index).items() if not k.startswith('COLOR')}
        if index == 1 and body != portrait:
            print(key,'颈口接点',join_neck(model.mesh(0), mesh))
        sculpt(mesh, male, cheek, jaw, nose, hair)
        if index >= len(model.doc['materials']):
            model.doc['materials'].append(donor.doc['materials'][index])
        model.replace(index, mesh)
    if frames:
        index = len(model.parts)
        model.doc['materials'].append({'name':'eyewear','doubleSided':True})
        model.replace(index, glasses(male, frames, bind_names(model).index('Bip01 Head')))
    compact(model)
    model.doc['meshes'][0]['name'] = key
    model.write(dest/(key+'.glb'))
    print(key,len(model.parts),'组网格')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    args.output.mkdir(exist_ok=True, parents=True)
    for name in CAST:
        produce(args.source, args.output, name)
