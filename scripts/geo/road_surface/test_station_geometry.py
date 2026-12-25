"""用可复现的小场景检查局部坡度、分层及支路用途，不依赖外部地图包。"""

import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import shapely as sh

from station_grade import measurements
from station_verify import Drawing, inspect_lines, paths
from station_ends import EndSurvey
from station_gallery import connect_gallery
from station_traces import derivatives, wheel_traces
from station_grid import Grid
from lane_contact import supported


def tiles():
    return {"14-10-10": dict(c=[0, 0, 512, 0, 0, 512, 512, 512], e=[0] * 4225, r=[])}


def road(a, b, z=100):
    return [2.0, a, 0.12, z, b, 0.12, z, -1]


def strip(a, b, h):
    p, q = [a, h, 99.0], [a, h, 101.0]
    r, s = [b, h, 99.0], [b, h, 101.0]
    return [[p, q, r], [q, r, s]]


class StationGeometryTests(unittest.TestCase):
    def test_outer_tire_does_not_snap_to_lower_level(self):
        samples = np.array([[102.25, 0.0, 100.0], [102.25, 0.0, 101.15], [102.25, 6.2, 101.15]])
        top = np.asarray(strip(100, 104, 0.0))
        low = top + [0.0, 6.2, 1.0]
        faces = np.vstack([top, low])
        rows = np.repeat(np.arange(len(samples)), len(faces))
        ids = np.tile(np.arange(len(faces)), len(samples))
        self.assertEqual(supported(samples, faces, rows, ids).tolist(), [True, False, True])

    def test_junction_step(self):
        base = tiles()
        base["14-10-10"]["r"] = [road(100, 104), road(104, 108)]
        pavement = Drawing(np.asarray(strip(100, 104, 0.12) + strip(104, 108, 0.20)))
        check = inspect_lines({"tiles": base}, [], pavement)
        self.assertEqual(check["lines"], 6)
        self.assertEqual(check["roadJoints"], 1)
        self.assertEqual(check["maximumStep"], 0)
        self.assertAlmostEqual(check["maximumJointStep"], 0.08)
        self.assertEqual(check["interruptions"], 1)

    def test_steep_tire_trace(self):
        # 中线平坦，但车轮离中心约 1.2 米，一段短凸起只压到左轮。
        base = tiles()
        cells = [0] * 81
        cells[2 * 9 + 3] = 38
        base["14-10-10"]["slopes"] = dict(divisions=8, cells={"0": cells})
        row = road(1.05, 7.24, 3.21)
        row[0] = 4.25
        group = [("14-10-10", 0, row)]
        _, _, delta, span, _, cutoff = measurements({"tiles": base}, [], group, wheels=True)
        self.assertEqual(cutoff, 17)
        self.assertLess(float((abs(delta[:cutoff]) / span[:cutoff]).max()), 0.03)
        self.assertGreater(float(abs(delta[cutoff:]).max()), 0.36)

    def test_both_directions_on_sloped_tile(self):
        base = tiles()
        base["14-10-10"]["e"] = np.tile(np.arange(65) * 2, 65).tolist()
        grid = Grid(base)
        a = np.array([[10.2, 33.25], [71.77, 52.51]])
        b = a[::-1].copy()
        traces = wheel_traces(grid, a, b, np.array([4.3, 4.3]))
        _, matrix = grid.observe(traces[:, :2])
        _, pressure, _ = derivatives(grid, matrix, traces)
        target = 0.05 * abs((a[1, 0] - a[0, 0]) / np.linalg.norm(a[1] - a[0]))
        self.assertAlmostEqual(float(pressure.max()), target, places=7)
        self.assertAlmostEqual(float(pressure.min()), -target, places=7)

    def test_approaches_use_revised_width(self):
        base = tiles()
        key = "14-10-10"
        base[key]["r"] = [road(100, 104), road(104, 108)]
        groups = paths({"tiles": base}, [{}, {"rows": {key: [1]}, "widths": {key: {"1": 1.9}}}])
        self.assertEqual(groups[0][0][2][0], 2.0)
        self.assertEqual(groups[1][0][2][0], 1.9)
        self.assertEqual(base[key]["r"][1][0], 2.0)

    @patch("station_ends.origin", return_value=np.zeros(2))
    def test_distinguish_entrance_and_dead_end(self, _origin):
        data = tiles()
        key = "14-10-10"
        data[key]["r"] = [road(100, 120), road(120, 140), road(150, 170)]
        ways = SimpleNamespace(
            ids=[1, 2, 3, 4],
            tags=[
                dict(highway="service", service="parking_aisle"),
                dict(highway="residential"),
                dict(highway="residential", tunnel="yes"),
                dict(highway="service"),
            ],
            index=sh.STRtree(
                [
                    sh.LineString([[a, 100], [b, 100]])
                    for a, b in [(100, 120), (120, 140), (140, 150), (150, 170)]
                ]
            ),
        )
        count = EndSurvey(ways).destinations(dict(tiles=data, rail={"line": "dl12"}))
        self.assertEqual(count, 2)
        ends = data[key]["stationEnds"]
        self.assertEqual(ends[0]["kind"], "parking_aisle")
        self.assertEqual([(v["row"], v["end"]) for v in ends], [(0, 0), (2, 1)])

    def test_gallery_has_one_common_floor(self):
        def portal(x, y, sign):
            records = [[x + i * sign, y, 0, 0, 2700 * sign, 0] for i in [0, 1000, 2000]]
            return dict(
                mode="ramp",
                covered=False,
                height=5480,
                compact=False,
                clearance=128,
                floor=np.asarray(records).ravel().tolist(),
            )

        pair = [portal(10000, 11000, 1), portal(26000, 11800, -1)]
        space = SimpleNamespace(
            through=lambda *_: True,
            hits=lambda *_: False,
            land=SimpleNamespace(observe=lambda xy: (np.zeros(xy.shape[:-1]),)),
        )
        self.assertIsNotNone(connect_gallery(pair, space))
        self.assertTrue(all(p["through"] for p in pair))
        self.assertEqual(pair[0]["inner"], pair[1]["inner"])
        self.assertEqual(pair[0]["inner"], [18000, 11400, 0])
        self.assertTrue(all(p["bank"][2] == 0 for p in pair))


if __name__ == "__main__":
    unittest.main()
