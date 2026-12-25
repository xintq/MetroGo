"""只剪取青岛西海岸轨道附近的 GlobalBuildingAtlas 原始轮廓和对应楼高。"""

from argparse import ArgumentParser
import gzip
import hashlib
from pathlib import Path

import numpy as np
import orjson
from scipy.spatial import cKDTree

from survey import origin, read, transform, zone

TILE = "e115_n40_e120_n35"
SOURCE = "https://huggingface.co/datasets/zhu-xlab/"
LOD1 = SOURCE + "GBA.LoD1/resolve/9da24b3a8dce436a7420d5c3589de718d7ba14d6/"
ODBL = SOURCE + "GBA.ODbLPolygon/resolve/ddf775455af217f9909593c090a52e67be887e7a/"
FILES = {
    "open": (
        ODBL + "asiaeast/" + TILE + ".geojson",
        179649375,
        "be449aa27b9bdad46ce2371c930f3fcf3ed001ba8f7684c85a241c582c634e9a",
    ),
    "polygons": (
        LOD1 + "Polygon/asiaeast/" + TILE + ".geojson",
        10487781103,
        "37e3634a07d4c6619d44021dcd3453231668f889d3456f58d733abba0a37310c",
    ),
    "heights": (
        LOD1 + "LoD1/asiaeast/" + TILE + ".json",
        1549396891,
        "75ad3e9592fbc54ce3a64cf51b25c96ff32885f1c40e5db5d42ebab0b730d627",
    ),
}


def verified_chunks(source, layer):
    """支持原始大文件，也支持按字节起点命名的分片。流式校验，不在内存展开整个省域。"""
    _, size, expected = FILES[layer]
    parts = (
        sorted(source.glob("*.chunk"), key=lambda file: int(file.stem))
        if source.is_dir()
        else [source]
    )
    received = 0
    digest = hashlib.sha256()
    for part in parts:
        if source.is_dir() and received != int(part.stem):
            raise ValueError(f"{part.name} 不是下一分片，应从 {received} 字节开始")
        with part.open("rb") as stream:
            while block := stream.read(4 * 1024 * 1024):
                digest.update(block)
                received += len(block)
                yield block
    if received != size or digest.hexdigest() != expected:
        raise ValueError(f"{layer} 资料不完整或校验值不同，共读到 {received} 字节")


def features(chunks):
    # 发布文件每行一条记录，坐标系按数据集说明统一为 3857，包括元数据标为 CRS84 的 ODbL 部分。
    tail = b""
    for block in chunks:
        rows = (tail + block).split(b"\n")
        tail = rows.pop()
        for row in rows:
            if row.startswith(b'{ "type": "Feature",'):
                yield row.rstrip(b" ,\r")
    if tail.startswith(b'{ "type": "Feature",'):
        yield tail.rstrip(b" ,\r")


def link_heights(chunks, selected):
    """高度表是一个大 JSON 字典。只在完整楼高对象后切分，包含分片边界上的编号。"""
    tail = b""
    first = True
    matched = {}
    count = 0
    for block in chunks:
        if first:
            if not block.startswith(b"{"):
                raise ValueError("楼高表的格式发生了变化")
            first = False
            block = block[1:]
        data = tail + block
        end = data.rfind(b"},")
        if end < 0:
            tail = data
            continue
        batch = orjson.loads(b"{" + data[: end + 1] + b"}")
        count += len(batch)
        matched.update((key, batch[key]) for key in selected.intersection(batch))
        tail = data[end + 2 :]
    batch = orjson.loads(b"{" + tail)
    matched.update((key, batch[key]) for key in selected.intersection(batch))
    return dict(sorted(matched.items())), count + len(batch)


def alignment(api):
    line = "qd13"
    base = origin(read(api / "scenes" / (line + ".gz"))["tiles"], zone(line))
    points = read(api / "tracks.json")[line]["d"]
    axis = np.array(points).reshape(-1, 2).cumsum(axis=0) * 0.01 + base
    east, north = transform(zone(line), 3857)(axis[:, 0], -axis[:, 1])
    return np.column_stack((east, north))


def select(polygons, axis):
    # 在投影中略留余量，最终按 UTM 的占地中心距离和轨旁实际可建范围筛选。
    tree = cKDTree(axis)
    left, top = axis.min(axis=0) - 1680
    right, bottom = axis.max(axis=0) + 1680
    rows = {}
    count = 0
    for row in polygons:
        count += 1
        start = row.find(b"[ [ [ ")
        if start >= 0:
            comma = row.index(b",", start)
            x = float(row[start + 6 : comma])
            if not left <= x <= right:
                continue
            y = float(row[comma + 1 : row.index(b"]", comma)])
            if not top <= y <= bottom:
                continue
        item = orjson.loads(row)
        shape = item["geometry"]
        if shape["type"] not in ("Polygon", "MultiPolygon"):
            raise ValueError(shape["type"])
        polygon = shape["coordinates"]
        corner = polygon[0][0] if shape["type"] == "Polygon" else polygon[0][0][0]
        if tree.query(corner[:2])[0] > 1680:
            continue
        properties = item["properties"]
        identity = properties["source"] + properties["id"] + properties["region"]
        if identity in rows and item != rows[identity]:
            raise ValueError("同一建筑编号有不同轮廓 " + identity)
        rows[identity] = item
    if not count:
        raise ValueError("原图中没有识别到建筑，请检查编码")
    return rows, count


def write_extract(root, name, data):
    raw = gzip.compress(orjson.dumps(data), mtime=0)
    with (root / (name + ".json.gz")).open("xb") as stream:
        stream.write(raw)
    return hashlib.sha256(raw).hexdigest()


def main():
    parser = ArgumentParser()
    parser.add_argument("api", type=Path)
    parser.add_argument("open", type=Path)
    parser.add_argument("polygons", type=Path)
    parser.add_argument("heights", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    axis = alignment(args.api)
    links = set()
    products = {}
    for layer in ("open", "polygons", "heights"):
        stream = verified_chunks(getattr(args, layer), layer)
        if layer == "heights":
            rows, count = link_heights(stream, links)
        else:
            rows, count = select(features(stream), axis)
            if links.intersection(rows):
                raise ValueError("不同图层有相同建筑编号")
            links.update(rows)
        checksum = write_extract(args.output, layer, rows)
        url, size, expected = FILES[layer]
        products[layer] = dict(
            url=url,
            bytes=size,
            sha256=expected,
            features=count,
            selected=len(rows),
            extractSHA256=checksum,
        )
        print(layer, count, len(rows), flush=True)
    metadata = dict(
        source="GlobalBuildingAtlas",
        tile=TILE,
        projection="EPSG:3857",
        line="qd13",
        reference="https://github.com/zhu-xlab/GlobalBuildingAtlas",
        licenses={"open": "ODbL 1.0", "polygons": "CC BY-NC 4.0", "heights": "CC BY-NC 4.0"},
        products=products,
        missingHeights=len(links) - products["heights"]["selected"],
    )
    with (args.output / "manifest.json").open("xb") as out:
        out.write(orjson.dumps(metadata, option=orjson.OPT_INDENT_2) + b"\n")


if __name__ == "__main__":
    main()
