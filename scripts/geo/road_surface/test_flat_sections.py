"""连续平坡可能跨过多个道路编号，不能穿过立交、支路或已调坡的接缝。"""

import unittest

import numpy as np

from flat_sections import driving, windows


def section(start, end, *, height=0.0, bridge=False, one=False):
    a, b = start * 100, end * 100
    points = [a, height * 100, 0, 0, 0, b, height * 100, 0, abs(b - a), 0]
    return dict(points=points, one=one, bridge=bridge)


def flat_runs(roads):
    plan = dict(omit=[], delta=[0] * (2 * len(roads)))
    return list(driving(dict(roads=roads), plan))


class FlatSections(unittest.TestCase):
    def test_short_pieces_assemble_in_both_directions(self):
        labels, points = flat_runs([section(0, 20), section(45, 20), section(45, 60)])[0]
        self.assertEqual(labels, [(0, 0, 1), (1, 1, 0), (2, 0, 1)])
        np.testing.assert_array_equal(points[:, 0], [0, 20, 45, 60])
        self.assertEqual(len(list(windows(points))), 1)

    def test_stop_at_fork_level_change_or_bridge(self):
        for following in (
            [section(40, 70), section(40, 80)],
            [section(40, 80, height=0.45)],
            [section(40, 80, bridge=True)],
            [section(80, 40, one=True)],
        ):
            self.assertFalse(flat_runs([section(0, 40, one=True)] + following))

    def test_ignore_grade_between_two_flat_sections(self):
        roads = [section(0, 32), section(32, 54), section(54, 88, height=1.0)]
        roads[1]["points"][6] = 100
        self.assertFalse(flat_runs(roads))

    def test_long_road_needs_no_neighbour(self):
        label, points = flat_runs([section(0, 155)])[0]
        self.assertEqual(label, (0, 0, 1))
        self.assertEqual(len(list(windows(points))), 4)
