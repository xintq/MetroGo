#!/usr/bin/env bun
/** 直接读取游戏绘制的钢梁、拱肋、桥塔和桥墩的实例矩阵。
 * 以三维有向包围盒检查列车、跨线单轨和公路各车道，涵盖公轨同层与双层桥。 */
import {strict as assert} from 'node:assert'
import {lines,fullTrip} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'
import {RoadSpace} from '../src/world/viaduct'
import {Materials} from '../src/world/primitives'
import {crossings,buildRiverBridge,riverSupports,riverBanks,crossingAt} from '../src/world/river-city'
import {disposeRightOfWay} from '../src/world/infrastructure'
import {crossingScene} from './geo/crossing-space'
import {measureBridge} from './geo/bridge-obstacles'

const requested=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const rows=[]
let problems=0
let waterMeters=0
for(const line of lines){
  const id=line.id
  if(requested.length && !requested.includes(id))continue
  const trip=fullTrip(id)
  const track=new Track(new Train('T01',trip))
  if(!track.rivers.length)continue
  const water=riverBanks(track.rivers)
  const rivers=crossings[id]??[]
  const reversed=new Track(new Train('T02',{...trip,from:trip.to,to:0}))
  for(let at=.5;at<track.length;at++){
    const d=track.distanceAt(at)
    if(track.environment(d)==='tunnel')continue
    const f=track.frame(d)
    if(!water(f.x,-Infinity,f.z))continue
    assert(crossingAt(track,d),id+' 在水面上方缺少独立桥梁 '+at)
    waterMeters++
  }
  if(!rivers.length)continue
  const scene=crossingScene(id)
  const roads=new RoadSpace(scene.roads,scene.tiles)
  const m=new Materials()
  for(const bridge of rivers){
    const {name,from,to,design,main}=bridge
    const sites=riverSupports(track,bridge,roads)
    const back=riverSupports(reversed,bridge,roads)
    let gap=Infinity,drift=0
    assert(bridge.supports.includes(main[0]) && bridge.supports.includes(main[1]),name+' 缺少主跨支撑')
    for(const [index,s] of sites.entries()){
      const right=back[index]
      const f=s.frame
      assert(s.at>=from && s.at<=to && s.at>(sites[index-1]?.at??-1))
      drift=Math.max(drift,Math.hypot(f.x-right.frame.x,f.z-right.frame.z,s.base-right.base))
      for(const x of [-s.width*.5,0,s.width*.5])for(const z of [-s.length*.5,0,s.length*.5]){
        const foot=f.local(x,0,z)
        const embed=roads.elevation(foot.x,foot.z)-s.base
        assert(Number.isFinite(embed) && embed>1.14,name+' 墩脚未落地 '+s.at)
        gap=Math.min(gap,embed)
      }
    }
    assert(drift<.003,name+' 正反方向墩位不符 '+drift)
    const geometry=buildRiverBridge(m,track,bridge,roads)
    const reverse=buildRiverBridge(m,reversed,bridge,roads)
    const {instances,railTests,roadTests,crossTests,conflicts}=measureBridge(m,geometry,scene,track,
      {start:from,end:to,back:reversed,other:reverse})
    problems+=conflicts
    disposeRightOfWay(geometry)
    disposeRightOfWay(reverse)
    const row={line:id,name,from,to,design,main:main[1]-main[0],supports:sites.length,
      minEmbedment:+gap.toFixed(3),drift:+drift.toFixed(6),instances,railTests,roadTests,crossTests}
    rows.push(row)
    console.log(id,name,instances,railTests,roadTests,crossTests)
  }
  m.dispose()
}
assert.equal(problems,0,'跨江桥梁与车辆净空冲突')
if(!requested.length){
  assert.equal(rows.length,19)
  assert(waterMeters>7500)
}
if(process.argv.includes('--report'))await Bun.write('docs/map-update/river-bridges.json',JSON.stringify({waterMeters,rows},null,2)+'\n')
console.log(rows.length,'座跨江和跨河桥，',waterMeters,'米露天水域投影，所有构件正反向一致')
