"""用水域外环和岛屿内环切开地形三角网，保留原始 DEM 和完整岸线。
以游戏 tracks.json 与 scenes 为输入，在独立目录生成裁剪表。道路和桥墩的测高另用原始网格。
"""
from pathlib import Path
from argparse import ArgumentParser
import gzip

import numpy as np
import orjson
import shapely as sh


def polygons(geometry):
    if geometry.is_empty:
        return
    if geometry.geom_type == "Polygon":
        yield geometry
    elif hasattr(geometry, "geoms"):
        for member in geometry.geoms:
            yield from polygons(member)


def terrain(tile):
    """与 landscape.ts 完全相同的三角形顺序和当前卫星影像 UV。"""
    grid = np.array(tile["e"])
    n = round(np.sqrt(len(grid)))
    assert n*n == len(grid)
    c = np.array(tile["c"]).reshape(4, 2)
    u, v = np.meshgrid(np.linspace(0, 1, n), np.linspace(0, 1, n))
    u, v = u.reshape(-1, 1), v.reshape(-1, 1)
    xy = ((1-u)*c[0]+u*c[1])*(1-v)+((1-u)*c[2]+u*c[3])*v
    k = np.arange(n*n).reshape(n,n)[:-1,:-1].ravel()
    triangles = np.column_stack([k, k+n, k+1, k+1, k+n, k+n+1]).reshape(-1,3)
    return xy, np.column_stack((grid*.2, u, 1-v)), triangles


def clip(tile, waters):
    c = np.array(tile["c"]).reshape(4,2)
    region = sh.Polygon(c[[0,1,3,2]])
    selected = [(level, data) for level, data in waters if data.intersects(region)]
    if not selected:
        return
    joined = sh.union_all([water for _,water in selected])
    sh.prepare(joined)
    xy, values, triangles = terrain(tile)
    faces = sh.polygons(xy[triangles])
    wet = sh.intersects(joined, faces)
    whole = sh.covers(joined, faces)
    if not wet.any():
        return
    cuts = np.flatnonzero(wet)
    vertices = []
    fills = []
    walls = []
    points = {}
    shore_length = 0.
    dry_area = 0.
    removed = float(sh.area(faces[wet]).sum())
    for i in np.flatnonzero(wet & ~whole):
        original = faces[i]
        shape = original.difference(joined)
        ids = triangles[i]
        # 在原网格平面上插值纹理坐标和陆侧高度。共享边的高度一致。
        weights = np.linalg.solve(np.column_stack((xy[ids],np.ones(3))), values[ids])

        def vertex(pt):
            key = (round(float(pt[0])*1000),round(float(pt[1])*1000))
            if key not in points:
                height,u,v = np.array([pt[0],pt[1],1.]) @ weights
                points[key] = len(vertices)//5
                vertices.extend([key[0],round(height*1000),key[1],round(u*1000000),round(v*1000000)])
            return points[key]

        for piece in polygons(shape):
            if piece.area < .000001:
                continue
            for tri in sh.get_parts(sh.constrained_delaunay_triangles(piece)):
                if tri.area < .000001:
                    continue
                ps = np.asarray(tri.exterior.coords)[:3]
                order = (0,2,1) if sh.is_ccw(tri.exterior) else (0,1,2)
                indices = [vertex(ps[j]) for j in order]
                if len(set(indices)) == 3:
                    fills.extend(indices)
                dry_area += tri.area
        # 只封闭真实岸线，地块接缝和三角形之间均不生成竖墙。
        for level,water in selected:
            if not water.intersects(original):
                continue
            for edge in sh.get_parts(water.boundary.intersection(original)):
                if edge.geom_type != "LineString" or edge.length < .002:
                    continue
                coords = list(edge.coords)
                for a,b in zip(coords,coords[1:]):
                    first,last = vertex(a),vertex(b)
                    if first == last:
                        continue
                    walls.extend([first,last,round(level*100)])
                    shore_length += np.hypot(a[0]-b[0],a[1]-b[1])
    area = region.intersection(joined).area
    error = abs(removed-dry_area-area)
    if error > .02:
        raise ValueError(f"水域面积与裁剪不一致 {area} {error}")
    return dict(skip=cuts.tolist(),points=vertices,indices=fills,edges=walls), area, shore_length, error


def main(api, output):
    output.mkdir(exist_ok=False)
    profiles = orjson.loads((api/"tracks.json").read_bytes())
    summary = []
    for line,profile in profiles.items():
        if not profile.get("water"):
            continue
        waters = []
        for level,rings in profile["water"]:
            parts = [np.asarray(ring).reshape(-1,2) for ring in rings]
            shape = sh.Polygon(parts[0],parts[1:])
            if not shape.is_valid:
                shape = sh.make_valid(shape)
            for item in polygons(shape):
                sh.prepare(item)
                waters.append((level,item))
        scene = orjson.loads(gzip.decompress((api/"scenes"/(line+".gz")).read_bytes()))
        records = {}
        area = length = max_error = 0.
        for key,tile in scene["tiles"].items():
            data = clip(tile,waters)
            if data is None:
                continue
            records[key],square,meters,error = data
            area += square
            length += meters
            max_error = max(max_error,error)
        row = dict(id=line,tiles=len(records),area=round(float(area),1),shore=round(float(length),1),
                   clipped=sum(len(r["skip"]) for r in records.values()),
                   newTriangles=sum(len(r["indices"])//3 for r in records.values()),
                   maxError=round(float(max_error),5))
        summary.append(row)
        print(line, row["tiles"], row["clipped"], row["newTriangles"], row["maxError"],flush=True)
        (output/(line+".json")).write_bytes(orjson.dumps(records))
    (output/"shoreline.json").write_bytes(orjson.dumps(summary,option=orjson.OPT_INDENT_2)+b"\n")


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("api",type=Path)
    parser.add_argument("output",type=Path)
    options = parser.parse_args()
    main(options.api,options.output)
