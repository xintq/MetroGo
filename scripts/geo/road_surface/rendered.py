"""直接读入游戏构造的路面、墙和实例矩阵，在单精度上传之后再次检查。"""
from pathlib import Path

import numpy as np
import shapely as sh

from surfaces import compare, heights_at, oriented


def models(filename: Path, kinds=(0,)):
    with filename.open("rb") as stream:
        while True:
            row = np.fromfile(stream, "<u4", 4)
            if not len(row):
                break
            kind, tile, count, size = map(int,row)
            columns = 16 if kind>=2 else 3
            if kind not in kinds:
                stream.seek(4*(count*columns+size*3),1)
                continue
            data = np.fromfile(stream, "<f4", count*columns).reshape(count,columns)
            if columns==3:
                indices = np.fromfile(stream,"<u4",size*3).reshape(size,3)
                yield kind,tile,data[indices]
            else:
                yield kind,tile,data


class FaceIndex:
    """统一使用逆时针水平投影。保留真实顶点高度用于相交区域的净空计算。"""
    def __init__(self, faces):
        self.faces = faces.astype(float,copy=False)
        self.area = oriented(self.faces)*.5
        self.lo = self.faces.min(axis=1)
        self.hi = self.faces.max(axis=1)
        self.tree = sh.STRtree(sh.box(self.lo[:,0],self.lo[:,2],self.hi[:,0],self.hi[:,2]))

    def extent(self):
        return self.tree


class Rendered(FaceIndex):
    def __init__(self, filename):
        batches = [faces for _,_,faces in models(filename)]
        super().__init__(np.concatenate(batches))


def rails(filename):
    rows = np.fromfile(filename,"<f8").reshape(-1,12)
    xyz = rows[:,3:].reshape(-1,3,3).copy()
    area = oriented(xyz)
    use = area>.000001
    return xyz[use],rows[use,:3]


def intersect(faces, pavement):
    low, high = faces.min(axis=1), faces.max(axis=1)
    envelope = sh.box(low[:,0],low[:,2],high[:,0],high[:,2])
    i,j = pavement.extent().query(envelope)
    area,low,high = compare(pavement.faces,faces,j,i)
    hit = np.flatnonzero(area>.0000001)
    return i[hit],j[hit],area[hit],low[hit],high[hit]


def ground_levels(filename, tiles, positions, *, margin=0.1):
    """按地块读取开挖后的地形，路牌底座和分隔带共用。河岸缺面不插补。"""
    levels = np.full(len(positions), np.nan)
    points = sh.points(positions)
    probes = sh.STRtree(points)
    with filename.open("rb") as stream:
        for tile in tiles.values():
            n, m = map(int, np.fromfile(stream, "<u4", 2))
            corners = np.asarray(tile["c"]).reshape(4, 2)
            bounds = np.r_[corners.min(axis=0) - margin, corners.max(axis=0) + margin]
            inside = probes.query(sh.box(*bounds))
            if not len(inside):
                stream.seek(12 * (n + m), 1)
                continue
            vertices = np.fromfile(stream, "<f4", 3 * n).reshape(n, 3).astype(float)
            rows = np.fromfile(stream, "<u4", 3 * m).reshape(m, 3)
            faces = vertices[rows]
            faces = faces[oriented(faces) > 1.0e-8]
            tree = sh.STRtree(
                sh.box(*faces[:, :, [0, 2]].min(axis=1).T, *faces[:, :, [0, 2]].max(axis=1).T)
            )
            i, j = tree.query(points[inside])
            fit = sh.intersects(sh.polygons(faces[j][:, :, [0, 2]]), points[inside[i]])
            rows = inside[i[fit]]
            levels[rows] = heights_at(faces[j[fit]], positions[rows])
        if stream.read(1):
            raise ValueError("地块编号与实际地形不一致")
    return levels
