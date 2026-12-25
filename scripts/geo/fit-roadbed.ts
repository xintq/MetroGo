#!/usr/bin/env bun
/** 仅对工作副本执行。按可见路面的精确交点修正路床，不改变车流和已有林地分布。 */
import { strict as assert } from 'node:assert'
import { join,resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { GeoTile } from '../../src/world/street-projection.ts'
import type { Road } from '../../src/world/roads.ts'
import { roadContacts } from './road-contact.ts'
import { stitch,adjustTrees,save } from './level-tiles.ts'

const root=resolve(process.argv[2]??'')
const changedOnly=process.argv.includes('--changed-only')
assert(process.argv[2] && root!==resolve('public/api') && root!==resolve('dist/api'),'请传入独立工作副本的 api 目录')

for(const file of [...new Bun.Glob('*.gz').scanSync(join(root,'scenes'))].sort()){
  const name=join(root,'scenes',file)
  const scene=JSON.parse(gunzipSync(await Bun.file(name).bytes()).toString()) as {tiles:Record<string,GeoTile>; roads:Road[]}
  const {tiles,roads}=scene
  const previous=new Map<GeoTile,number[]>()
  if(changedOnly)for(const tile of Object.values(tiles))previous.set(tile,tile.e.slice())
  const shift=new Map<GeoTile,Float32Array>()
  const before=roadContacts(tiles,roads,({tile,corners,weights},clearance)=>{
    if(clearance>=.055)return
    if(!shift.has(tile))shift.set(tile,new Float32Array(tile.e.length))
    const lower=shift.get(tile)!
    const amount=(.158-clearance)/(weights[0]**2+weights[1]**2+weights[2]**2)
    for(let i=0;i<3;i++){
      const index=corners[i].index
      lower[index]=Math.max(lower[index],amount*weights[i])
    }
  })
  assert.equal(before.missing,0,file+' 缺少地表')
  let vertices=0
  for(const [tile,changes] of shift){
    for(let i=0;i<changes.length;i++){
      const units=Math.round(changes[i]*5)
      if(!units)continue
      tile.e[i]-=units
      vertices++
    }
  }
  stitch(tiles)
  const result=roadContacts(tiles,roads)
  assert.equal(result.buried,0,file+' 仍有遮挡')
  // 缝合会同时改变相邻地块的边界，按最终网格查找受影响的林地。
  const changed=changedOnly?new Set(Object.values(tiles).filter(tile=>{
    const old=previous.get(tile)!
    return tile.e.some((value,i)=>value!==old[i])
  })):undefined
  const trees=await adjustTrees(tiles,root,changed)
  if(changedOnly)assert.equal(trees.uncovered,0,file+' 植被缺少对应的地表')
  await save(name,new TextEncoder().encode(JSON.stringify(scene)))
  console.log(file,{vertices,before:before.min,after:result.min,trees})
}
