"""独立小场景回归。可在不读取外部地图的情况下检查几何算法。"""
import unittest
from types import SimpleNamespace

import numpy as np
import shapely as sh

from continuity import continuous
from lane_contact import wheel_traces
from solids import vertical_range
from streets import align,deduplicate
from surfaces import compare,oriented
from topology import folded_junction


def mesh(triangles):
    faces = np.array(triangles,float)
    oriented(faces)
    polygons = sh.polygons(faces[:,:,[0,2]])
    tree = sh.STRtree(polygons)
    return SimpleNamespace(faces=faces,tree=tree,lo=faces.min(axis=1),hi=faces.max(axis=1),extent=lambda:tree)


def strip(x1,x2,level):
    a,b = [x1,level,-1],[x1,level,1]
    c,d = [x2,level,-1],[x2,level,1]
    return [[a,b,c],[c,b,d]]


def test_run(road):
    line = np.array([[[0.,0.,0.],[8.,0.,0.]]])
    return continuous(line,np.array([0]),np.array([0]),road,road.tree)


class SurfaceTests(unittest.TestCase):
    def test_gap_between_samples(self):
        # 只看两端和中点会通过；三角面裁切应能抓住 8 米街道内 2 厘米的缺口。
        paving = mesh(strip(0.,2.31,0.)+strip(2.33,8.,0.))
        outcome = test_run(paving)
        self.assertEqual(outcome["missing"],1)
        self.assertAlmostEqual(outcome["maximum"][0],.02)

    def test_different_decks_do_not_close_gaps(self):
        paving = mesh(strip(0.,3.,0.)+strip(5.,8.,0.)+strip(0.,8.,6.))
        self.assertEqual(test_run(paving)["maximum"][0],2.)

    def test_only_one_wheel_crosses_a_hole(self):
        # 路中心和所有断面点都有路，仅一侧轮迹途中有 2 厘米长的缺口。
        middle = np.array(strip(2.31,2.33,0.))
        middle[:,:,2] = np.minimum(.63,middle[:,:,2])
        road = mesh(strip(0.,2.31,0.)+middle.tolist()+strip(2.33,8.,0.)+strip(0.,8.,6.))
        lanes = np.array([[7,2,d,d,0,0,0,1,1.8] for d in (0.,2.,4.,6.,8.)])
        self.assertEqual(test_run(road)["missing"],0)
        traces = wheel_traces(road,lanes)
        self.assertEqual(traces["segments"],12)
        self.assertEqual(traces["missing"],1)
        self.assertAlmostEqual(traces["maximum"][0],.02)
        self.assertEqual(traces["samples"][0][:4],[7,2,2.,.79])

    def test_wheel_traces_do_not_join_unrelated_lanes(self):
        road = mesh(strip(0.,2.,0.)+strip(4.,6.,0.)+strip(8.,10.,0.))
        lanes = np.array([[key,lane,d,start+d,0,0,0,1,1.8]
                          for key,lane,start in [(4,0,0),(4,1,4),(5,1,8)] for d in (0.,2.)])
        traces = wheel_traces(road,lanes)
        self.assertEqual(traces["segments"],9)
        self.assertEqual(traces["missing"]+traces["steps"],0)

    def test_curb_height_step(self):
        paving = mesh(strip(0.,4.,0.)+strip(4.,8.,.14))
        outcome = test_run(paving)
        self.assertEqual(outcome["missing"],0)
        self.assertEqual(outcome["steps"],1)
        self.assertAlmostEqual(outcome["maximum"][1],.14)

    def test_ramp_and_crossing(self):
        paving = mesh(strip(0.,8.,0.))
        paving.faces[:,:,1] = .08*paving.faces[:,:,0]
        self.assertEqual(test_run(paving)["steps"],0)
        self.assertAlmostEqual(test_run(paving)["maximum"][2],.08)
        other = paving.faces.copy()
        other[:,:,1] = .25
        area,lo,hi = compare(paving.faces,other,np.array([0]),np.array([0]))
        self.assertGreater(area[0],0.)
        self.assertLess(lo[0],0.)
        self.assertGreater(hi[0],0.)

    def test_elevated_girder_and_ground_column(self):
        paving = mesh(strip(0.,8.,0.))
        members = np.repeat(np.eye(4)[None],3,axis=0)
        members[:,:3,:3] *= np.array([[6.,1.,.8],[.9,8.,.9],[.9,8.,.9]])[:,:,None]
        members[:,3,:3] = [[4.,5.6,0.],[4.,3.,0.],[4.,3.,2.2]]
        hits = list(vertical_range(members,2,paving,4.2))
        self.assertEqual(set(row[0] for row in hits),{1})

    def test_duplicate_return_and_real_loop(self):
        p = [0,0,0,0,0, 100,0,0,100,0, 100,0,0,100,0, 0,0,0,200,0]
        roads = [dict(points=p,one=False,bridge=False) for _ in range(2)]
        roads[1]["points"] = p.copy()
        roads[1]["points"][12] = 45
        limits = [[40,100,80,30],[25]*4]
        tiles = dict(a={"ways":[[0,0,2],[0,2,3],[1,0,3]]})
        self.assertEqual(deduplicate(roads,tiles,limits),{0:1})
        self.assertEqual(tiles["a"]["ways"],[[0,0,1],[1,0,3]])
        self.assertEqual(list(limits[0]),[30,80])
        self.assertEqual(len(roads[1]["points"]),20)

    def test_distant_road_grid(self):
        raw = np.array([[-43786.0231,1413.281],[40697.0157,-19519.252]])
        grid = align(raw)
        self.assertTrue(np.array_equal(grid,grid.astype(np.float32)))
        self.assertLessEqual(np.max(abs(raw-grid)),.5/256)

    def test_return_tip_requires_matching_source_junction(self):
        # 末端顺着原路缩短时可以恢复交点。同样距离的平行路、不同名路和真实尽端均不能接上。
        net = SimpleNamespace(
            roads=[dict(name="水灵山路")], truncated={0: 1}, head=[0], tail=[1],
            xy=np.array([[0.0, 0.0], [4.25, 0.0]]), offset=np.zeros(2),
        )
        road = [[0, 0], [800, 0]]
        first = (1, dict(name="水灵山路"), 1, road)
        second = (2, dict(name="水灵山路"), 0, road[::-1])
        cross_street = (3, dict(name="海王路"), 1, [[800, -500], [800, 0], [800, 500]])
        source = [first, second, cross_street]
        self.assertEqual(folded_junction(net, 0, 1, source), source)
        self.assertFalse(folded_junction(net, 0, 1, [first, second]))
        alternate = (2, dict(name="海王路"), 0, road[::-1])
        self.assertFalse(folded_junction(net, 0, 1, [first, alternate, cross_street]))
        road[1][1] = 100
        self.assertFalse(folded_junction(net, 0, 1, source))
        road[1][1] = 0
        net.truncated.clear()
        self.assertFalse(folded_junction(net, 0, 1, source))


if __name__=="__main__":
    unittest.main()
