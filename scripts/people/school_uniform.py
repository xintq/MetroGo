"""把两件已转换的校服与黑发头部按实际颈口缝合。保留第二个角色的全部动作轨道。"""
import argparse
from collections import Counter
import json
from pathlib import Path
import struct

import networkx as nx
import numpy as np


class Model:
    def __init__(self, source):
        data = source.read_bytes()
        header = struct.unpack_from('<I', data, 12)[0]
        self.doc = json.loads(data[20:20+header])
        self.raw = data[28+header:]
        self.parts = self.doc['meshes'][0]['primitives']

    def values(self, index):
        spec = self.doc['accessors'][index]
        view = self.doc['bufferViews'][spec['bufferView']]
        cols = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[spec['type']]
        dtype = {5126: '<f4', 5123: '<u2', 5121: 'u1'}[spec['componentType']]
        data = np.frombuffer(self.raw, dtype, spec['count']*cols,
                             view['byteOffset']+spec.get('byteOffset', 0))
        return data.reshape(-1, cols)

    def mesh(self, index):
        part = self.parts[index]
        mesh = {k:self.values(a) for k, a in part['attributes'].items()}
        mesh['indices'] = self.values(part['indices'])
        return mesh

    def append(self, value, is_index=False, bounds=False):
        data = value.tobytes()
        accessor = {'bufferView':len(self.doc['bufferViews']), 'count':len(value),
                    'componentType':{'f':5126,'H':5123,'B':5121}[value.dtype.char],
                    'type':['SCALAR','VEC2','VEC3','VEC4'][value.shape[1]-1]}
        if bounds:
            accessor.update(min=value.min(axis=0).tolist(), max=value.max(axis=0).tolist())
        self.doc['bufferViews'].append({'buffer':0,'byteOffset':len(self.raw),'byteLength':len(data),
                                        'target':34963 if is_index else 34962})
        self.doc['accessors'].append(accessor)
        self.raw += data + bytes(-len(data) % 4)
        return len(self.doc['accessors'])-1

    def replace(self, index, mesh):
        part = {'material':index, 'attributes':{}, 'indices':self.append(mesh['indices'], True)}
        for name, value in mesh.items():
            if name != 'indices':
                part['attributes'][name] = self.append(value, bounds=name=='POSITION')
        if index<len(self.parts):
            self.parts[index] = part
        else:
            self.parts.append(part)

    def write(self, dest):
        self.doc['buffers'][0]['byteLength'] = len(self.raw)
        doc = json.dumps(self.doc, separators=(',', ':')).encode()
        doc += b' '*(-len(doc) % 4)
        with dest.open('xb') as out:
            out.write(struct.pack('<4sIIII', b'glTF', 2, len(doc)+len(self.raw)+28, len(doc), 0x4e4f534a))
            out.write(doc)
            out.write(struct.pack('<II', len(self.raw), 0x004e4942))
            out.write(self.raw)


def neck(mesh):
    coords, ids, remap = np.unique(mesh['POSITION'].round(5),axis=0,return_index=True,return_inverse=True)
    counts = Counter()
    for a,b,c in remap[mesh['indices'].reshape(-1,3)]:
        for i,j in [(a,b),(b,c),(c,a)]:
            if i!=j:
                counts[tuple(sorted((i,j)))] += 1
    graph = nx.Graph([edge for edge,count in counts.items() if count==1])
    ring, = [loop for loop in nx.cycle_basis(graph) if 1.06<coords[loop,1].mean()<1.23]
    ring = ids[ring]
    pts = mesh['POSITION'][ring]
    if np.sum(pts[:,0]*np.roll(pts[:,2],-1)-np.roll(pts[:,0],-1)*pts[:,2]) < 0:
        ring=ring[::-1]
    return ring


def collar(body, head):
    # 两个边环分别有 20、22 个点。按累积弧长依次连三角形，接缝共享坐标和骨骼权重。
    low, high = neck(body), neck(head)
    def positions(mesh, ring):
        p = mesh['POSITION'][ring]
        return np.roll(ring, -np.argmax(p[:,0]))
    low, high = positions(body, low), positions(head, high)
    assert (len(low),len(high))==(20,22)
    result = {k:np.vstack([body[k][low],head[k][high]]) for k in ('POSITION','JOINTS_0','WEIGHTS_0')}
    a,b = result['POSITION'][:len(low)],result['POSITION'][len(low):]
    def arc(p):
        distance = np.linalg.norm(np.roll(p,-1,axis=0)-p,axis=1).cumsum()
        return np.r_[distance / distance[-1],2.]
    u,v = arc(a),arc(b)
    faces = []
    i=j=0
    while i<len(low) or j<len(high):
        lower=i%len(low)
        upper=len(low)+j%len(high)
        if u[i]<v[j]:
            i+=1
            faces.append((lower,upper,i%len(low)))
        else:
            j+=1
            faces.append((lower,upper,len(low)+j%len(high)))
    f = np.array(faces, dtype='<u2')
    normals = np.zeros_like(result['POSITION'])
    p,q,r = result['POSITION'][f].transpose(1,0,2)
    for k in range(3):
        np.add.at(normals,f[:,k],np.cross(q-p,r-p))
    normals /= np.maximum(1e-10,np.linalg.norm(normals,axis=1))[:,None]
    result.update(NORMAL=normals,indices=f.reshape(-1,1))
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path)
    parser.add_argument('output',type=Path)
    args = parser.parse_args()
    base = Model(args.source/'Female_Child_02.glb')
    donor = Model(args.source/'Female_Child_01.glb')
    def names(model):
        return [model.doc['nodes'][i]['name'] for i in model.doc['skins'][0]['joints']]
    assert names(base)==names(donor)
    head = donor.mesh(1)
    insert = collar(base.mesh(0),head)
    base.replace(1,head)
    base.doc['materials'].append({'name':'collar','doubleSided':True})
    base.replace(2,insert)
    base.write(args.output)
    print('已合并头部和领口',len(insert['POSITION']),'个接点')
