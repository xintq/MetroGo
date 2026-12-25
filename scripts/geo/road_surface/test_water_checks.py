"""检查实际水岸交线和高桩承台，不用整条道路的包围框代替相交部分。"""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np
import shapely as sh

from rendered import FaceIndex
from water_checks import road_and_quay, water_heights


def deck(start, end, level, grade=0.0):
    a, b = [start, level, -1.0], [start, level, 1.0]
    top = level + (end - start) * grade
    c, d = [end, top, -1.0], [end, top, 1.0]
    return np.array([[a, c, b], [c, d, b]], dtype=float)


class WaterfrontTests(unittest.TestCase):
    def test_slope_checks_new_shoreline_vertices(self):
        road = FaceIndex(deck(0.0, 10.0, 2.0, 0.1))
        water = sh.box(2.0, -0.75, 4.0, 0.75)
        cut = water_heights(road, 2.1, water)
        self.assertAlmostEqual(cut["minimum"], 0.1)
        self.assertAlmostEqual(cut["area"], 3.0)
        self.assertGreater(cut["low"], 0)
        self.assertEqual(water_heights(road, 2.0, water)["low"], 0)

    def test_island_and_shoreline_contact_are_not_submerged_paving(self):
        road = FaceIndex(deck(0.0, 10.0, 1.0))
        island = sh.box(-2.0, -2.0, 12.0, 2.0)
        water = sh.box(-4.0, -4.0, 14.0, 4.0).difference(island)
        self.assertIsNone(water_heights(road, 7.0, water))
        self.assertIsNone(water_heights(road, 7.0, sh.box(10.0, -2.0, 12.0, 2.0)))

    def test_ramp_and_quay_use_the_overlap_only(self):
        with TemporaryDirectory() as folder:
            plate = Path(folder) / "landing.quay"
            deck(3.0, 6.0, 4.0).astype("<f4").tofile(plate)
            road = FaceIndex(deck(0.0, 10.0, 3.8, 0.12))
            result = road_and_quay(road, plate)
            self.assertAlmostEqual(result["minimum"], 0.16)
            self.assertAlmostEqual(result["maximum"], 0.52)
            self.assertAlmostEqual(result["area"], 6.0)
            self.assertEqual(result["buried"] + result["detached"], 0)
            slope = FaceIndex(deck(0.0, 10.0, 2.8, 0.38))
            invalid = road_and_quay(slope, plate)
            self.assertGreater(invalid["buried"], 0)
            self.assertGreater(invalid["detached"], 0)

    def test_invalid_quay_or_unrelated_structure_cannot_support_a_road(self):
        with TemporaryDirectory() as folder:
            plate = Path(folder) / "landing.quay"
            road = FaceIndex(deck(0.0, 10.0, 1.0))
            deck(3.0, 3.0, 0.8).astype("<f4").tofile(plate)
            with self.assertRaisesRegex(ValueError, "顶面模型无效"):
                road_and_quay(road, plate)
            deck(11.0, 12.0, 0.8).astype("<f4").tofile(plate)
            with self.assertRaisesRegex(ValueError, "承台上没有道路"):
                road_and_quay(road, plate)
