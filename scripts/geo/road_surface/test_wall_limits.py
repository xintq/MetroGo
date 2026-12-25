"""斜交高架的边板、下穿道路的压顶及零水平面积的竖墙。"""

import unittest

import numpy as np
import shapely as sh

from cuttings import retaining
from rendered import FaceIndex
from shoulder import joins_at_end
from wall_checks import check_walls
from wall_limits import limit_cut_walls, over_traffic


def lane(height=0.0, slope=0.0):
    a, b, c, d = [[x, height + slope * x, z] for x, z in ((0, 0), (12, 0), (12, 5), (0, 5))]
    return FaceIndex(np.asarray([[a, b, c], [c, d, a]], float))


class WallLimits(unittest.TestCase):
    def test_corner_triangles_only_touch_the_end(self):
        edges = np.tile([[0.0, 0.0], [4.0, 0.0]], (4, 1, 1))
        faces = np.array(
            [
                [[0, 0], [-4, 1], [-1, -3]],
                [[4, 0], [5, 2], [6, 1]],
                [[4, 0], [3, 0.5], [6, -1]],
                [[4, 0.14], [6, 2], [5, 1]],
            ],
            float,
        )
        np.testing.assert_array_equal(joins_at_end(edges, faces), [True, True, False, False])

    def test_vertical_wall_across_sloping_lane(self):
        paving = lane(10, -0.07)
        # 俯视投影为一条直线。三角形的三个点都在道路以外，中间仍会横截车道。
        wall = np.array([[[5.0, 7.0, -2.0], [5.0, 18.0, -2.0], [5.0, 12.0, 8.0]]])
        tests, _, faces, spans = check_walls(wall, paving)
        self.assertEqual(tests, 2)
        self.assertEqual(len(faces), 2)
        self.assertEqual(spans[:, 3].max(), 0.0)
        self.assertGreater(spans[:, 0].sum(), 4.8)
        self.assertAlmostEqual(spans[:, 1].min(), 0.04)
        self.assertAlmostEqual(spans[:, 2].max(), 4.2)

    def test_upper_level_and_shared_kerb_clear(self):
        paving = lane()
        walls = np.array(
            [
                [[0, 0, 0], [12, 0, 0], [0, 3, 0]],
                [[4, 4.25, 0], [4, 4.75, 0], [4, 4.35, 5]],
                [[5, -3, 1], [4, -1, 4], [6, 0, 4]],
            ],
            float,
        )
        self.assertEqual(len(check_walls(walls, paving)[1]), 0)

    def test_only_the_overhanging_side_needs_a_deck(self):
        paving = lane()
        edge = np.array([[[3, z], [6, z]] for z in (-0.12, -0.33, 1.0, 1.0)])
        top = np.array([[6, 6], [6, 6], [6, 6], [0, 0]], float)
        bottom = np.array([[-2, -2], [-2, -2], [5.1, 5.1], [-1, -1]], float)
        result = over_traffic(paving, paving.tree, edge, top, bottom, 0.19)
        np.testing.assert_array_equal(result, [True, False, False, False])

    def test_cut_wall_crown_follows_upper_level(self):
        paving = lane(8.0, 0.03)
        rows = np.array(
            [
                [[4, -3, 0, 11], [4, -1, 0, 11]],
                [[4, -1, 0, 11], [4, 2, 0, 11]],
                [[4, 2, 8.1, 11], [4, 8, 8.1, 11]],
            ],
            float,
        )
        count = limit_cut_walls(rows, paving, paving.tree)
        self.assertEqual(count, 2)
        self.assertEqual(rows[0, 1, 3], rows[1, 0, 3])
        self.assertLess(rows[1, 1, 3], 8.0)
        self.assertEqual(rows[2, 0, 3], 11.0)

    def test_upper_edge_cannot_spawn_wall_in_lower_traffic(self):
        points = np.array([[[0, 0, 1, 9], [6, 0, 1.6, 9], [4, 1, 1, 9]]], float)
        heights = np.array([[[0, 1, 0], [6, 1.6, 0]]], float)
        outline = sh.STRtree(sh.linestrings(heights[:, :, [0, 2]]))
        sizes = np.array([3])
        self.assertEqual(len(retaining(points, sizes, outline, heights)), 1)
        heights[:, :, 1] += 6
        self.assertEqual(len(retaining(points, sizes, outline, heights)), 0)


if __name__ == "__main__":
    unittest.main()
