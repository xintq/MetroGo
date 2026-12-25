"""检查路端铺装在大坐标、窄路和陡坡上的连续性，不依赖外部地图包。"""

import unittest

import numpy as np
import shapely as sh

from end_checks import check_link, check_parking, check_piece, geometry
from end_grounds import Surface, access_walk, site_outline
from end_sites import purpose
from end_walks import mark_paved_path, walk_gates
from parking_bays import layout, parking_layout
from sources import terminal_use
from walk_levels import join_walk


def ground_strip(left, right, start=0.0, end=0.0, depth=20.0):
    a = [left, start, 0.0]
    b = [right, end, 0.0]
    c = [right, end, depth]
    d = [left, start, depth]
    return [[a, b, d], [d, b, c]]


class RoadEndTests(unittest.TestCase):
    def setUp(self):
        self.earth = Surface(np.array(ground_strip(0, 40)))
        self.street = Surface(np.array(ground_strip(0, 6, 0.12, 0.12)))
        self.empty = sh.GeometryCollection()

    def test_only_open_the_shared_part_of_a_raised_edge(self):
        sidewalks = sh.STRtree([sh.box(3, -2, 5, -0.03)])
        level = np.array([3.0])
        points = [0, 3000, 0, 0, 0, 0, 64, 2560, 3000, 0, 0, 0, 0, 64]
        rows = np.array([[0, 1, 160, 230, 4]])
        patch = dict(points=points)
        self.assertEqual(walk_gates(patch, rows, sidewalks, level, level), 1)
        [(side, start, stop)] = patch["walkCuts"]
        self.assertEqual(side, 0)
        self.assertTrue(2700 <= start < 2800 and 5200 < stop <= 5300)
        self.assertEqual(walk_gates(dict(points=points), rows, sidewalks, level + 2, level + 2), 0)
        rows[0, 4] = 5
        self.assertEqual(walk_gates(dict(points=points), rows, sidewalks, level, level), 0)

    def test_far_end_of_a_slope_does_not_determine_gate_height(self):
        sidewalks = sh.STRtree([sh.box(8, -2, 9, -0.03)])
        level = np.array([3.0])
        points = [0, 3000, 0, 0, 0, 0, 64, 2560, 4500, 0, 0, 0, 0, 64]
        rows = np.array([[0, 1, 160, 250, 4]])
        self.assertEqual(walk_gates(dict(points=points), rows, sidewalks, level, level), 0)

    def test_only_mapped_outdoor_destinations(self):
        tags = dict(amenity="parking", parking="surface")
        self.assertEqual(purpose(tags), "parking")
        for extra in (dict(layer="-1"), dict(location="underground"), dict(building="yes")):
            self.assertIsNone(purpose(tags | extra))
        self.assertEqual(purpose(dict(leisure="pitch", sport="soccer")), "soccer")
        self.assertIsNone(purpose(dict(leisure="park")))

    def test_regular_curb_only_opens_at_the_walk(self):
        sidewalks = sh.STRtree([sh.box(8, -2, 11, -0.02)])
        points = [0, 3000, 0, 0, 0, 0, 64, 2560, 3000, 0, 0, 0, 0, 64]
        rows = np.array([[0, 1, 145, 145, 0]])
        block = dict(points=points, sides=[0, 1, 145, 145, 2])
        walk_gates(block, rows, sidewalks, np.array([3.0]), np.array([3.0]), curbs=np.array([0]))
        self.assertEqual(block["sides"][-1], 0)
        [(edge, first, last)] = block["curbCuts"]
        self.assertEqual((edge, last), (0, 10000))
        self.assertTrue(7700 < first < 7800)
        self.assertNotIn("walkCuts", block)

    def test_parallel_bays_leave_room_for_the_lane_and_trees(self):
        shape = sh.difference(sh.box(-18, -3.3, 18, 3.3), sh.box(-1.6, -3.3, 1.6, 3.3))
        doors = np.empty((0, 2))
        self.assertEqual(len(layout(shape, doors)), 0)
        spaces = layout(shape, doors, parallel=True)
        self.assertGreaterEqual(len(spaces), 4)
        for u, v, side in spaces:
            x, z = u * 0.001, v * 0.001
            self.assertEqual(abs(side), 2)
            self.assertTrue(shape.covers(sh.box(x - 3.1, z - 1.3, x + 3.1, z + 1.3)))
            self.assertTrue(shape.covers(sh.Point(x, z + np.sign(side) * 4.3)))

    def test_parking_includes_only_usable_spaces(self):
        base = sh.box(8, 1, 36, 19)
        patch = self.earth.patch(base, "parking")
        patch.update(way=315, frame=[22, 10, 1, 0, 28, 18])
        patch.update(parking_layout(patch))
        counts = check_parking(patch, base)
        self.assertGreater(counts["bays"], 12)
        self.assertGreater(counts["parked"], 0)
        patch["parked"].append(patch["parked"][0])
        with self.assertRaisesRegex(ArithmeticError, "唯一车位"):
            check_parking(patch, base)

    def test_endpoints_have_independent_uses(self):
        tags = dict(highway="service", works=[None, 450], parkingNode=[61, None])
        self.assertEqual(terminal_use(tags, False), dict(kind="parking_aisle", parkingNode=61))
        self.assertEqual(terminal_use(tags, True), dict(kind="construction", works=450))
        self.assertEqual(terminal_use(dict(highway="residential"), True), dict(kind="residential"))

    def test_surface_markings_keep_the_original_deck(self):
        points = []
        for y in [0, 6000]:
            for x in [9, 10, 11]:
                points.extend([256 * x, y, 256 * 5, 0, 0, 240, 149])
        plan = {"tiles": {"area": {"points": points.copy()}}}
        route = sh.LineString([(9, 5), (11, 5)])
        self.assertEqual(mark_paved_path(plan, route, self.earth), 3)
        self.assertEqual(plan["tiles"]["area"]["walkNodes"], [0, 1, 2])
        self.assertEqual(points, plan["tiles"]["area"]["points"])
        gap = Surface(np.array(ground_strip(0, 9.99) + ground_strip(10.01, 20)))
        self.assertEqual(mark_paved_path(plan, route, gap), 0)

    def test_parking_avoids_street_tree_and_building(self):
        # 这条路横穿停车区，不能把车位铺到公路上或封住树池。
        outline = sh.box(1, 1, 32, 18)
        roads = sh.box(12, 0, 17, 20)
        building = sh.box(18, 8, 24, 16)
        tree = sh.Point(8, 12)
        trimmed = site_outline("parking", outline, roads, building, tree, self.empty)
        self.assertEqual(len(sh.get_parts(trimmed)), 2)
        self.assertAlmostEqual(trimmed.distance(roads), 0.26, delta=0.001)
        # 直角以三段圆弧弦铺开，最短间距位于 30° 弦的中点。
        for obstacle, radius in ((building, 0.32), (tree, 0.58)):
            self.assertAlmostEqual(
                trimmed.distance(obstacle), radius * np.cos(np.pi / 12), delta=0.001
            )
        self.assertIsNone(site_outline("soccer", outline, roads, building, tree, self.empty))
        self.assertIsNone(
            site_outline("parking", sh.box(2, 1, 3, 18), roads, building, tree, self.empty)
        )

    def test_sloped_parking_keeps_intersections_after_float_upload(self):
        offset = np.array([41593.0, 0.0, -36111.5])
        base = ground_strip(0, 10, 0, 0.8) + ground_strip(10, 20, 0.8, 0.3)
        terrain = Surface(np.array(base) + offset)
        outline = sh.Polygon(
            np.array([[2, 4], [15.91, 2.11], [17.6, 15], [2, 17]]) + offset[[0, 2]]
        )
        patch = terrain.patch(outline, "parking")
        self.assertIsNotNone(patch)
        actual, surface, grade = check_piece(patch, "parking", self.street, terrain)
        self.assertTrue(actual.covers(outline.buffer(-0.005)))
        self.assertTrue(outline.buffer(0.005).covers(actual))
        self.assertGreater(grade, 0.075)
        self.assertLess(grade, 0.09)
        # 屋脊状的坡折处必须有共边，跨过去的一整片平面会埋进地表。
        xy = np.array([[6, 8], [10, 8], [14, 8]]) + offset[[0, 2]]
        np.testing.assert_allclose(surface.level(xy), terrain.level(xy) + 0.032, atol=0.001)
        inverted = dict(patch, faces=patch["faces"][::-1])
        with self.assertRaisesRegex(ArithmeticError, "翻面"):
            geometry(inverted)

    def test_mid_face_ridge_or_missing_support(self):
        flat = Surface(np.array(ground_strip(10, 30)))
        patch = flat.patch(sh.box(10, 0, 30, 20), "parking")
        # 三角形端点和中心均未压到宽 20 厘米的隆起或缺口。
        left = ground_strip(10, 11.9)
        right = ground_strip(12.1, 30)
        ridge = ground_strip(11.9, 12, 0, 0.12) + ground_strip(12, 12.1, 0.12, 0)
        with self.assertRaisesRegex(ArithmeticError, "交叠区域高差"):
            check_piece(patch, "parking", self.street, Surface(np.array(left + ridge + right)))
        with self.assertRaisesRegex(ArithmeticError, "未铺满"):
            check_piece(patch, "parking", self.street, Surface(np.array(left + right)))
        with self.assertRaisesRegex(ArithmeticError, "侵入车道"):
            check_piece(patch, "parking", flat, self.earth)

    def test_walk_reaches_both_edges_without_crossing_a_second_road(self):
        field = sh.box(14, 2, 36, 18)
        courts = self.earth.patch(field, "basketball")
        _, floor, _ = check_piece(courts, "basketball", self.street, self.earth)

        def link(roads):
            return access_walk(
                sh.Point(4, 10),
                field,
                roads,
                self.earth,
                self.street,
                self.empty,
                self.empty,
                self.empty,
                courts["plane"],
            )

        roadway = sh.box(0, 0, 6, 20)
        patch, _ = link(roadway)
        shape, walk, _ = check_piece(patch, "walk", self.street, self.earth)
        self.assertLess(check_link(patch, shape, floor, self.street, walk), 0.1)
        join_walk(patch, self.earth, self.street, floor)
        shape, walk, _ = check_piece(patch, "walk", self.street, self.earth)
        self.assertLess(check_link(patch, shape, floor, self.street, walk), 0.002)
        barrier = sh.box(9, 0, 11, 20)
        self.assertIsNone(link(sh.union(roadway, barrier)))

    def test_steep_terrain_does_not_create_floating_pad(self):
        slope = Surface(np.array(ground_strip(0, 40, 0, 16)))
        area = sh.box(6.5, 1, 36, 19)
        for kind in ("parking", "basketball"):
            self.assertIsNone(slope.patch(area, kind))


if __name__ == "__main__":
    unittest.main()
