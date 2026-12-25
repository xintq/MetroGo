"""路端用途、楼门斜交、弯道放坡与直行标线的边界条件。"""

from types import SimpleNamespace
import unittest

import numpy as np
import shapely as sh

from court_entries import gate_profile
from end_banks import bank_sheet, edge_rows, free_width, subdivide, taper
from lane_markings import outer_distances, strip_runs, surface_ranks
from profile_fit import end_levels
from sources import access_role
from turning_areas import turning_radius


class RoadDestinations(unittest.TestCase):
    def test_gate_and_destination_are_node_data(self):
        for field, role in (
            ("barrier", "gate"),
            ("highway", "turning_loop"),
            ("barrier", "lift_gate"),
            ("railway", "tram_level_crossing"),
            ("amenity", "parking_entrance"),
        ):
            self.assertEqual(access_role({field: role}), role)
        self.assertEqual(access_role(dict(entrance="main", barrier="gate")), "gate")
        self.assertIsNone(access_role(dict(highway="service", entrance="no")))

    def test_miter_width(self):
        tangent = np.array([1.0, 0.0])
        for transverse in (np.array([0.61, np.sqrt(1.0 - 0.61**2)]), np.array([-0.8, 0.6])):
            profile = gate_profile([3.0, 2.0], tangent, 16.3, transverse, 2.0)
            right = np.array([profile["rightX"], profile["rightZ"]])
            self.assertAlmostEqual(profile["half"] * (transverse @ right), 2.0)
            self.assertEqual(profile["y"], 16.3)
        with self.assertRaises(ValueError):
            gate_profile([0.0, 0.0], tangent, 14.0, np.array([0.0, 1.0]), 2.0)

    def test_turning_width_respects_space(self):
        self.assertEqual(turning_radius(2.0, 40.0, 9.0), 6.6)
        self.assertLess(turning_radius(2.0, 40.0, 6.0), 5.2)
        self.assertFalse(turning_radius(2.0, 40.0, 4.3))
        self.assertFalse(turning_radius(2.0, 5.0, 12.0))

    def test_branch_reserves_approach(self):
        n = 8
        net = SimpleNamespace(
            line="cq6",
            xy=np.zeros((n, 2)),
            exposed=np.full(n, 35.0),
            half=np.full(n, 2.0),
            bridge=np.zeros(n, bool),
            fixed=np.zeros(n, bool),
            deck_levels=np.zeros(n, bool),
            flags=np.zeros(n, int),
            base=np.full(n, 196.0),
            lower=np.full(n, 190.0),
            upper=np.full(n, 202.0),
            head=np.arange(0, n, 2),
            tail=np.arange(1, n, 2),
            owner=np.arange(n) // 2,
            m=np.array([0.0, 17.0, 0.0, 90.0, 0.0, 90.0, 0.0, 90.0]),
            offset=np.zeros(2),
            ground=SimpleNamespace(heights=lambda coords: np.full(len(coords), 193.0)),
        )
        net.bridge[5] = True
        net.exposed[7] = 3.5
        dem = SimpleNamespace(heights=lambda coords, epsg, group: np.full(len(coords), 193.0))
        anchors, target = end_levels(net, SimpleNamespace(turn=net.tail), dem)
        np.testing.assert_array_equal(anchors, [1, 3])
        np.testing.assert_allclose(target, [196.0, 194.0])


class RoadBanks(unittest.TestCase):
    def test_crown_reaches_both_verges(self):
        points = np.array([[0.0, 0.0], [-5.0, 0.0], [-10.0, 0.0], [-15.0, 0.0], [-20.0, 0.0]])
        rim = edge_rows(1, 0, 9, 2.0, points, np.arange(5.0) + 8, False)
        self.assertEqual(len(rim.edge), 27)
        np.testing.assert_array_equal(
            rim.edge[[0, 13, -1]], [[-15.0, -2.0], [2.0, 0.0], [-15.0, 2.0]]
        )
        np.testing.assert_allclose(
            rim.outward[[0, 13, -1]], [[0.0, -1.0], [1.0, 0.0], [0.0, 1.0]], atol=1e-8
        )

    def test_inward_bend_stays_convex(self):
        edge = np.array([[0.0, 0.0], [0.0, 4.0]])
        direction = np.array([[0.8, 0.6], [0.8, -0.6]])
        cells = np.array([[0, 1]])
        pavement = SimpleNamespace(tree=sh.STRtree([]), faces=np.empty((0, 3, 3)))
        width = free_width(edge, direction, cells, np.array([12.0]), pavement, [])
        self.assertGreater(width[0], 1.7)
        self.assertLess(width[0], 4.0 / 1.2)
        plot = sh.STRtree([sh.box(0.4, 1.0, 1.0, 3.0)])
        self.assertEqual(
            free_width(edge, direction, cells, np.array([12.0]), pavement, [(plot, 0.5)])[0], 0.0
        )

    def test_bank_returns_to_original_terrain(self):
        x, z = np.meshgrid(
            np.array([-0.32, -0.12, 0.2, 0.9, 1.8, 2.8, 3.8]), np.array([0.0, 5.0, 10.0, 15.0])
        )
        grid = np.stack([x, z], axis=2)
        xz, levels = subdivide(grid, np.full(len(grid), 6.0))
        self.assertGreater(len(xz), len(grid))
        np.testing.assert_array_equal(xz[[0, -1]], grid[[0, -1]])
        floor = np.full(xz.shape[:2], 3.0)
        points, indices, features = bank_sheet(xz, floor, levels, np.full(len(xz), 3.8))
        y = points[:, 1].reshape(floor.shape)
        self.assertLess(y[:, 0].max(), 3.0)
        self.assertLess(y[:, -1].max(), 3.0)
        self.assertLess(y[[0, -1]].max(), 3.0)
        self.assertLess(y.max(), 6.0 - 0.33)
        self.assertGreater(y.max(), 5.3)
        self.assertTrue(np.all((features[:, 1] >= 0.0) & (features[:, 1] <= 1.0)))
        a, b, c = points[indices].transpose(1, 0, 2)
        self.assertTrue(np.all(np.cross(b - a, c - a)[:, 1] > 0.0))
        self.assertTrue(
            np.all(
                taper(np.array([10.0, 1.0, 2.0, 11.0]), 0, 4)
                <= np.array([10.0, 1.0, 1.0, 2.0, 11.0])
            )
        )


