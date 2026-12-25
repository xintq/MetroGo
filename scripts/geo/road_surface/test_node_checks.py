"""明确共点的两条来路必须汇入同一层铺装，不能借另一层的接触面通过核查。"""

import unittest

import numpy as np

from node_checks import check_nodes
from rendered import FaceIndex


class JunctionNodeTests(unittest.TestCase):
    def setUp(self):
        self.junction = [9390319, 4182, 5197, 0, 0, 1, 0, 0, 0]
        self.starts = np.array([0, 2, 4])
        self.axes = np.array([[-5, 1, 0], [5, 1, 0], [0, 1, -3], [0, 1, 3]], dtype=float)
        self.lower = np.array([[[-3, 1, -2], [4, 1, -2], [0, 1, 3]]], dtype=float)

    def test_one_surface_for_both_mild_slopes(self):
        self.axes[:, 1] += [-0.31, 0.21, 0.22, -0.02]
        result = check_nodes([self.junction], self.starts, self.axes, FaceIndex(self.lower))
        self.assertEqual(result, dict(count=1, failed=0, peak=0.0, samples=[]))

    def test_a_real_shared_node_cannot_be_a_flyover_or_a_hole(self):
        self.axes[2:, 1] += 6.43
        two = np.vstack([self.lower, self.lower + [0.0, 6.43, 0.0]])
        result = check_nodes([self.junction], self.starts, self.axes, FaceIndex(two))
        self.assertEqual(result["failed"], 1)
        self.assertAlmostEqual(result["peak"], 6.43)
        missing = check_nodes([self.junction], self.starts, self.axes, FaceIndex(self.lower))
        self.assertEqual(missing["failed"], 1)
        self.assertEqual(missing["samples"], [self.junction])

    def test_rejects_wrong_segment_and_wrong_road(self):
        for slot, value in [(2, 4182), (3, -1), (4, 1), (5, 0), (5, 2), (6, -1), (7, 600)]:
            record = self.junction.copy()
            record[slot] = value
            with self.subTest(slot=slot, value=value), self.assertRaises(ValueError):
                check_nodes([record], self.starts, self.axes, FaceIndex(self.lower))
