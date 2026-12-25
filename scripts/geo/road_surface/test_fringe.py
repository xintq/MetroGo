"""核对原图补路、跨地块拼接、门式桥墩的上层埋深与下层净空。"""

import unittest
from types import SimpleNamespace

import numpy as np
import shapely as sh

from frame_levels import beam_top, frame_limits
from divider_checks import trim_coverage
from fringe_lanes import bank_bends, extend_end, original_line, section_tiles
from fringe_relief import bounds, hill_profile, linked_rows
from merge_stripes import continuous_phase
from rendered import FaceIndex
from riprap_checks import rock_mesh
from streets import align


def block(x, low, high):
    return {
        "c": [x, 0, x + 20, 0, x, 20, x + 20, 20],
        "e": [low, high, low, high],
    }


def row(start, end):
    return {
        "name": "沿河路",
        "width": 6,
        "rank": 2,
        "points": [start * 100, 220, 1000, 0, 4, end * 100, 240, 1000, (end - start) * 100, 4],
    }


class FringeTests(unittest.TestCase):
    def test_merge_phase_matches_both_sides_of_road_number_change(self):
        meters = np.arange(652.0, 765.0, 0.25)
        for seam in (701.96, 712.4, 708.0):
            phase = continuous_phase(meters, seam, 661, 755)
            self.assertAlmostEqual(phase[0], meters[0])
            self.assertAlmostEqual((phase[-1] - meters[-1] + seam) / 11.8, round(seam / 11.8))
            self.assertLess(float(np.max(abs(np.diff(phase) / 0.25 - 1))), 0.065)

    def test_island_curve_keeps_contact_nodes_and_stays_inside_lane(self):
        line = sh.LineString([(0, 0), (21, 0), (42, 10), (63, 10)])
        knots = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line.coords, axis=0), axis=1))]
        samples = np.r_[knots[1], knots[2], knots[3]]
        along, points = bank_bends(line, knots, samples, [knots[2]])
        self.assertTrue(np.all(np.diff(along) > 0.5))
        self.assertGreater(len(points), 3)
        np.testing.assert_allclose(points[-2:], [[42, 10], [63, 10]])
        before = sh.get_coordinates(sh.line_interpolate_point(line, along))
        shift = np.max(np.linalg.norm(points - before, axis=1))
        self.assertGreater(shift, 0.3)
        self.assertLessEqual(shift, 0.651)

    def setUp(self):
        self.tiles = {"west": block(0, 10, 15), "east": block(20, 15, 20)}

    def test_fill_follows_bend_and_original_nodes(self):
        self.tiles["west"]["ways"] = [[0, 0, 1]]
        self.tiles["east"]["ways"] = [[1, 0, 1]]
        roads = [row(3, 8), row(32, 38)]
        scene = dict(roads=roads, tiles=self.tiles)
        line = sh.LineString([(8, 10), (18, 14), (32, 10)])
        corner = line.project(sh.Point(18, 14))
        record = extend_end(scene, 0, line, line.length, [corner], join=1)
        points = np.reshape(roads[0]["points"], (-1, 5))
        self.assertEqual(list(points[-1, :3]), roads[1]["points"][:3])
        self.assertFalse(roads[1]["points"][4] & 4)
        self.assertTrue(any(x == 1800 and z == 1400 and flags & 2 for x, _, z, _, flags in points))
        self.assertGreater(record["meters"], 24)
        self.assertTrue(np.all(np.diff(points[:, 3]) > 0))
        covered = np.zeros(len(points) - 1, int)
        for tile in self.tiles.values():
            for road, start, end in tile["ways"]:
                if road == 0:
                    covered[start:end] += 1
        self.assertTrue(np.all(covered == 1))
        with self.assertRaisesRegex(ValueError, "已经延伸"):
            extend_end(scene, 0, line, line.length, [], join=1)

    def test_prepend_keeps_other_road_and_old_indices(self):
        self.tiles["east"]["ways"] = [[0, 0, 1], [1, 0, 1]]
        roads = [row(26, 34), row(24, 37)]
        scene = dict(roads=roads, tiles=self.tiles)
        line = sh.LineString([(26, 10), (4, 10)])
        record = extend_end(scene, 0, line, line.length, [], prepend=True)
        shift = record["added"]
        self.assertEqual(record["first"], 0)
        self.assertIn([0, shift, shift + 1], self.tiles["east"]["ways"])
        self.assertIn([1, 0, 1], self.tiles["east"]["ways"])
        points = np.reshape(roads[0]["points"], (-1, 5))
        self.assertEqual(list(points[[0, -2, -1], 0]), [400, 2600, 3400])
        self.assertEqual(list(points[[0, -2, -1], 3]), [0, 2200, 3000])
        self.assertFalse(points[-2, 4] & 4)
        self.assertTrue(points[0, 4] & 4)

    def test_no_extension_off_grid_or_through_structures(self):
        with self.assertRaisesRegex(ValueError, "越出"):
            section_tiles(self.tiles, np.array([[10, 10], [38, 10], [60, 10]]))
        for label in ("bridge", "tunnel"):
            source = {123: ({"name": "沿河路", label: "yes"}, [[800, 1000], [3000, 1000]])}
            with self.assertRaisesRegex(ValueError, "桥隧"):
                original_line(np.zeros(2), (source, set()), 123, row(1, 8), sh.Point(8, 10), None)

    def test_common_points_follow_direction_when_reversed(self):
        tags = {"name": "沿河路"}
        coords = [[800, 1000], [1300, 1000], [3000, 1000]]
        records = {123: (tags, coords)}, {(1300, 1000)}
        line, crossings = original_line(
            np.zeros(2), records, 123, row(1, 8), sh.Point(30, 10), sh.Point(8, 10)
        )
        self.assertEqual(list(line.coords)[0], (30.0, 10.0))
        self.assertEqual(crossings, [17.0])