def two_sections(cross=None):
    rows = [
        np.array([[0.0, 0.0], [5.0, 0.0], [10.0, 0.0]]),
        np.array([[10.0, 0.0], [15.0, 0.0], [20.0, 0.0]]),
    ]
    if cross is not None:
        rows.append(np.array([[13.0, -5.0], [13.0, 0.0], [13.0, 5.0]]))
    n = len(rows)
    xy = np.concatenate(rows)
    owner = np.arange(n * 3) // 3
    start = np.flatnonzero(owner[1:] == owner[:-1])
    road = dict(name="西街", width=4.0, rank=2, lanes=1, one=True)
    net = SimpleNamespace(
        xy=xy,
        y=np.zeros(n * 3),
        roads=[road.copy() for _ in rows],
        owner=owner,
        local=np.arange(n * 3) % 3,
        start=start,
        head=np.arange(n) * 3,
        tail=np.arange(n) * 3 + 2,
        sid=owner[start],
        m=np.tile([0.0, 5.0, 10.0], n),
        trim=np.zeros((n * 3, 2)),
        half=np.full(n * 3, 2.0),
    )
    net.dir = (xy[start + 1] - xy[start]) * 0.2
    net.patches = sh.STRtree(
        sh.buffer(sh.linestrings(np.stack([xy[start], xy[start + 1]], axis=1)), 2.0)
    )
    net.along = lambda j, pts: (np.full(len(j), 0.5), None)
    net.projected_height = lambda j, t: net.y[start[j]]
    if cross is not None:
        net.y[6:] = cross
    return net, SimpleNamespace(omitted=np.zeros(len(start), bool))


class PaintedApproaches(unittest.TestCase):
    def test_gravel_stops_at_same_level_asphalt(self):
        net, mesh = two_sections()
        net.roads[0].update(dirt=False)
        net.roads[1].update(dirt=True)
        mesh.xz = np.array([[9.0, 0.0], [14.0, 0.0], [9.0, 0.0], [9.0, 0.0]])
        mesh.owner = np.full(4, 2)
        mesh.y = np.array([0.0, 0.0, 7.0, 0.0])
        mesh.locked = np.array([False, False, False, True])
        ranks, touched = surface_ranks(net, mesh)
        np.testing.assert_array_equal(ranks, [0, -1, -1, -1])
        self.assertEqual(touched, 1)

    def test_map_edge_shares_distance_across_road_ids(self):
        net, mesh = two_sections()
        runs = strip_runs(net, mesh)
        margins = outer_distances(net, SimpleNamespace(outer=[5]), runs)
        np.testing.assert_array_equal(margins, [[83.0, 10.0], [83.0, 0.0]])
        both = outer_distances(net, SimpleNamespace(outer=[0, 5]), runs)
        np.testing.assert_array_equal(both, [[0.0, 10.0], [10.0, 0.0]])

    def test_same_lane_keeps_dash_phase(self):
        net, mesh = two_sections()
        marks = strip_runs(net, mesh)
        np.testing.assert_array_equal(marks.straight, [False, True, True, True, True, False])
        np.testing.assert_array_equal(marks.shift, [0.0, 10.0])
        np.testing.assert_array_equal(marks.group, [0, 0])

    def test_road_changes_name_at_an_unbranched_bridge(self):
        net, mesh = two_sections()
        net.roads[1]["name"] = "花石沟大桥"
        self.assertFalse(strip_runs(net, mesh).rows)
        net.roads[1]["bridge"] = True
        rows = strip_runs(net, mesh).rows
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[1][2], 1000)
        net.roads[1]["width"] += 1
        self.assertFalse(strip_runs(net, mesh).rows)
        net, mesh = two_sections(0.0)
        net.roads[1].update(name="花石沟大桥", bridge=True)
        self.assertFalse(strip_runs(net, mesh).rows)

    def test_branch_or_width_change_breaks_lane_markings(self):
        self.assertFalse(strip_runs(*two_sections(0.0)).rows)
        self.assertEqual(len(strip_runs(*two_sections(7.0)).rows), 2)
        net, mesh = two_sections()
        net.roads[1]["lanes"] = 2
        self.assertFalse(strip_runs(net, mesh).rows)

    def test_returning_carriageway_has_the_same_road_number(self):
        net, mesh = two_sections(0.0)
        net.sid[4:] = 1
        net.m[6:] += 50.0
        self.assertFalse(strip_runs(net, mesh).rows)
