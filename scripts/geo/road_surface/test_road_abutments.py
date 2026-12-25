"""不依赖城市地图的桥头、下穿道路与墙脚接地测试。"""

from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest

import numpy as np
from scipy.spatial import cKDTree

from rendered import FaceIndex
from road_abutments import abutment_rows, free_space, paired_walls, verify_foundations


def slab(left, right, level):
    a, b = [left, level, -1.0], [right, level, -1.0]
    c, d = [left, level, 1.0], [right, level, 1.0]
    return np.array([[a, b, c], [c, b, d]])


class ApproachWalls(unittest.TestCase):
    def setUp(self):
        self.sides = np.array(
            [[[x, 7.0, -4.0], [x, 7.0, 0.0], [x, -0.5, -4.0], [x, -0.5, 0.0]] for x in (0.0, 7.0)]
        )
        self.keys = np.array([4, 5])
        self.decks = self.sides[:, 1].copy()

    def test_only_parallel_sides_match(self):
        self.assertEqual(len(list(paired_walls(self.sides, self.keys, self.decks))), 1)
        self.sides[1, 0, 2] *= -1.0
        self.assertEqual(list(paired_walls(self.sides, self.keys, self.decks)), [])

    def test_abutment_needs_a_full_width_road(self):
        full = FaceIndex(slab(0.0, 7.0, 7.0))
        labels, points = abutment_rows(self.sides, self.keys, self.decks, full)
        self.assertEqual(labels.tolist(), [4])
        np.testing.assert_array_equal(points[0], self.decks)
        split = FaceIndex(
            np.vstack([slab(0.0, 3.2, 7.0), slab(3.8, 7.0, 7.0), slab(0.0, 7.0, 1.0)])
        )
        _, missing = abutment_rows(self.sides, self.keys, self.decks, split)
        self.assertEqual(missing.shape, (0, 2, 3))

    def test_lower_road_and_tracks_stop_the_wall(self):
        with TemporaryDirectory() as folder:
            net = SimpleNamespace(
                line="sample",
                survey=Path(folder),
                avenue=np.empty((0, 3)),
                rail_tree=cKDTree([[81.0, 0.0]]),
            )
            points = self.decks[None, :, :]
            bottom = np.full((1, 2), -0.5)
            high = FaceIndex(slab(0.0, 7.0, 7.0))
            self.assertTrue(free_space(net, points, bottom, high)[0])
            both = FaceIndex(np.vstack([high.faces, slab(0.0, 7.0, 0.0)]))
            self.assertFalse(free_space(net, points, bottom, both)[0])
            net.rail_tree = cKDTree([[3.5, 0.0]])
            self.assertFalse(free_space(net, points, bottom, high)[0])

    def test_wall_foot_can_only_continue_clear_of_the_tunnel(self):
        with TemporaryDirectory() as folder:
            net = SimpleNamespace(
                line="sample",
                survey=Path(folder),
                avenue=np.empty((0, 3)),
                rail_tree=cKDTree([[81.0, 0.0]]),
            )
            points = self.decks[None, :, :]
            bottom = np.full((1, 2), 5.0)
            high = FaceIndex(slab(0.0, 7.0, 7.0))
            for level, safe in ((-8.0, True), (2.0, False), (14.0, True)):
                section = np.array([[3.5, level, 0, 640, 350, 0, 1.0, 0.0]], "<f8")
                section.tofile(net.survey / "sample.tunnels")
                self.assertEqual(free_space(net, points, bottom, high, footing=True)[0], safe)
                self.assertFalse(free_space(net, points, bottom, high)[0])


class FootingSamples(unittest.TestCase):
    def test_read_back_both_panels_and_ground(self):
        scene = {"tiles": {"A": {"c": [-1, -2, 9, -2, 9, 2, -1, 2]}}}
        plan = {
            "sites": {
                "A": {
                    "abutments": [0, 6000, 0, -460, 7000, 6000, 0, -460],
                    "wallFeet": [0, 200, 1, -380, 7000, 200, 1, -380],
                }
            }
        }
        with TemporaryDirectory() as folder:
            drawn = Path(folder)
            with (drawn / "sample.rendered").open("wb") as stream:
                np.asarray([1, 0, 8, 4], "<u4").tofile(stream)
                for z, top, base in ((0.0, 6.0, -0.46), (0.001, 0.2, -0.38)):
                    np.asarray([[x, y, z] for y in (top, base) for x in (0.0, 7.0)], "<f4").tofile(
                        stream
                    )
                np.asarray([[0, 1, 2], [2, 1, 3], [4, 5, 6], [6, 5, 7]], "<u4").tofile(stream)
            for floor, gaps in ((0.0, 0), (-0.3, 7), (-0.7, 14)):
                with (drawn / "sample.ground").open("wb") as stream:
                    np.asarray([6, 2], "<u4").tofile(stream)
                    slab(-1.0, 9.0, floor).astype("<f4").tofile(stream)
                    np.arange(6, dtype="<u4").tofile(stream)
                result = verify_foundations(plan, scene, drawn, "sample")
                self.assertEqual(result["vertices"], 14)
                self.assertEqual(result["failures"], gaps)
                self.assertAlmostEqual(result["embedment"], floor + 0.38)
            plan["sites"]["A"]["wallFeet"][2] += 10
            with self.assertRaisesRegex(ValueError, "墙脚与图层不一致"):
                verify_foundations(plan, scene, drawn, "sample")
