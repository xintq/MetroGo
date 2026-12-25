"""用 Poly Haven Pine Tree 01 B 株烘焙海岸松和山脊松。用法见 COASTAL_PINES.md。"""

import argparse
import json
import os
from datetime import datetime
from math import cos, radians, sin
from pathlib import Path
from shutil import copyfile
from subprocess import check_output

import bpy
import numpy as np
from mathutils import Vector

MODEL = "pine_tree_01"
SEGMENT_START = 383770564
MAX_BYTES = 199000
SIZES = {"coast": (848, 880), "ridge": (736, 920)}
SOURCE_ROOT = Path(os.environ.get("METRO_SOURCE_DIR") or Path.home() / "MetroGo")
PINE_ROOT = SOURCE_ROOT / "Trees"
GAME_ASSETS = Path(__file__).resolve().parents[2] / "public/world/foliage"


def prepare_texture(original, workspace):
    """以原分辨率保存有限大小的 JPEG 副本，透明度贴图可直接无损复制。"""
    target = workspace / original.name
    if target.exists():
        raise FileExistsError(target)
    if original.stat().st_size <= MAX_BYTES:
        copyfile(original, target)
    else:
        for quality in range(94, 59, -2):
            encoded = check_output(
                ["magick", str(original), "-strip", "-quality", str(quality), "JPEG:-"]
            )
            if len(encoded) <= MAX_BYTES:
                target.write_bytes(encoded)
                break
        else:
            raise ValueError(f"{original} 无法保持清晰度")


def read_buffer(document, geometry, index):
    accessor = document["accessors"][index]
    view = document["bufferViews"][accessor["bufferView"]]
    dtype = {5123: "<u2", 5125: "<u4", 5126: "<f4"}[accessor["componentType"]]
    columns = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[accessor["type"]]
    offset = view["byteOffset"] - SEGMENT_START + accessor.get("byteOffset", 0)
    return np.memmap(
        geometry, dtype=dtype, mode="r", offset=offset, shape=(accessor["count"], columns)
    )


def shape(original, style):
    # 改变树枝朝向，所有材质共用连续形变，避免枝干与针叶分离。
    azimuth = radians(16 if style == "coast" else 156)
    right, up, back = original.T
    x = right * cos(azimuth) + back * sin(azimuth)
    y = right * sin(azimuth) - back * cos(azimuth)
    # 原始树高约 14.8 m。4.5 m 以下只有树干、枯枝与裸根，逐渐减小枝梢形变。
    level = np.clip(up / 14.8, 0, 1)
    radius = np.hypot(x, y)
    angle = np.arctan2(y, x)
    crown = np.clip(up / 4.5, 0, 1) ** 2
    outer = np.minimum(1, radius * 0.62) * crown
    if style == "coast":
        # 放宽上层、压低冠顶。径向二次项让外缘的枝梢略微上扬。
        turn = 0.23 * np.sin(up * 0.73) + 0.10 * outer * np.sin(3 * angle)
        sway = -0.65 * level**1.5 + 0.14 * np.sin(level * 8.1)
        reach = 1.18 + 0.28 * level + 0.08 * outer * np.sin(3 * angle + up * 0.33)
        height = 0.81 * up - 0.37 * level**5
        height += crown * radius * (0.09 * np.sin(2 * angle - up * 0.23) - 0.25 + 0.06 * radius)
        height -= 0.23 * outer * np.cos(up * 1.1 + 0.8 * np.cos(3 * angle))
        depth = 1.17
    else:
        # 迎风的左侧枝条短，背风侧舒展，树干随高度向右弯曲。
        turn = -0.21 * np.sin(level * 6.7) + 0.13 * outer * np.cos(2 * angle + level)
        sway = level * (1.72 + 0.41 * np.sin(level * 6.1))
        reach = 1.04 + 0.21 * np.tanh(x) + 0.09 * np.sin(3 * angle) * outer
        height = 0.90 * up - 0.61 * level**3
        height += (
            crown * radius * (0.11 * np.cos(2 * angle) + 0.07 * radius - 0.24) + 0.13 * x * crown
        )
        height += 0.16 * outer * np.sin(up * 1.24 + 1.3 * np.sin(angle))
        depth = 1.03
    side = sway + reach * (x * np.cos(turn) - y * np.sin(turn))
    front = depth * (y * np.cos(turn) + x * np.sin(turn))
    front += 0.21 * level * np.sin(level * 9.5)
    return np.column_stack((side, front, height))


