#!/usr/bin/env bun
/** 直接读取游戏的地形面索引，包括滨水裁边和粗、细网格的交界。供道路剖面局部开挖使用。 */
import {join,resolve} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {terrainSurface} from '../../../src/world/terrain-grid'
import type {CrossingScene} from '../crossing-space'

const output=resolve(process.argv[2])
const source=resolve(process.env.METRO_DIR??'public/api','scenes')
const names=process.argv.slice(3)
const routes=names.length?names:[...new Bun.Glob('*.gz').scanSync(source)].map(f=>f.slice(0,-3)).sort()
for(const id of routes){
  const filename=join(source,id+'.gz')
  const {tiles}=JSON.parse(gunzipSync(await Bun.file(filename).bytes()).toString()) as CrossingScene
  const writer=Bun.file(join(output,id+'.land')).writer()
  let faces=0
  for(const tile of Object.values(tiles)){
    const {positions,indices}=terrainSurface(tile)
    writer.write(new Uint32Array([positions.length/3,indices.length/3]))
    writer.write(new Float64Array(positions))
    writer.write(new Uint32Array(indices))
    faces+=indices.length/3
  }
  await writer.end()
  console.log(id,faces,'个地表三角形')
}
