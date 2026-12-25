#!/usr/bin/env bun
/** 复核相邻公路桥生成的几何、通行空间及沿江道路露出水面的位置。 */
import {strict as assert} from 'node:assert'
import {Group} from 'three'
import {fullTrip} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'
import {riverBanks} from '../src/world/river-city'
import {riverHighway} from '../src/world/river-highways'
import {edgeAt} from '../src/world/roads'
import {roadPose} from '../src/world/road-flow'
import {NO_ROAD_PIER,RoadSpace} from '../src/world/viaduct'
import {Batch,Materials,release} from '../src/world/primitives'
import {parallelBridges} from './geo/chongqing/parallel-bridges'
import {crossingScene} from './geo/crossing-space'
import {measureBridge} from './geo/bridge-obstacles'

const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const rows=[]
const missing=[]
let errors=0,piers=0
for(const [id,plans] of Object.entries(parallelBridges)){
  if(selected.length && !selected.includes(id))continue
  const scene=crossingScene(id)
  const space=new RoadSpace(scene.roads,scene.tiles)
  const track=new Track(new Train('T01',fullTrip(id)))
  const water=riverBanks(track.rivers)
  const m=new Materials()
  const b=new Batch(m)
  const group=new Group()
  group.name=id+' 临江公路'
  let tests=0
  for(const [idx,road] of scene.roads.entries()){
    if(road.retired)continue
    for(let i=0;i<road.points.length/5;i++){
      const e=edgeAt(road,i)
      for(const side of [-1,0,1]){
        const x=e.x+side*e.half*e.rightX,z=e.z+side*e.half*e.rightZ
        if(!water(x,-Infinity,z))continue
        if(water(x,e.y,z))missing.push([id,idx,i,side,e.y])
        tests++
      }
    }
  }
  for(const {number,limits,sites,beam} of plans){
    const road=scene.roads[number]
    const span=road.waterBridge
    assert(span,id+' '+number+' 缺少河面桥跨')
    assert.deepEqual([span.from,span.to],beam??limits)
    assert.deepEqual(span.supports.map(row=>row[0]),sites)
    assert(!road.retired)
    for(const [at,y] of span.supports){
      const f=roadPose(road,at,0)
      assert(at>=span.from && at<span.to)
      assert(space.elevation(f.x,f.z)>y+1 && f.y-y>3,id+' 柱脚或路面不完整 '+number+' '+at)
      piers++
    }
    let previous=edgeAt(road,0)
    for(let i=1;i<road.points.length/5;i++){
      const edge=edgeAt(road,i)
      if(edge.distance>span.from && previous.distance<span.to){
        riverHighway(b,road,span,previous,edge)
        const inside=edge.distance>=span.from && edge.distance<span.to
        if(inside)assert(road.points[i*5+4]&NO_ROAD_PIER,id+' 重复公路墩 '+number)
      }
      previous=edge
    }
  }
  b.finish(group)
  const measured=measureBridge(m,group,scene,track)
  errors+=measured.conflicts
  const row={line:id,decks:plans.length,piers:plans.reduce((n,r)=>n+r.sites.length,0),waterChecks:tests,...measured}
  console.log(JSON.stringify(row))
  rows.push(row)
  release(group)
  m.dispose()
}
if(missing.length)console.error('路面低于水位',JSON.stringify(missing.slice(0,20)))
assert.equal(missing.length,0)
assert.equal(errors,0,'临江公路桥构件侵入车道或铁路')
if(!selected.length)assert.equal(rows.reduce((n,row)=>n+row.decks,0),45)
if(process.argv.includes('--report'))await Bun.write('docs/map-update/river-roads.json',JSON.stringify(rows,null,2)+'\n')
console.log(rows.length,'个相邻公路桥场景，支承点',piers)