def material_for(part, workspace):
    # 枯枝没有独立颜色贴图，沿用枝干树皮。
    source = "bark" if part == "dead_branches" else part
    material = bpy.data.materials.new(part)
    nodes = material.node_tree.nodes
    connect = material.node_tree.links.new
    nodes.clear()
    output = nodes.new("ShaderNodeOutputMaterial")
    diffuse = nodes.new("ShaderNodeBsdfDiffuse")
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = bpy.data.images.load(
        str(workspace / f"{MODEL}_{source}_diff_1k.jpg"), check_existing=True
    )
    if part != "twig":
        connect(texture.outputs[0], diffuse.inputs[0])
        connect(diffuse.outputs[0], output.inputs[0])
        return material

    tint = nodes.new("ShaderNodeVectorMath")
    tint.operation = "MULTIPLY"
    tint.inputs[1].default_value = (0.26, 0.97, 0.25)
    connect(texture.outputs[0], tint.inputs[0])
    connect(tint.outputs[0], diffuse.inputs[0])
    alpha = nodes.new("ShaderNodeTexImage")
    alpha.image = bpy.data.images.load(str(workspace / f"{MODEL}_twig_alpha_1k.jpg"))
    alpha.image.colorspace_settings.name = "Non-Color"
    mask = nodes.new("ShaderNodeMixShader")
    transparent = nodes.new("ShaderNodeBsdfTransparent")
    connect(alpha.outputs[0], mask.inputs[0])
    connect(transparent.outputs[0], mask.inputs[1])
    # 让密集针叶的背光面保留林间散射光，亮度与现有 pine 贴图接近。
    scatter = nodes.new("ShaderNodeEmission")
    scatter.inputs[0].default_value = (0.007, 0.015, 0.005, 1.0)
    needles = nodes.new("ShaderNodeAddShader")
    connect(diffuse.outputs[0], needles.inputs[0])
    connect(scatter.outputs[0], needles.inputs[1])
    connect(needles.outputs[0], mask.inputs[2])
    connect(mask.outputs[0], output.inputs[0])
    return material


