"""双层交叉、斜坡接头、带横坡的车身扫掠区及原始折线的回归。"""

from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import clarabel as cl
import numpy as np
from scipy import sparse

from lane_space import Lanes
from end_grades import continuations
from rendered import FaceIndex
from riverside_grade import passages
from solids import vertical_range
from vertical_curves import Adjustment, center_samples, solve_profile
from verify import centerlines


def panel(y):
    a, b, c, d = [[x, y, z] for x, z in [(0, 0), (12, 0), (12, 6), (0, 6)]]
    return [[a, b, d], [b, c, d]]


def base_plan():
    return dict(omit=[], delta=[0, 0, 0, 0, 0])


class CurveChecks(unittest.TestCase):
    def test_scaling_preserves_original_limits_on_narrow_triangles(self):
        # 模拟首轮求解停滞，第二轮报已解但超出原单位下的约束。第三轮使用真实求解器。
        matrix = sparse.csc_matrix([[865.0], [-0.00019]])
        rhs = np.array([43.25, 0.000019])
        solver = cl.DefaultSolver
        settings = cl.DefaultSettings()
        settings.verbose = False

        def result(status, x):
            return SimpleNamespace(solve=lambda: SimpleNamespace(status=status, x=[x]))

        calls = [result("InsufficientProgress", 0.0), result("Solved", 0.050001)]

        def retry(*args):
            return calls.pop(0) if calls else solver(*args)

        with patch("vertical_curves.cl.DefaultSolver", side_effect=retry) as run:
            answer = solve_profile(
                sparse.eye(1, format="csc"), np.array([-1.0]), matrix, rhs, settings
            )
        self.assertEqual(run.call_count, 3)
        self.assertAlmostEqual(answer[0], 0.05, delta=1e-6)
        self.assertLessEqual(np.max(matrix @ answer - rhs), 1.0e-6)

    def test_grade_change_does_not_span_two_roads(self):
        points = [
            [0, 0, 100, 0, 0, 500, 40, 100, 500, 0, 1000, 0, 100, 1000, 0],
            [0, 0, 200, 0, 0, 1000, 150, 200, 1000, 0],
        ]
        plan = base_plan()
        plan["delta"][1] = -350
        paving = FaceIndex(np.array(panel(0.02), float))
        result = centerlines([dict(points=p) for p in points], plan, paving)
        self.assertEqual(result["gradePairs"], 1)
        self.assertEqual(result["priorAbrupt"], 1)
        self.assertEqual(result["abrupt"], 0)
        self.assertAlmostEqual(result["peak"], 0.02)
        self.assertEqual(result["continuations"]["count"], 0)

    def test_grade_at_a_shared_road_end_respects_the_digitizing_direction(self):
        axes = np.array([[0, 0], [5, 0], [10, 0], [5, 0]], dtype=float)
        segments = np.array([0, 2])
        roads = np.array([0, 0, 1, 1])
        heights = np.array([3.0, 3.5, 3.1, 3.5])
        one_way = np.array([True, False])
        a, b, sign = continuations(axes, heights, segments, roads, one_way)
        self.assertEqual((a.tolist(), b.tolist(), sign.tolist()), ([0], [1], [1]))
        slopes = (heights[segments + 1] - heights[segments]) / 5.0
        self.assertAlmostEqual(float(abs(slopes[a] + sign * slopes[b])[0]), 0.18)
        # 两条单行道都在这里终止，不能假设可直行。上下层同一平面位置也不能相连。
        self.assertFalse(continuations(axes, heights, segments, roads, ~np.zeros(2, bool))[0].size)
        heights[2:] += 6.4
        self.assertFalse(continuations(axes, heights, segments, roads, one_way)[0].size)

    def test_overlapping_levels_keep_distinct_samples(self):
        # 两层共用投影中心，立交其余部分可接通。采样只按本股的实际高度。
        net = SimpleNamespace(
            y=np.array([0.31, 7.83]),
            owner=np.array([0, 1]),
            enabled=np.array([True, True]),
            seg=np.array([0, 1]),
            tail=np.array([1, 2]),
            xy=np.array([[4.0, 2.0], [4.0, 2.0]]),
        )
        mesh = SimpleNamespace(y=np.array([0.0] * 4 + [8.0] * 4), component=np.array([0, 0]))
        surface = FaceIndex(np.array(panel(0.0) + panel(8.0)))
        surface.owner = np.array([0, 0, 1, 1])
        surface.nodes = np.array([[2, 3, 5], [3, 4, 5], [6, 7, 9], [7, 8, 9]])
        covered, table = center_samples(net, mesh, surface)
        self.assertFalse(covered[:2].any())
        np.testing.assert_allclose(table @ np.r_[net.y, mesh.y], [0.0, 8.0])

    def test_fixed_deck_above_sloping_lane(self):
        trial = Adjustment(np.array([True, False]))
        gap = trial.matrix(np.array([[0, 1]]), [1, -1])
        trial.restrict(gap, np.array([-5.62]), -5.51, False)
        values = trial.solve(
            np.array([-2.0, 0.0]),
            np.array([2.0, 0.0]),
            sparse.eye(1),
            np.array([-2.0]),
            sparse.csr_matrix((0, 1)),
            np.array([]),
            np.array([]),
        )
        self.assertAlmostEqual(values[0], 0.11, delta=1.0e-6)

    def test_limits_are_independent_of_previous_steepness(self):
        problem = Adjustment(np.ones(3, bool))
        middle = problem.matrix(np.array([[0, 1, 2]]), [1.0, -2.0, 1.0])
        slopes = problem.matrix(np.array([[0, 1], [1, 2]]), [-1.0, 1.0])
        problem.restrict(slopes, np.array([0.32, -0.32]), 0.22)
        fixed = np.zeros(3)
        delta = problem.solve(
            np.array([0.0, -0.5, 0.0]),
            fixed,
            10.0 * middle,
            np.array([0.0, 128.0, 0.0]),
            slopes,
            np.array([0.0, 0.0]),
            np.array([0.1, 0.1]),
        )
        self.assertLess(delta[1], -0.29)
        self.assertLess(abs(delta[1] + 0.32), 0.004)
        self.assertAlmostEqual(abs(delta[0]) + abs(delta[-1]), 0.0, delta=1.0e-6)

    def test_car_on_banked_lane_keeps_room_below(self):
        with TemporaryDirectory() as folder:
            filename = Path(folder) / "curve.lanes"
            values = np.array([[11, 0, d, d, 25, 0, 0, 1, 3.8] for d in (0.0, 2.0, 4.0)])
            values.tofile(filename)
            slope = np.array([[25.65, 25.51, 25.79]] * 3)
            road = Lanes(filename, slope)
            beam = np.eye(4)[None]
            beam[0, 3, :3] = [2.0, 24.75, 0.0]
            self.assertFalse(list(vertical_range(beam, 2, road, 4.0)))
            beam[0, 3, 1] = 25.91
            self.assertTrue(list(vertical_range(beam, 2, road, 4.0)))

    def test_portal_group_requires_both_approaches(self):
        records = [dict(name="嘉陵江滨江路") for _ in range(6)]
        records[1]["underpass"] = 176512371
        records[4]["underpass"] = 176512373
        records[0]["through"] = [1, 2]
        records[3]["through"] = [4, 5]
        road = SimpleNamespace(line="cq3", roads=records, sid=np.arange(6))
        np.testing.assert_array_equal(passages(road), np.arange(6))
        records[3]["through"] = [4]
        with self.assertRaises(ValueError):
            passages(road)


if __name__ == "__main__":
    unittest.main()
