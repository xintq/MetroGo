#!/usr/bin/env bun
/** 计算能够使受限洞口进入远景队列的所有地块。使用和画面相同的跨桥关联与邻接规则。 */
import {strict as assert} from 'node:assert'
import {join,resolve} from 'node:path'
import {bridgeNeighbors,outerStreets,WHOLE_STREET_BLOCK} from '../../../src/world/street-stream'
import {edgeAt} from '../../../src/world/roads'
import {streetScene} from './rendered'

const api=process.env.METRO_DIR??'public/api'
const root=resolve(process.argv[2])
const output=join(root,'background-blocks.json')
assert(!await Bun.file(output).exists())
const result:Record<string,string[]>={}

for(const file of new Bun.Glob('*.json').scanSync(join(root,'reports'))){
  const line=file.slice(0,-5)
  const {sheltered}=await Bun.file(join(root,'reports',file)).json()
  if(!sheltered.length)continue
  const {roads,tiles}=await streetScene(line,join(api,'scenes'),join(root,'paving'))
  const groups=bridgeNeighbors(tiles,roads)
  const visible=new Map(Object.keys(tiles).map(key=>[key,outerStreets(tiles,new Set([key]),groups)]))
  for(const [id,side] of sheltered){
    const road=roads[id]
    const end=side<0?0:road.points.length/5-1
    const tip=edgeAt(road,end)
    const actual=Object.keys(tiles).filter(label=>tiles[label].ways?.some(
      ([row,a,b])=>row===id && (a===end || b===end)))
    assert(actual.length>0,line+' 缺少公路洞口所属地块 '+id)
    const providers=new Set(actual)
    for(const [key,outer] of visible){
      for(const to of actual){
        const mask=outer.get(to)
        if(!mask)continue
        const c=tiles[to].c
        const u=Math.hypot(c[2]-c[0],c[3]-c[1]),v=Math.hypot(c[4]-c[0],c[5]-c[1])
        const dx=tip.x-c[0],dz=tip.z-c[1]
        const x=(dx*(c[2]-c[0])+dz*(c[3]-c[1]))/u
        const z=(dx*(c[4]-c[0])+dz*(c[5]-c[1]))/v
        const gaps=[x,u-x,z,v-z,Math.hypot(x,z),Math.hypot(u-x,z),Math.hypot(x,v-z),Math.hypot(u-x,v-z)]
        if(mask===WHOLE_STREET_BLOCK || gaps.some((gap,i)=>gap<456+road.width && mask&(1<<i))){
          providers.add(key)
        }
      }
    }
    result[[line,id,side].join('/')]=[...providers].sort()
  }
}
await Bun.write(output,JSON.stringify(result,null,2)+'\n')