def add_tree(document, geometry, workspace, style, scene):
    height = None
    for primitive in document["meshes"][1]["primitives"]:
        part = document["materials"][primitive["material"]]["name"].removeprefix(MODEL + "_")
        fields = primitive["attributes"]
        vertices = shape(read_buffer(document, geometry, fields["POSITION"]), style)
        triangles = read_buffer(document, geometry, primitive["indices"]).flatten().astype("i4")
        uv = read_buffer(document, geometry, fields["TEXCOORD_0"])[triangles]
        uv[:, 1] = 1 - uv[:, 1]

        # 针叶含四百多万顶点，直接复制连续缓冲区，避免构造 Python 元组列表。
        mesh = bpy.data.meshes.new(part)
        mesh.vertices.add(len(vertices))
        mesh.vertices.foreach_set("co", vertices.ravel())
        mesh.loops.add(len(triangles))
        mesh.loops.foreach_set("vertex_index", triangles)
        mesh.polygons.add(len(triangles) // 3)
        mesh.polygons.foreach_set("loop_start", np.arange(0, len(triangles), 3, dtype="i4"))
        mesh.uv_layers.new(do_init=False).uv.foreach_set("vector", uv.ravel())
        mesh.update(calc_edges=True)
        if part != "twig":
            mesh.polygons.foreach_set("use_smooth", np.ones(len(mesh.polygons), dtype=bool))
        mesh.materials.append(material_for(part, workspace))
        scene.collection.objects.link(bpy.data.objects.new(part, mesh))
        if part == "twig":
            height = float(vertices[:, 2].max()) / 0.96
            width, pixels = SIZES[style]
            if np.abs(vertices[:, :2]).max() >= height * width / pixels * 0.49:
                raise ValueError(f"{style} 的枝梢超出正交相机安全边界")
            print(
                style,
                "H",
                height,
                "俯视边长/H",
                width / pixels,
                "冠层中位高度/H",
                np.median(vertices[:, 2]) / height,
                "针叶范围",
                vertices.min(0),
                vertices.max(0),
                flush=True,
            )
    if height is None:
        raise ValueError("未找到 twig 针叶网格")
    return height


def setup_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.resolution_percentage = 100
    scene.render.use_persistent_data = True
    scene.render.threads_mode = "FIXED"
    scene.render.threads = 7
    scene.cycles.samples = 12
    scene.cycles.use_denoising = False
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.max_bounces = 1
    scene.cycles.transparent_max_bounces = 16
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.exposure = 1.0
    scene.world = bpy.data.worlds.new("Sky")
    scene.world.color = (0.50, 0.59, 0.72)
    for position, color, strength in [
        ((-4, -5, 8), (1.0, 0.89, 0.72), 3.45),
        ((6, 2, 4), (0.68, 0.80, 1.0), 1.05),
    ]:
        light = bpy.data.lights.new("Sun", "SUN")
        light.energy = strength
        light.angle = radians(10)
        light.color = color
        sun = bpy.data.objects.new("Sun", light)
        sun.rotation_euler = (-Vector(position)).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(sun)
    camera = bpy.data.cameras.new("Orthographic")
    camera.type = "ORTHO"
    scene.camera = bpy.data.objects.new("Camera", camera)
    scene.collection.objects.link(scene.camera)
    return scene


def export_webp(original, output):
    for quality in range(91, 52, -2):
        data = check_output(
            [
                "cwebp",
                "-quiet",
                "-m",
                "5",
                "-q",
                str(quality),
                "-alpha_q",
                "91",
                str(original),
                "-o",
                "-",
            ]
        )
        if len(data) <= MAX_BYTES:
            output.write_bytes(data)
            print(output.name, len(data), "字节，质量", quality, flush=True)
            return
    raise ValueError(f"{output} 需要重新选择分辨率")


def render(style, views, height, scene, originals, output):
    width, pixels = SIZES[style]
    for view in views:
        camera = scene.camera
        scene.render.resolution_x = width
        scene.render.resolution_y = pixels
        camera.data.ortho_scale = height
        if view == "top":
            scene.render.resolution_x = scene.render.resolution_y = 704
            camera.data.ortho_scale = height * width / pixels
            camera.location = (0, 0, 32)
            camera.rotation_euler = (0, 0, 0)
        elif view == "cross":
            camera.location = (32, 0, height * 0.48)
            camera.rotation_euler = (radians(90), 0, radians(90))
        else:
            camera.location = (0, -32, height * 0.48)
            camera.rotation_euler = (radians(90), 0, 0)
        suffix = "" if view == "front" else "-" + view
        name = f"pine-{style}{suffix}"
        source_file = originals / (name + ".png")
        if source_file.exists():
            raise FileExistsError(source_file)
        scene.render.filepath = str(source_file)
        bpy.ops.render.render(write_still=True)
        export_webp(source_file, output / (name + ".webp"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--workspace", type=Path, required=True, help="空白临时目录，存放四张 JPEG 工作副本"
    )
    parser.add_argument("--source", type=Path, default=PINE_ROOT / MODEL)
    snapshot = datetime.now().strftime("%Y%m%d-%H%M%S")
    parser.add_argument(
        "--originals",
        type=Path,
        default=PINE_ROOT / "CoastalPines" / snapshot,
        help="保留新渲染的 PNG 原图",
    )
    parser.add_argument(
        "--output", type=Path, default=GAME_ASSETS, help="写入或更新六张游戏贴图的目录"
    )
    parser.add_argument("--styles", nargs="+", choices=list(SIZES), default=list(SIZES))
    views = ["front", "cross", "top"]
    parser.add_argument("--views", nargs="+", choices=views, default=views)
    args = parser.parse_args()
    args.originals.mkdir(parents=True, exist_ok=True)
    args.output.mkdir(parents=True, exist_ok=True)
    for kind in ("trunk_b_diff", "bark_diff", "twig_diff", "twig_alpha"):
        prepare_texture(args.source / f"{MODEL}_{kind}_1k.jpg", args.workspace)
    document = json.loads((args.source / f"{MODEL}.gltf").read_text())
    for style in args.styles:
        scene = setup_scene()
        height = add_tree(document, args.source / f"{MODEL}.bin", args.workspace, style, scene)
        render(style, args.views, height, scene, args.originals, args.output)


if __name__ == "__main__":
    main()
