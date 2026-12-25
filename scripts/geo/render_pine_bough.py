"""从 Poly Haven Pine Tree 01 B 株提取两根带完整针叶的主枝。用法见 COASTAL_PINES.md。"""

import argparse
import json
from datetime import datetime
from math import radians
from pathlib import Path

import bpy
import numpy as np
from render_coastal_pines import (
    GAME_ASSETS,
    MODEL,
    PINE_ROOT,
    export_webp,
    material_for,
    prepare_texture,
    read_buffer,
    setup_scene,
)

# B 株的 bark、twig 两个网格共用同一坐标系。以下三角面序号从 0 开始，右端不含。
# bark 中先选主枝，再选从它分出的次级枝。twig 中先选枝梢，再选附着在侧面的针叶簇。
BOUGHS = {
    "pine-bough": {
        "bark": ((1640, 1770), (9294, 9678)),
        "twig": ((448097, 480420), (2629731, 2749070)),
    },
    "pine-bough-fork": {
        "bark": ((2430, 2570), (11406, 11934)),
        "twig": ((618946, 657451), (3294685, 3470320)),
    },
}


def extract(document, geometry, part, ranges):
    primitives = document["meshes"][1]["primitives"]
    primitive = next(
        entry
        for entry in primitives
        if document["materials"][entry["material"]]["name"] == f"{MODEL}_{part}"
    )
    fields = primitive["attributes"]
    indices = read_buffer(document, geometry, primitive["indices"]).reshape(-1, 3)
    faces = np.vstack([indices[first:last] for first, last in ranges])
    vertices, triangles = np.unique(faces.ravel(), return_inverse=True)
    original = read_buffer(document, geometry, fields["POSITION"])[vertices]
    uv = read_buffer(document, geometry, fields["TEXCOORD_0"])[faces.ravel()]
    uv[:, 1] = 1 - uv[:, 1]
    return original, triangles.astype("i4"), uv


def add_branch(document, geometry, workspace, name, scene):
    sections = BOUGHS[name]
    bark = extract(document, geometry, "bark", sections["bark"])
    twig = extract(document, geometry, "twig", sections["twig"])
    # 主枝每个横截面由五个顶点构成，相邻截面间有十个三角面。
    first, last = sections["bark"][0]
    tip = (last - first) // 10 * 5
    root = bark[0][:5].mean(axis=0)
    right, _, back = bark[0][tip : tip + 5].mean(axis=0) - root
    reach = np.hypot(right, back)
    for part, (original, triangles, uv) in (("bark", bark), ("twig", twig)):
        # 让枝条纵轴向右，枝根居于三维原点。枝干和针叶采用相同的连续弯曲。
        dx, up, dz = (original - root).T
        x = (right * dx + back * dz) / reach
        y = (back * dx - right * dz) / reach
        if name == "pine-bough":
            z = up - 0.36 * x + 0.092 * x**2 - 0.10 * np.sin(x)
        else:
            z = up - 0.99 * (1 - np.exp(-2.2 * x)) + 0.01 * x**2
        vertices = np.column_stack((x, y, z))
        if np.any(vertices.min(0) < [-0.15, -1.59, -0.59]) or np.any(
            vertices.max(0) > [3.83, 1.59, 1.39]
        ):
            raise ValueError(f"{name} 的 {part} 网格超出相机边界，请核对 B 株数据")

        mesh = bpy.data.meshes.new(part)
        mesh.vertices.add(len(vertices))
        mesh.vertices.foreach_set("co", vertices.ravel())
        mesh.loops.add(len(triangles))
        mesh.loops.foreach_set("vertex_index", triangles)
        mesh.polygons.add(len(triangles) // 3)
        mesh.polygons.foreach_set(
            "loop_start", np.arange(0, len(triangles), 3, dtype="i4")
        )
        mesh.uv_layers.new(do_init=False).uv.foreach_set("vector", uv.ravel())
        mesh.update(calc_edges=True)
        if part == "bark":
            mesh.polygons.foreach_set(
                "use_smooth", np.ones(len(mesh.polygons), dtype=bool)
            )
        mesh.materials.append(material_for(part, workspace))
        scene.collection.objects.link(bpy.data.objects.new(part, mesh))


def render(name, scene, originals, output):
    # 两个视角都覆盖 x ∈ [-0.16, 3.84] m，每米 200 像素。
    camera = scene.camera
    camera.data.ortho_scale = 4
    scene.render.resolution_x = 800
    for suffix in ("", "-top"):
        if suffix == "-top":
            scene.render.resolution_y = 640
            camera.location = (1.84, 0, 12)
            camera.rotation_euler = (0, 0, 0)
        else:
            scene.render.resolution_y = 400
            camera.location = (1.84, -12, 0.4)
            camera.rotation_euler = (radians(90), 0, 0)
        original = originals / f"{name}{suffix}.png"
        if original.exists():
            raise FileExistsError(original)
        scene.render.filepath = str(original)
        bpy.ops.render.render(write_still=True)
        export_webp(original, output / f"{name}{suffix}.webp")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, required=True, help="空白临时目录")
    parser.add_argument("--source", type=Path, default=PINE_ROOT / MODEL)
    snapshot = datetime.now().strftime("%Y%m%d-%H%M%S")
    parser.add_argument(
        "--originals", type=Path, default=PINE_ROOT / "PineBoughs" / snapshot
    )
    parser.add_argument("--output", type=Path, default=GAME_ASSETS)
    args = parser.parse_args()
    args.originals.mkdir(parents=True, exist_ok=True)
    args.output.mkdir(parents=True, exist_ok=True)
    for kind in ("bark_diff", "twig_diff", "twig_alpha"):
        prepare_texture(args.source / f"{MODEL}_{kind}_1k.jpg", args.workspace)
    document = json.loads((args.source / f"{MODEL}.gltf").read_text())
    for name in BOUGHS:
        scene = setup_scene()
        scene.cycles.samples = 32
        add_branch(document, args.source / f"{MODEL}.bin", args.workspace, name, scene)
        render(name, scene, args.originals, args.output)


if __name__ == "__main__":
    main()
