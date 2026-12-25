"""不依赖城市地图的洞口铺装、转弯、跨街支座和坡脚回归。"""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np
import shapely as sh

from bore_checks import inside_bore
from portal_checks import arch_faces, buildings, street_in_tunnel, unpack, walls_over_road
from portal_mesh import section_grid, shape
from portal_pack import Neighborhoods, plots_in_use, step_back
from portal_supports import transforms
from portal_terrain import OFFSETS, Portal, Site, paired_portals
from rendered import FaceIndex, intersect
from slope_banks import fit_crown, stone_faces
from solids import vertical_range
from surfaces import oriented


def ground(height):
    return FaceIndex(
        np.asarray(
            [
                [[-20, height, -20], [20, height, -20], [20, height, 20]],
                [[-20, height, -20], [20, height, 20], [-20, height, 20]],
            ],
            float,
        )
    )


def sample(road):
    """轨面在 12 米处，线路里程增加时沿负 Z 前进。"""
    meters = np.arange(0.0, 42.0, 2.0)
    n = len(meters)
    center = np.zeros((n, 3))
    center[:, 1] = 12.0
    center[:, 2] = 20.0 - meters
    portal = Portal(
        meters, center, np.tile([1.0, 0.0], (n, 1)), np.full(n, 2.4), meters + 2.0, False
    )
    levels = np.zeros((n, len(OFFSETS)))
    space = Site(
        None,
        ground(road),
        None,
        levels,
        np.full_like(levels, np.inf),
        np.full_like(levels, -np.inf),
        np.zeros_like(levels, dtype=bool),
        {},
    )
    if road > 12:
        space.cap[:] = road - 0.23
    else:
        space.clearance[:] = road + 4.44
    return portal, space


