import { expect, test } from 'bun:test'
import { continuous, segment } from '../scripts/geo/road_surface/continuity'
import { FaceIndex, readJson } from '../scripts/geo/road_surface/faces'
import { obstructions, verifyGeometry } from '../scripts/geo/road_surface/station-audit-geometry'
import { stationMesh } from '../scripts/geo/road_surface/station-mesh'
import type { SurfaceSite } from '../src/world/overground'

function strip(start:number, end:number, low=0, high=low) {
  return [
    start,low,-1, end,high,-1, end,high,1,
    start,low,-1, end,high,1, start,low,1,
  ]
}

test('反向行驶时仍能识别坡面和错台，其他高度的桥面不能补齐缺口', () => {
  const road = new FaceIndex([...strip(0, 4, 0, .4), ...strip(4, 6, 8), ...strip(6, 10, .45)])
  const forward = segment(road, 0, 0, 0, 10, .45, 0)
  const backward = segment(road, 10, .45, 0, 0, 0, 0)
  for (const result of [forward, backward]) {
    expect(result.gap).toBeCloseTo(2)
    expect(result.step).toBeCloseTo(.05)
    expect(result.grade).toBeCloseTo(.1)
  }
  expect(forward.first).toBeCloseTo(backward.last)
  expect(forward.last).toBeCloseTo(backward.first)
})

test('测线不跨越退化面，空路面按整段缺失计算', () => {
  for (const road of [new FaceIndex([]), new FaceIndex(strip(1, 1))]) {
    expect(segment(road, 0, 0, 0, 2, 0, 0)).toMatchObject({gap:2, pieces:0})
  }
})

test('相邻路段在接缝错台时报告前段，独立线路分别测量', () => {
  const road = new FaceIndex([...strip(0, 5), ...strip(5, 10, .02)])
  const lines = Float64Array.of(0,0,0, 5,0,0, 5,.02,0, 10,.02,0)
  const report = continuous(lines, [4,4], [2,3], road)
  expect(report.steps).toBe(1)
  expect(report.samples).toEqual([[4,2,0,.02,0]])
  expect(continuous(lines, [4,5], [2,3], road).steps).toBe(0)
  expect(continuous(lines, [4,4], [2,4], road).steps).toBe(0)
  expect(() => continuous(lines, [4], [2,3], road)).toThrow('测线坐标和路段编号数量不符')
})

test('逐段报告超过坡度或缺口上限的轮迹，窄接缝不误报', () => {
  const road = new FaceIndex([...strip(0, 1, 0, .21), ...strip(1.005, 2, .21)])
  const line = Float64Array.of(0,0,0, 2,.21,0)
  const report = continuous(line, [0], [0], road, .20)
  expect(report).toMatchObject({sharp:1, missing:0, steps:0, maximum:[.005,0,.21]})
  expect(continuous(line, [0], [0], new FaceIndex(strip(0, 1.99)))).toMatchObject({missing:1})
})

test('同一构件压到两块路面只报一次，抬高到净空上方即通过', () => {
  const street = new FaceIndex(strip(0, 10))
  const box = (y:number) => [2, 1,0,0,0, 0,1,0,0, 0,0,1,0, 5,y,0,1]
  expect(obstructions([box(1)], street)).toHaveLength(1)
  expect(obstructions([box(4.7)], street)).toHaveLength(0)
  expect(obstructions([box(3)], street, 2.45)).toHaveLength(0)
})

test('复算兴工街站区的道路、步道和嵌轨，删除实绘面后检出断路', async () => {
  const site = await readJson<SurfaceSite>('public/api/places/429.gz')
  const mesh = stationMesh(site, {models:true, railwork:true, plots:true})
  const result = verifyGeometry('public/api', 429, site.tiles, mesh)
  expect(result.counts).toMatchObject({sampledSegments:3875, observations:104625})
  expect(result.report).toMatchObject({roadFaces:35211, interruptions:0, crossings:0, intrusions:0, sceneryConflicts:0})
  expect(result.walking?.segments).toBeGreaterThan(0)
  expect(result.trams?.segments).toBeGreaterThan(0)
  mesh.groups[0].triangles.length = 0
  const broken = verifyGeometry('public/api', 429, site.tiles, mesh)
  expect(broken.report.interruptions).toBeGreaterThan(0)
  expect(broken.walking?.missing).toBeGreaterThan(0)
})
