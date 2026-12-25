"""核对高路堤两侧的接地、叠放、草被和跨街区共边。"""

from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np
import shapely as sh

from bank_contacts import ground_trace, inset_ends, seat_banks
from bank_profiles import RoadBank, cross_sections, mesh, shape
from portal_checks import unpack
from portal_pack import Neighborhoods
from verge_banks import open_lengths, sections


class Banks(unittest.TestCase):
    def test_strips_share_exact_positions_and_one_plant(self):
        rows = np.array(
            [
                [-14005, -3720, -14005, -13770, 252000, 251400, 249000, 247000, 246000, 45],
                [-9500, -3720, -9500, -13770, 252500, 251500, 249000, 247000, 246000, 179],
                [-5400, -3720, -5400, -13770, 253000, 251500, 249000, 247000, 246000, 37],
            ]
        )
        xyz, faces, plants = mesh(rows)
        self.assertEqual(len(faces), 16)
        self.assertAlmostEqual(xyz[1, 2], -6.031, places=5)
        self.assertEqual(plants.tolist(), [7])
        a, b, c = xyz[faces].transpose(1, 0, 2)
        self.assertTrue(np.all(np.cross(b - a, c - a)[:, 1] > 0))
        tiles = {
            "west": dict(c=[-30, -20, -9.5, -20, -30, 0, -9.5, 0]),
            "east": dict(c=[-9.5, -20, 10, -20, -9.5, 0, 10, 0]),
        }
        sites = {}
        Neighborhoods(tiles, sites).append_profiles(xyz, rows)
        self.assertEqual(len(sites), 2)
        blocks, groups, rooted, supports = unpack(dict(sites=sites))
        self.assertEqual(blocks, 2)
        self.assertEqual(len(supports), 0)
        np.testing.assert_array_equal(rooted, xyz[plants])
        np.testing.assert_array_equal(groups["soil"], xyz[faces])
        self.assertEqual(rows[1, 9], 179)

    def test_slope_preserves_clearance_and_original_ends(self):
        x = np.linspace(0, 50, 11)
        inner = np.column_stack([x, np.zeros_like(x)])
        outer = inner + [0, -11]
        coords = cross_sections(inner, outer)
        base = np.full((len(x), 5), 170.0)
        lane = np.full(len(x), 177.0)
        vertices, _, rows = shape(coords, base, lane, np.full(len(x), 11.0))
        y = vertices[:, 1].reshape(-1, 5)
        self.assertTrue(np.all(y[:, 0] < lane - 0.44))
        self.assertTrue(np.all(y[[0, -1]] < base[[0, -1]]))
        self.assertTrue(np.all(y[:, -1] < base[:, -1]))
        self.assertGreater(y[5, 0], 175)
        self.assertEqual(rows[[0, -1], 9].tolist(), [0, 0])
        self.assertTrue(np.any(rows[:, 9] > 20))

    def test_depression_between_two_ground_samples_is_not_missed(self):
        # 坡脚两端原来有 26 厘米埋深，中间一道沟仍会留下 1.74 米悬空。
        ground = np.array([[x, y, z] for x, y in [(0, 10), (5, 8), (10, 10)] for z in [0, -5]])
        triangles = [[0, 2, 1], [1, 2, 3], [2, 4, 3], [3, 4, 5]]
        profiles = np.array([[x, 0, x, -4800, 9740, 9740, 9740, 9740, 9740, 0] for x in (0, 10000)])
        vertices, faces, _ = mesh(profiles)
        candidate = RoadBank(
            sh.box(0, -4.8, 10, 0),
            vertices,
            faces,
            profiles,
            np.full(2, 11),
            np.full(2, 4.8),
            10,
            np.full((2, 5), 10),
        )
        with TemporaryDirectory() as folder:
            ground_file = Path(folder) / "site.ground"
            with ground_file.open("wb") as stream:
                np.array([6, 4], "<u4").tofile(stream)
                ground.astype("<f4").tofile(stream)
                np.asarray(triangles, "<u4").tofile(stream)
            samples = vertices[[4, 9]][None]
            depth, gap, _ = ground_trace(ground_file, samples)
            self.assertAlmostEqual(float(depth[0]), -1.74, places=5)
            self.assertLess(float(gap[0]), 0.00001)
            stats = Counter()
            self.assertEqual(len(seat_banks([candidate], ground_file, stats)), 1)
            self.assertEqual(stats["settledEdges"], 1)
            depth, _, _ = ground_trace(ground_file, vertices[[4, 9]][None])
            self.assertGreaterEqual(float(depth[0]), 0.114)
            self.assertTrue(np.all(profiles[:, 4] == 9740))

    def test_slanted_shoulder_insets_only_the_uncovered_tip(self):
        # 斜交路肩在重庆 5、9 号线共用地块上漏出约 15 毫米。
        rows = np.array(
            [
                [x, z, x + 4000, z - 3000, 9700, 9400, 9000, 8300, 8000, 40]
                for x, z in ((-3000, -4000), (0, 0), (3000, 4000))
            ]
        )
        adjusted = inset_ends(rows, 0.0156, 0.0149)
        np.testing.assert_array_equal(adjusted[:, :2], [[-2985, -3980], [0, 0], [2985, 3980]])
        np.testing.assert_array_equal(adjusted[:, 2:], rows[:, 2:])
        np.testing.assert_array_equal(inset_ends(rows, 0.006, 0), rows)
        np.testing.assert_array_equal(inset_ends(rows, 4.96, 7.0), rows)
        np.testing.assert_array_equal(rows[0, :2], [-3000, -4000])

    def test_overlapping_end_only_removes_the_occupied_part(self):
        inner = np.column_stack((np.arange(6) * 5, np.zeros(6)))
        coords = cross_sections(inner, inner + [0, -7])
        free = list(open_lengths(coords, [sh.box(19, -6, 26, 4)]))
        self.assertEqual(free, [slice(0, 4)])

    def test_coincident_ramps_at_different_elevations_remain_separate(self):
        segments = []
        for height in (0, 8000):
            for x in (0, 2048):
                segments.append([[x, 0, height], [x + 2048, 0, height]])
        _, levels, _, links = sections(np.array(segments))
        self.assertEqual(links.tolist(), [True, True, False, True, True])
        self.assertEqual(set(levels), {0, 8})


if __name__ == "__main__":
    unittest.main()