class SurfaceTests(unittest.TestCase):
    def test_slanted_tunnel_end_uses_one_round_of_grid_snapping(self):
        # 重庆环线民安大道，原图 2919 号道路末端的实际坐标和内侧退距。
        center = np.array([7063.03, -8679.17])
        normal = np.array([-0.90232865, 0.43104872])
        inset = np.array([0.592, 0.0])[:, None]
        old = align(center + np.array([-5.22, 5.22])[:, None] * normal)
        twice = align(old + normal * inset)
        once = align(center + np.array([-4.628, 5.22])[:, None] * normal)

        def verify(rim):
            inner = rim - np.array([normal[1], -normal[0]]) * 5
            road = np.vstack((rim, inner))
            xyz = np.column_stack((road[:, 0], np.zeros(4), road[:, 1]))
            surface = FaceIndex(xyz[[[0, 1, 2], [1, 2, 3]]])
            centers = np.array([[center[0], 0.0, center[1]]])
            return trim_coverage(
                surface, {"trim": [0, 0, 592, 0]}, centers, np.array([0, 1]), np.array([True])
            )

        self.assertEqual(verify(twice)["failed"], 1)
        self.assertLess(verify(once)["maximum"], 0.0001)

    def test_stone_foreshore_crosses_tiles_without_extra_faces(self):
        vertices = [
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            1000,
            0,
            0,
            0,
            1000,
            0,
            0,
            0,
            0,
            0,
            1000,
            0,
            1000,
            0,
            0,
            0,
        ]

        def block(indices):
            return dict(portalGround=dict(xyz=vertices.copy(), riprap=[0, 3], walls=indices))

        sites = dict(left=block([0, 1, 2]), right=block([2, 1, 3]))
        data = dict(sites=sites)
        self.assertEqual(rock_mesh(data)["area"], 1.0)
        sites["right"]["portalGround"]["xyz"][7] = 2
        with self.assertRaisesRegex(ValueError, "高差"):
            rock_mesh(data)
        sites["right"] = block([0, 1, 2])
        with self.assertRaisesRegex(ValueError, "重叠"):
            rock_mesh(data)


class FrameTests(unittest.TestCase):
    def test_whole_width_and_skew_crossing_find_both_limits(self):
        # 右侧桥面边角低于中心线，同时桥下公路向右上坡。
        faces = np.array(
            [
                [[-6, 12, -1], [-6, 12, 1], [6, 11.4, -1]],
                [[6, 11.4, -1], [-6, 12, 1], [6, 11.4, 1]],
                [[-3, 5, -2], [4, 6, 0], [0, 5, 2]],
                [[40, 4, 0], [44, 5, 0], [41, 5, 2]],
            ],
            float,
        )
        index = sh.STRtree(sh.polygons(faces[:, :, [0, 2]]))
        ends = np.array([[-5, 0], [5, 0]], float)
        deck, floor = frame_limits(SimpleNamespace(faces=faces), index, ends, 11.58)
        self.assertAlmostEqual(deck, 11.40925)
        self.assertAlmostEqual(floor, 6.0)
        self.assertAlmostEqual(beam_top(deck, floor, 11.58), deck - 0.15)
        self.assertIsNone(beam_top(deck, 6.5, 11.58))
        self.assertIsNone(beam_top(deck, None, 10.4))


class HillTests(unittest.TestCase):
    def test_symmetric_fill_and_cut_with_zero_length_join(self):
        meters = np.array([0, 20, 40, 40, 60, 80], float)
        land = np.array([100, 110, 125, 125, 112, 99], float)
        above, below = bounds(meters, land, 0.13)
        center = (above + below) / 2
        self.assertAlmostEqual(center[2], center[3])
        self.assertAlmostEqual(max(center - land), max(land - center))
        self.assertTrue(np.all(above >= land - 1e-8))
        self.assertTrue(np.all(below <= land + 1e-8))
        self.assertTrue(np.all(abs(np.diff(center)) <= 0.13 * np.diff(meters) + 1e-8))
        down = hill_profile(meters, land, above + 0.26, 0.13)
        self.assertLess(max(down - land), max(above - land) * 0.6)
        self.assertLess(down[2], land[2])

    def test_small_grades_and_natural_flat_areas_are_unchanged(self):
        meters = np.arange(60, dtype=float) * 4
        for slope in (0.0, 0.04, -0.07):
            land = 120 + slope * meters
            road = land + 0.42
            np.testing.assert_array_equal(hill_profile(meters, land, road, 0.105), road)

    def test_chains_do_not_repeat_paired_carriageways(self):
        subset = {
            "links": [[31, 32, 99], [30, 31, 99]],
            "pairs": [[30, -1, 25, 99], [16, 1, 17, 100]],
        }
        self.assertEqual(list(linked_rows(subset)), [[30, 31, 32], [16]])
        for links in ([[0, 1, 1], [1, 0, 1]], [[0, 1, 1], [0, 2, 1]], [[0, 2, 1], [1, 2, 1]]):
            with self.assertRaises(ValueError):
                list(linked_rows({"links": links, "pairs": []}))


if __name__ == "__main__":
    unittest.main()
