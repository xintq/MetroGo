"""独立读取最终地块，验证中坝江滩的接岸处、共边和投影面积。"""

import numpy as np
import shapely as sh


def rock_mesh(plan):
    slabs = []
    for tile, site in plan["sites"].items():
        ground = site.get("portalGround", {})
        if "riprap" not in ground:
            continue
        first, count = ground["riprap"]
        end = first + count
        walls = ground["walls"]
        if first < 0 or count <= 0 or first % 3 or count % 3 or end > len(walls):
            raise ValueError(f"{tile} 江滩块石的索引范围无效")
        # 位置与 tunnel-bank.ts 的 Float32BufferAttribute 逐个分量一致。
        points = np.reshape(ground["xyz"], (-1, 6))[:, :3] * 0.001
        indices = np.reshape(walls[first:end], (-1, 3))
        slabs.append(points[indices].astype(np.float32).astype(float))
    if not slabs:
        raise ValueError("江滩接岸处缺少块石坡")
    triangles = np.vstack(slabs)
    a, b, c = triangles.transpose(1, 0, 2)
    if np.min(np.cross(b - a, c - a)[:, 1]) <= 1.0e-7:
        raise ValueError("江滩地块存在退化或反向坡面")
    vertices = np.unique(triangles.reshape(-1, 3), axis=0)
    if len(vertices) != len(np.unique(vertices[:, [0, 2]], axis=0)):
        raise ValueError("江滩坡面接缝存在高差")
    polygons = sh.polygons(triangles[:, :, [0, 2]])
    if not sh.coverage_is_valid(polygons):
        raise ValueError("江滩接坡三角形重叠或未共边")
    area = sh.coverage_union_all(polygons)
    if not isinstance(area, sh.Polygon) or len(area.interiors) or not area.is_valid:
        raise ValueError("江滩两岸和路堤没有接成完整的坡面")
    error = abs(float(np.sum(sh.area(polygons))) - area.area)
    if error > 0.0001:
        raise ValueError("江滩接坡的投影面积不一致")
    return dict(
        tiles=len(slabs),
        triangles=len(triangles),
        vertices=len(vertices),
        area=round(area.area, 3),
        duplicateArea=round(error, 7),
        minY=round(float(vertices[:, 1].min()), 3),
        maxY=round(float(vertices[:, 1].max()), 3),
    )
