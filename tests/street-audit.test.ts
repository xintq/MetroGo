import { describe, expect, test } from 'bun:test'
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compare, FaceIndex } from '../scripts/geo/road_surface/faces'
import { inspectLanes, surfaceLevel } from '../scripts/geo/road_surface/lane-audit'
import { junctions } from '../scripts/geo/road_surface/street-profile'
import { crossings, terrain, waterHeights } from '../scripts/geo/road_surface/surface-audit'
import type { StreetPlan } from '../src/world/road-plan'
import type { GeoTile } from '../src/world/street-projection'

function triangle(y: number) {
  return [0,y,0, 10,y,0, 0,y,10]
}

function lane(x: number, id = 0) {
  return [10, id, x, x, 0, 2, 0, 1, 2.5]
}

describe('实绘公路网格', () => {
  test('斜面部分相交时只取交片的高差，正反绕序不改变结果', () => {
    const slope = [0,0,0, 10,10,0, 0,0,10]
    for (const mask of [[5,1,0, 15,1,0, 5,1,10], [5,1,10, 15,1,0, 5,1,0]]) {
      expect(compare(slope, 0, mask, 0)).toEqual({ area: 12.5, low: 4, high: 9 })
    }
    expect(compare(slope, 0, [10,0,0, 15,0,0, 10,0,10], 0).area).toBe(0)
  })

  test('重复铺装、层间净空不足和轨道侵入分别计数', () => {
    const track = new Float64Array([0,2,1, ...triangle(0)])
    const layers = (height: number) => new FaceIndex([...triangle(0), ...triangle(height)])
    expect(crossings(layers(0), track).overlaps).toBe(1)
    expect(crossings(layers(5), track).tooClose).toBe(1)
    expect(crossings(layers(6), track).tooClose).toBe(0)
    expect(crossings(layers(9), track).rail).toBe(1)
    expect(surfaceLevel(layers(9), 2, 9.5, 2)).toBe(9)
    expect(surfaceLevel(layers(9), 2, 4, 2)).toBeNaN()
    expect(() => crossings(layers(6), track.slice(1))).toThrow('轨道走廊长度无效')
  })

  test('左右轮迹独立检查，车道切换不补连，被柱子拦住的车身会报错', () => {
    const road = new FaceIndex(triangle(0))
    const lanes = new Float64Array([...lane(1), ...lane(5), ...lane(6, 1), ...lane(8, 1)])
    const column = new Float32Array([1,0,0,0, 0,2,0,0, 0,0,1,0, 3,1,2,1])
    const { wheelContact, traffic } = inspectLanes(road, lanes, [{ tile: 1, kind: 2, data: column }])
    expect(wheelContact.points).toBe(12)
    expect(wheelContact.missing).toBe(1)
    expect(wheelContact.traces.segments).toBe(6)
    expect(wheelContact.traces.missing).toBe(1)
    expect(traffic.lanes).toBe(2)
    expect(traffic.blocked).toBe(1)
    expect(() => inspectLanes(road, lanes.slice(1), [])).toThrow('车道断面不完整')
  })

  test('同层共点必须接到同一片路面，错连到上跨道路时记录高差', () => {
    const road = new FaceIndex([...triangle(0), ...triangle(6)])
    const xyz = new Float64Array([0,0,2, 4,0,2, 2,6,0, 2,6,4])
    const row = [7,10,20,0,0,1,0,200,200]
    const begin = new Uint32Array([0,2,4])
    expect(junctions([row], begin, xyz, road)).toMatchObject({ failed: 1, peak: 6 })
    xyz[7] = xyz[10] = 0
    expect(junctions([row], begin, xyz, road).failed).toBe(0)
  })

  test('道路跨水时排除岛洞，低于水面净高阈值的顶点会报错', () => {
    const lake = [-1,-1, 11,-1, 11,11, -1,11]
    const island = [1,1, 1,3, 3,3, 3,1]
    const road = new FaceIndex(triangle(1))
    expect(waterHeights(road, 0, [lake, island])).toMatchObject({ area: 46, minimum: 1, low: 0 })
    expect(waterHeights(road, .9, [lake])!.low).toBeGreaterThan(0)
    const dry = new FaceIndex([1.5,0,1.5, 2,0,1.5, 1.5,0,2])
    expect(waterHeights(dry, 1, [lake, island])).toBeUndefined()
  })

  test('挖方地表侵入铺装时记录面号，并独立核查墙脚高程和新增面的朝向', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'metro-street-ground-'))
    try {
      const file = join(folder, 'tile.ground')
      const mesh = new ArrayBuffer(56)
      new Uint32Array(mesh, 0, 2).set([3,1])
      new Float32Array(mesh, 8, 9).set(triangle(1))
      new Uint32Array(mesh, 44, 3).set([0,1,2])
      await Bun.write(file, mesh)
      const tiles = { A: {} as GeoTile }
      const plan = { cuts: { A: { faces: [0,1,2] } } } as unknown as StreetPlan
      const result = terrain(file, tiles, plan, new FaceIndex(triangle(1.02)), [[2,0,2], [9,0,9]])
      expect(result.report).toMatchObject({ buried: 1, inverted: 1, minimum: .02 })
      expect(result.levels[0]).toBe(1)
      expect(result.levels[1]).toBeNaN()
    } finally {
      await rm(folder, { recursive: true })
    }
  })
})

test('命令拒绝覆盖、链接到输入目录的路径、非法线路和缺图的全网检查', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'metro-street-check-'))
  try {
    const api = join(folder, 'api')
    await mkdir(api)
    await Bun.write(join(api, 'network.json'), JSON.stringify([{ id: 'qd8', stations: [{ type: 'ground' }] }]))
    const link = join(folder, 'alias')
    await symlink(api, link, 'dir')
    function reject(mode: string, ...args: string[]) {
      const result = Bun.spawnSync([process.execPath, 'scripts/geo/road_surface/check.ts', mode, ...args], {
        env: { ...process.env, METRO_DIR: api }
      })
      expect(result.exitCode).not.toBe(0)
      return result.stderr.toString()
    }
    expect(reject('stations', folder)).toContain('尚不存在')
    expect(reject('stations', join(link, 'report'))).toContain('输入数据目录之外')
    expect(reject('streets', folder, '../qd8')).toContain('找不到露天线路')
    expect(reject('streets', folder, 'qd8', 'qd8')).toContain('重复指定')
    expect(reject('streets', folder)).toContain('找不到露天线路或铺装 qd8')
  } finally {
    await rm(folder, { recursive: true })
  }
})
