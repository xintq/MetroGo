"""沿地表铁路按实测地类分区投放林木。每小块单独压缩，浏览器无需一次解析整条线的树。"""
from pathlib import Path
import gzip
import sys
import numpy as np
import orjson
from scipy.spatial import cKDTree
from shapely import contains_xy
from shapely.geometry import Polygon

from tilelist import tracks, outdoor
from relief import DEST
from cover import sample, classes


def forest(tile, origin, environment, roadway, edges, dense):
    p = np.asarray(tile['c']).reshape(4, 2)
    rng = np.random.default_rng(int(abs(np.sum(p)*377)))
    dx, dz = p[1]-p[0], p[2]-p[0]
    # 每块以独立种子在非规则地块中散布。阔叶树林连成片，灌丛、草地密度较小。
    count = int(np.linalg.norm(dx)/(6.65 if dense else 8.62))
    u, v = np.meshgrid(np.arange(count), np.arange(count))
    u = (u.ravel()+rng.uniform(.02, .98, count**2))/count
    v = (v.ravel()+rng.uniform(.02, .98, count**2))/count
    pts = p[0]+u[:, None]*dx+v[:, None]*dz
    dist = environment.query(pts, distance_upper_bound=1110 if dense else 841)[0]
    keep = (dist > 14) & np.isfinite(dist)
    if not np.any(keep):
        return
    pts, u, v, dist = pts[keep], u[keep], v[keep], dist[keep]
    tag = classes(pts[:, 0], pts[:, 1], origin)
    test = rng.random(len(pts))
    # 轨道外的草甸、荒地和田边用矮灌木与草丛，裸地不铺成连续森林。
    vacant = np.isin(tag,[30,40,60,90]) & (dist<505)
    sparse = (tag==50) & (dist<185)
    patches = .55+.23*np.sin(pts[:,0]*.046+pts[:,1]*.031)+.18*np.cos(pts[:,1]*.085)
    candidates = (tag==10) | ((tag==20)&(test<.86)) | (vacant&(test<patches)) | (sparse&(test<.22*patches))
    if not np.any(candidates):
        return
    gap, nearest = roadway.query(pts)
    candidates &= gap > edges[nearest]+np.where(tag == 10, 4.65, 2.44)
    if tile['t']:
        candidates &= cKDTree(np.array(tile['t'])[:, [0, 2]]).query(pts)[0] > 4.4
    if not np.any(candidates):
        return
    # 使用空间索引进行房屋逐栋检查，避免树林盖住房顶。
    search = cKDTree(pts)
    for house in tile['b']:
        poly = np.asarray(house[2:]).reshape(-1, 2)
        center = poly.mean(axis=0)
        nearby = search.query_ball_point(center, np.max(np.linalg.norm(poly-center, axis=1))+5)
        if not nearby:
            continue
        region = Polygon(poly).buffer(4.65)
        candidates[nearby] &= ~contains_xy(region, pts[nearby, 0], pts[nearby, 1])
    pos = pts[candidates]
    if not len(pos):
        return
    tag = tag[candidates]
    y = sample(tile, pos)
    # 同一山坡用接近的树种，但树高各有差异。高度为美术近似值。
    cluster = np.sin(pos[:, 0]*.032+pos[:, 1]*.015)*np.cos(pos[:, 1]*.043)+np.sin(pos[:, 0]*.071)*.44
    kind = rng.random(len(pos)) + .29*cluster
    form = np.where(tag != 10, 3, np.where(kind < .22, 0, np.where(kind > .9, 1, 2)))
    height = np.where(form == 3, rng.uniform(1.7, 4.3, len(pos)), rng.uniform(7.5, 12.6, len(pos)))
    grass = np.isin(tag,[30,40,50,60,90])
    height = np.where(grass, rng.uniform(.42,1.52,len(pos)),height)
    height *= np.where(form < 2, 1.28, 1.)
    height *= 1 + .11*cluster
    valid = (y > .45) & (y < 1600)
    # 8 字节记录。u、v 为块内归一化坐标，地面高度以分米计，最后一个字同时存树高与树种。
    rows = np.column_stack([np.rint(u[candidates]*65535), np.rint(v[candidates]*65535),
                            np.rint(y*10), np.rint(height*100)*4+form])
    return rows[valid].astype('<u2')


def pack(line, rail_data):
    dest = DEST/'scenes'/(line+'.gz')
    info = orjson.loads(gzip.decompress(dest.read_bytes()))
    origin = np.array(tracks[line]['track'][0][1:])
    centers = np.vstack(([0, 0], np.cumsum(np.array(rail_data['d']).reshape(-1, 2), axis=0)))*.01
    env = cKDTree(centers)
    roads = []
    for road in info['roads']:
        xyz = np.array(road['points']).reshape(-1, 5)[:, [0, 2]]*.01
        roads.append(np.column_stack([xyz, np.full(len(xyz), road['width']*.5)]))
    samples = np.vstack(roads)
    roadway = cKDTree(samples[:, :2])
    directory = DEST/'woodland'/line
    directory.mkdir(exist_ok=True, parents=True)
    total = np.zeros(4, dtype=int)
    for key, tile in info['tiles'].items():
        tile.pop('grove', None)
        tile.pop('forest', None)
        woods = forest(tile, origin, env, roadway, samples[:, 2], line == 'dl12')
        if woods is None or not len(woods):
            continue
        total += np.bincount(woods[:, 3] % 4, minlength=4)
        blob = gzip.compress(woods.tobytes(), compresslevel=4, mtime=0)
        (directory/(key+'.gz')).write_bytes(blob)
        tile['forest'] = line+'/'+key
    dst = dest.with_suffix('.next')
    dst.write_bytes(gzip.compress(orjson.dumps(info), compresslevel=5, mtime=0))
    dst.replace(dest)
    print(line, '植株', int(total.sum()), '松树、冷杉、阔叶、灌丛', total, flush=True)


if __name__ == '__main__':
    railways = orjson.loads((DEST / 'tracks.json').read_bytes())
    for name in sys.argv[1:] or outdoor:
        pack(name, railways[name])