class PortalTests(unittest.TestCase):
    def test_pier_passes_right_through_the_tunnel_and_lamp_reaches_inside(self):
        tube = np.array([[0, 10, -k, k, k + 1, 0, 1, 0] for k in range(0, 12, 2)], float)
        ceiling = FaceIndex(arch_faces(tube))
        floor = arch_faces(tube, invert=-0.52)
        columns = transforms(
            [
                [0, 14000, -5000, 0, 1300, 17000, 1300, 0],
                [4800, 14000, -5000, 0, 1300, 17000, 1300, 0],
                [0, 18700, -5000, 0, 1300, 2400, 1300, 0],
            ]
        )
        self.assertEqual(inside_bore(ceiling, floor, columns, 3).tolist(), [0])
        fittings = transforms(
            [
                [4400, 12100, -4200, 0, 5000, 210, 170, 1],
                [4400, 16900, -4200, 0, 5000, 210, 170, 1],
            ]
        )
        self.assertEqual(inside_bore(ceiling, floor, fittings, 2).tolist(), [0])

    def test_high_bare_crossing_gets_a_covered_span_only_near_a_bridge(self):
        portal, site = sample(35.0)
        site.surface[:] = -15.0
        nearby = np.ones(len(portal.center), dtype=bool)
        self.assertFalse(section_grid(portal, site, "cq3", ~nearby).bridge.any())
        profile = section_grid(portal, site, "cq3", nearby)
        self.assertTrue(profile.bridge.all())
        self.assertTrue(np.all(profile.bottom < portal.center[:, 1]))
        site.surface[:] = 4.0
        self.assertFalse(section_grid(portal, site, "cq3", nearby).bridge.any())

    def test_roadside_crest_tapers_and_preserves_the_lining(self):
        row, side = np.indices((14, 9))
        xz = np.stack((row * 2.0, side * 0.9), axis=-1)
        limit = np.full(row.shape, 24.0)
        limit[:, 0] = 18.5
        minimum = np.full(row.shape, 18.4)
        minimum[7, 2] = 20.0
        fitted = fit_crown(limit, minimum, xz)
        self.assertTrue(np.all((minimum <= fitted) & (fitted <= limit)))
        self.assertLess(float(fitted[2, 1]), 19.1)
        self.assertGreater(float(fitted[2, -1]), 22.0)
        portal, site = sample(35.0)
        profile = section_grid(portal, site, "cq3")
        flags = stone_faces(profile.xyz).reshape(-1, 2)
        np.testing.assert_array_equal(flags[:, 0], flags[:, 1])

    def test_pavement_protects_the_whole_tunnel_interior(self):
        tube = np.array([[0, 10, -k, k, k + 2, 0, 1, 0] for k in range(0, 10, 2)], float)
        # 车辆在路面上方还需要 4.2 米。跨座式单轨底部的空间要留给两侧转向架。
        for height, blocked, mono in [
            (5.0, False, False),
            (5.0, True, True),
            (10.4, True, False),
            (16.1, False, True),
        ]:
            report = street_in_tunnel(tube, ground(height), mono)
            self.assertGreater(report["tunnelTests"], 0)
            self.assertEqual(report["tunnel"] > 0, blocked)
        tube[:, 4] += 300
        self.assertEqual(street_in_tunnel(tube, ground(11.0), False)["tunnelTests"], 0)

    def test_disconnected_bores_do_not_create_a_fictitious_tunnel(self):
        tube = np.array(
            [[0, 10, 0, 1, 2, 0, 1, 0], [1, 10, -2, 3, 4, 1, 1, 0], [1, 10, -6, 7, 6, 1, 1, 0]],
            float,
        )
        self.assertEqual(street_in_tunnel(tube, ground(12.0), False)["tunnelTests"], 0)

    def test_paired_approach(self):
        with TemporaryDirectory() as folder:
            filename = Path(folder) / "test.tunnels"
            frames = np.array(
                [
                    [4.8 * side, 8, -k, k, 2 + k, other, 1, 0]
                    for side, other in ((0.5, 0), (-0.5, 1))
                    for k in range(0, 40, 2)
                ]
            )
            frames.tofile(filename)
            (portal,) = paired_portals(filename)
            np.testing.assert_array_equal(portal.approach(0), [0, 1])
            self.assertFalse(portal.both_ends)
            frames[frames[:, 5] == 1, 4] += 24
            frames.tofile(filename)
            self.assertEqual(list(paired_portals(filename)), [])

    def test_overhead_clearance(self):
        portal, site = sample(4.0)
        profile = section_grid(portal, site, "dl12")
        self.assertTrue(profile.bridge.all())
        vertices, _, groups = shape(portal, site, profile)
        casing = vertices[groups[2]]
        active = oriented(casing) > 1.0e-6
        _, _, _, _, high = intersect(casing[active], site.paving)
        self.assertGreater(len(high), 0)
        self.assertLess(high.max(), -4.2)

    def test_gallery_normals_follow_roof_and_underside_in_both_directions(self):
        for side in (-1, 1):
            portal, site = sample(4.0)
            portal.normal[:, 0] = side
            profile = section_grid(portal, site, "dl12")
            vertices, attributes, groups = shape(portal, site, profile)
            shell = vertices[groups[2]]
            first, second, third = shell.transpose(1, 0, 2)
            normal = np.cross(second - first, third - first)
            floor = (shell[:, :, 1] < 11.04).all(axis=1)
            self.assertTrue(np.all(normal[floor, 1] < 0))
            self.assertTrue(np.all(normal[~floor, 1] > 0))
            self.assertEqual(len(shell), (len(portal.meters) - 1) * profile.xyz.shape[1] * 2)
            self.assertTrue(np.allclose(attributes[: profile.xyz.shape[1], 0], portal.meters[0]))

    def test_road_above_arch(self):
        portal, site = sample(19.2)
        profile = section_grid(portal, site, "dl12")
        self.assertFalse(profile.bridge.any())
        self.assertLessEqual(profile.xyz[:, :, 1].max(), 19.2 - 0.22)
        self.assertGreater(profile.xyz[:, 14, 1].min(), 12.0 + 5.94)

    def test_reconstruct_tile_seam(self):
        vertices = np.array([[-1.0, 4.0, 0.0], [0.0, 4.0, 1.0], [0.0, 4.0, -1.0], [1.0, 4.0, 0.0]])
        tiles = {"a": {"c": [-2, -2, 0, -2, -2, 2, 0, 2]}, "b": {"c": [0, -2, 2, -2, 0, 2, 2, 2]}}
        sites = {}
        data = Neighborhoods(tiles, sites)
        faces = np.array([[0, 1, 2], [2, 1, 3]])
        data.append(vertices, [faces, [], []], np.zeros((4, 3)), [0, 3], [], None)
        total, groups, roots, _ = unpack({"sites": sites})
        self.assertEqual(total, 2)
        self.assertEqual(len(roots), 2)
        np.testing.assert_array_equal(groups["soil"][0, [1, 2]], groups["soil"][1, [1, 0]])
        sites["a"]["portalGround"]["soil"][0] = -1
        with self.assertRaises(ValueError):
            unpack({"sites": sites})

    def test_wall_has_no_projected_area(self):
        faces = np.array([[[0, -2, -1], [0, 6, -1], [0, 6, 1]]], float)
        self.assertEqual(oriented(faces)[0], 0.0)
        self.assertGreater(walls_over_road(faces, ground(0.0)), 0)
        self.assertEqual(walls_over_road(faces, ground(-8.0)), 0)
        self.assertEqual(walls_over_road(faces, ground(8.0)), 0)

    def test_actual_support_dimensions(self):
        for height, blocked in [(4.64, True), (4.72, False)]:
            parts = [[0, height * 1000, 0, 780000, 9000, 1000, 1640, 2]]
            matrix = transforms(parts)
            collisions = list(vertical_range(matrix, 2, ground(0.0), 4.2))
            self.assertEqual(bool(collisions), blocked)

    def test_adjusted_building_is_used(self):
        lots = np.array([sh.box(0, 0, 10, 10)])
        record = ["area", 2, 3, 7.0, 17.0, sh.get_coordinates(lots[0])[:-1].ravel().tolist()]
        sites = {}
        record2 = [record]
        cuts = step_back(sites, record2, lots, {0: [sh.box(9, 8, 11, 11)]})
        self.assertEqual(len(cuts), 1)
        revised = plots_in_use(record2, {"sites": sites})
        self.assertEqual(revised[0][:5], record[:5])
        self.assertNotEqual(revised[0][-1], record[-1])
        self.assertEqual(buildings(ground(7.5), lots, np.array([[7.0, 17.0]])), 0)
        self.assertGreater(buildings(ground(8.0), lots, np.array([[7.0, 17.0]])), 0)


if __name__ == "__main__":
    unittest.main()
