"""正反向索引、地面衔接与坡脚检查的小型回归用例。"""

from itertools import product
import unittest

import numpy as np

from rendered import FaceIndex, intersect
from site_banks import boundary, land_grid, lower_to_clear
from surfaces import compare


class ContactTests(unittest.TestCase):
    def test_crossed_slopes_keep_extremes_for_both_vertex_orders(self):
        # 两片坡面在内部相交，四种索引组合都必须检出，不能把背向的面当成空白。
        street = np.array([[[0, 7, 0], [4, 9, 0], [0, 7, 4]]], dtype=float)
        bank = np.array([[[1, 8, 0], [5, 8, 0], [1, 8, 4]]], dtype=float)
        index = np.array([0])
        for a, b in product([1, -1], repeat=2):
            area, low, high = compare(street[:, ::a], bank[:, ::b], index, index)
            self.assertAlmostEqual(area[0], 4.5)
            self.assertAlmostEqual(low[0], -0.5)
            self.assertAlmostEqual(high[0], 1.0)

    def test_overlap_is_lowered_even_when_first_visible_vertex_is_outside(self):
        street = FaceIndex(np.array([[[1, 7, 0], [4, 7, 0], [1, 7, 3]]], dtype=float))
        bank = np.array([[0, 7.8, 0], [0, 7.7, 4], [4, 7.8, 0]], dtype=float)
        faces = np.array([[0, 1, 2]])
        lower_to_clear(bank, faces, street)
        _, _, area, low, _ = intersect(bank[faces], street)
        self.assertAlmostEqual(float(area.sum()), 4.5)
        self.assertGreaterEqual(float(low.min()), 0.1169)

    def test_shared_ground_has_one_cell_at_a_landing(self):
        samples = np.array([[0, 30, 0], [2, 30, 0], [4, 30, 0]])
        points, faces = land_grid([samples, samples[::-1]])
        plain, expected = land_grid([samples])
        np.testing.assert_array_equal(points, plain)
        np.testing.assert_array_equal(faces, expected)
        self.assertEqual(len(faces[::2]), len(np.unique(faces[::2], axis=0)))
        self.assertTrue(len(boundary(faces)) > 0)


if __name__ == "__main__":
    unittest.main()
