"""地下结构、坡地分隔带和桥位实体的合成小场景回归。"""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np

from bore_checks import exterior_clearance, verify_bents
from medians import median_mesh, paired_edges
from portal_supports import transforms
from rendered import FaceIndex


class Valley:
    def heights(self, points):
        return np.full(len(points), 3.0)


class MedianTests(unittest.TestCase):
    def test_fill_requires_two_parallel_ground_roads(self):
        def road(x):
            rows = [[x, 860 + k * 5, k * 500, k * 500, 0] for k in range(10)]
            return dict(width=3.94, points=np.asarray(rows).ravel())

        streets = [road(0), road(840)]
        plan = dict(omit=[], flags=[0] * 20, delta=[0] * 20)
        pairs = list(paired_edges(streets, plan, Valley()))
        self.assertEqual(len(pairs), 1)
        self.assertEqual(pairs[0][0], [0, 1])
        np.testing.assert_allclose(np.diff(pairs[0][1][:, :, 0], axis=1), 4.46, atol=0.005)
        streets[1]["bridge"] = True
        self.assertEqual(list(paired_edges(streets, plan, Valley())), [])
        streets[1]["bridge"] = False
        plan["flags"] = [16] * 20
        self.assertEqual(list(paired_edges(streets, plan, Valley())), [])

    def test_fill_follows_unequal_edges_and_returns_to_ground(self):
        x, z = np.meshgrid(np.linspace(-3.0, 3.0, 7), np.arange(0.0, 40.1, 5.0))
        points = np.stack((x, z), axis=-1)
        road = np.tile([7.5, 9.0], (len(points), 1))
        vertices, faces, attributes = median_mesh(
            points, road, np.zeros_like(x), np.full(len(x), 8.0), z[:, 0]
        )
        y = vertices[:, 1].reshape(x.shape)
        self.assertTrue(np.all(y[[0, -1]] < 0))
        self.assertTrue(np.all(y[:, [0, -1]] < 0))
        np.testing.assert_allclose(y[4, [1, -2]], [7.21, 8.71], atol=0.002)
        self.assertTrue(np.all((attributes[:, 1] >= 0) & (attributes[:, 1] <= 1)))
        a, b, c = vertices[faces].transpose(1, 0, 2)
        self.assertTrue(np.all(np.cross(b - a, c - a)[:, 1] > 0))

    def test_bent_under_upper_deck_must_appear_in_actual_batches(self):
        road = FaceIndex(np.asarray([[[-2, 15, -3], [3, 15, -3], [0, 15, 3]]], float))
        footing = [0, 7200, 0, 130000, 1350, 13000, 1750, 0]
        with TemporaryDirectory() as folder:
            filename = Path(folder) / "street.rendered"
            with filename.open("wb") as stream:
                np.array([2, 0, 1, 0], "<u4").tofile(stream)
                transforms([footing]).astype("<f4").tofile(stream)
            bents = [[1, 2, [footing]]]
            self.assertEqual(verify_bents(filename, road, bents)["missing"], 0)
            footing[2] += 250
            self.assertEqual(verify_bents(filename, road, bents)["missing"], 1)

    def test_ground_beam_can_foul_the_lower_monorail_gear(self):
        with TemporaryDirectory() as folder:
            filename = Path(folder) / "street.rendered"
            corridor = Path(folder) / "rail.corridor"
            with filename.open("wb") as stream:
                np.array([2, 0, 1, 0], "<u4").tofile(stream)
                transforms([[0, 8400, 0, 0, 2500, 500, 750, 1]]).astype("<f4").tofile(stream)
            for kind, conflicts in ((0, 0), (1, 1)):
                np.array([kind, 1, 100, -3, 10, -3, 3, 10, -3, 0, 10, 3], "<f8").tofile(corridor)
                report = exterior_clearance(filename, corridor)
                self.assertEqual(report["tested"], 1)
                self.assertEqual(report["conflicts"], conflicts)
