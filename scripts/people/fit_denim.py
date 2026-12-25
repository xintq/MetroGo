"""将牛仔外套男乘客的手部肤色与新头像的脸颊色配准。"""
import argparse
from pathlib import Path

import cv2
import networkx as nx
import numpy as np

from fit_local_portrait import LIMIT, save_webp
from school_uniform import Model


CHEEK_RGB = np.array([212, 149, 117])


def hand_masks(model, shape):
    mesh = model.mesh(0)
    joints = model.doc['skins'][0]['joints']
    names = [model.doc['nodes'][joint]['name'].split()[-1] for joint in joints]
    fingers = np.array([name.startswith('Finger') for name in names])
    hands = fingers | (np.array(names) == 'Hand')
    weights = mesh['WEIGHTS_0']
    bone_ids = mesh['JOINTS_0']
    hand_weight = (hands[bone_ids] * weights).sum(axis=1)
    finger_weight = (fingers[bone_ids] * weights).sum(axis=1)

    # 袖口和表带也受手骨影响。只选含指骨且一直延伸至腕部的两个独立 UV 岛。
    triangles = mesh['indices'].reshape(-1, 3)
    graph = nx.Graph()
    graph.add_edges_from(triangles[:, [0, 1]])
    graph.add_edges_from(triangles[:, [1, 2]])
    selected = np.zeros(len(weights), bool)
    for component in nx.connected_components(graph):
        vertices = list(component)
        if finger_weight[vertices].max() > .5 and hand_weight[vertices].min() >= .49:
            selected[vertices] = True

    uv = np.rint(mesh['TEXCOORD_0'] * shape[::-1] - .5).astype(np.int32)
    skin = np.zeros(shape, np.uint8)
    other = np.zeros_like(skin)
    for face in triangles:
        region = skin if selected[face[0]] else other
        cv2.fillConvexPoly(region, uv[face], 1)

    # 在未使用的纹理边缘补齐 5 像素，防止远景纹理过滤产生深色接缝。
    border = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))
    padded = cv2.dilate(skin, border)
    if cv2.connectedComponents(skin)[0] != 3 or (padded & other).any():
        raise ValueError('两手的贴图区域没有与其他材质完全分离')
    return skin.astype(bool), padded.astype(bool)


def fit(rig, source, output):
    if source.stat().st_size > LIMIT:
        raise ValueError('需要小于 199000 字节的独立副本')
    body = cv2.imread(str(source))
    if body is None or body.shape[:2] != (1024, 1024):
        raise ValueError('此校色曲线只适用于 1024 × 1024 的牛仔外套贴图')
    skin, padded = hand_masks(Model(rig), body.shape[:2])
    original = np.median(body[skin, ::-1], axis=0)

    # 以平滑亮度控制增量，将增量加到原像素，保留指甲、关节和掌纹的细节。
    gray = cv2.cvtColor(body, cv2.COLOR_BGR2GRAY).astype(np.float32)
    brightness = cv2.bilateralFilter(gray, 7, 12, 1.2)[padded]
    # 原手背偏暗，手心已经很亮，按这张贴图的暗部、中间调和高光分段提亮。
    levels = [0, 35, 55, 79, 115, 155, 205, 255]
    shifts = np.array([
        [0, 0, 0], [72, 51, 39], [94, 69, 55], CHEEK_RGB - original,
        [72, 63, 54], [44, 45, 38], [12, 19, 21], [0, 0, 0],
    ])
    adjusted = body[padded, ::-1] + np.column_stack([
        np.interp(brightness, levels, shift) for shift in shifts.T
    ])
    adjusted += CHEEK_RGB - np.median(adjusted[skin[padded]], axis=0)
    body[padded] = np.rint(adjusted[:, ::-1]).clip(0, 255).astype(np.uint8)
    save_webp(output, body)
    encoded = cv2.imread(str(output))
    print('手部像素数', skin.sum(), '原 RGB', original,
          '编码后 RGB', np.median(encoded[skin, ::-1], axis=0))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('rig', type=Path)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    fit(args.rig, args.source, args.output)
