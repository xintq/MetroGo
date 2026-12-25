"""核对跨分片的建筑串、楼高表和原始文件校验。"""

import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import orjson

from west_atlas import FILES, features, link_heights, verified_chunks


def blocks(raw, size):
    for offset in range(0, len(raw), size):
        yield raw[offset : offset + size]


class BuildingAtlasTests(unittest.TestCase):
    def test_features_survive_line_and_identifier_splits(self):
        first = b'{ "type": "Feature", "properties": {"id":"a"} }'
        last = b'{ "type": "Feature", "properties": {"id":"b"} }'
        rows = b'{"type": "FeatureCollection", "features":[\r\n' + first + b",\r\n" + last
        for width in (1, 2, 5, 23, len(rows)):
            self.assertEqual(list(features(blocks(rows, width))), [first, last])
            self.assertEqual(list(features(blocks(rows + b"\n]}\n", width))), [first, last])

    def test_only_selected_buildings_receive_their_own_heights(self):
        heights = {
            "ours111CHN": {"height": 11.7, "confidence": 0.9},
            "ours112CHN": {"height": 7.3, "confidence": 0.7},
            "ours113CHN": {"height": 4.1},
        }
        selected = {"ours111CHN", "ours113CHN", "absent"}
        raw = orjson.dumps(heights)
        for width in range(1, len(raw) + 1):
            filtered, total = link_heights(blocks(raw, width), selected)
            self.assertEqual(total, 3)
            self.assertEqual(filtered, {key: heights[key] for key in selected if key in heights})
        with self.assertRaises(ValueError):
            link_heights([b"[]"], selected)
        with self.assertRaises(ValueError):
            link_heights([raw[:-1]], selected)

    def test_offsets_are_numeric_and_corrupt_chunks_stop_extraction(self):
        content = b"abc123456789xyz"
        info = ("local", len(content), hashlib.sha256(content).hexdigest())
        with TemporaryDirectory() as folder, patch.dict(FILES, {"small": info}):
            base = Path(folder)
            (base / "0.chunk").write_bytes(content[:3])
            (base / "3.chunk").write_bytes(content[3:12])
            (base / "12.chunk").write_bytes(content[12:])
            self.assertEqual(b"".join(verified_chunks(base, "small")), content)
            (base / "12.chunk").write_bytes(b"zz!")
            with self.assertRaisesRegex(ValueError, "校验"):
                list(verified_chunks(base, "small"))
            (base / "3.chunk").unlink()
            with self.assertRaisesRegex(ValueError, "下一分片"):
                list(verified_chunks(base, "small"))


if __name__ == "__main__":
    unittest.main()
