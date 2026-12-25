#!/usr/bin/env bun
/** 仅在离线副本里给大坪洞口外的低位走行梁留出道路中央的下沉通道。
 * 长江二路两幅路原有折线穿过挡墙，沿各自所在侧平滑退让。保留道路接点、车道数量和交通方向。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {join,resolve} from 'node:path'
import {fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {edgeAt,type Road} from '../../../src/world/roads'
import {NEAR_RAIL,NO_OVERHEAD} from '../../../src/world/viaduct'
import {smooth} from '../../../src/world/primitives'
import {save} from '../level-tiles'

const directory=resolve(process.argv[2]??'')
assert(process.argv[2] && directory!==resolve('public/api') && directory!==resolve('dist/api'),'只可修改独立的地图副本')
const file=join(directory,'scenes/cq2.gz')
const scene=JSON.parse(gunzipSync(await Bun.file(file).bytes()).toString()) as {roads:Road[]}
const track=new Track(new Train('T01',fullTrip('cq2')))
const axis=Array.from({length:1901},(_,i)=>{
  const at=8050+i*.25
  const d=track.distanceAt(at)
  const frame=track.deckFrame(d)
  const p=frame.local(-track.gap(d)*.5,0)
  return {x:p.x,z:p.z,at,rightX:Math.cos(frame.yaw),rightZ:-Math.sin(frame.yaw)}
})
function closest(x:number,z:number){
  let best=Infinity,nearest=axis[0]
  for(const sample of axis){
    const value=(sample.x-x)**2+(sample.z-z)**2
    if(value<best){best=value;nearest=sample}
  }
  const lateral=(x-nearest.x)*nearest.rightX+(z-nearest.z)*nearest.rightZ
  return {...nearest,lateral}
}
for(const [id,side,last] of [[1991,-1,8460],[1602,1,8396]]){
  const road=scene.roads[id]
  const points=road.points
  assert(road.name==='长江二路' && road.one && road.lanes===4 && !road.bridge && !road.transitions)
  let changed=0,largest=0
  const prior=points.slice()
  for(let i=0;i<points.length/5;i++){
    const offset=i*5
    const {x,z,half}=edgeAt(road,i)
    const {at,lateral,rightX,rightZ}=closest(x,z)
    if(at<=8112 || at>=last)continue
    assert(lateral*side>0 && !(points[offset+4]&3),'不得移动道路接点 '+id+' '+i)
    const blend=smooth((at-8112)/92)*smooth((last-at)/(last-8344))
    const shift=Math.max(0,half+7.13-Math.abs(lateral))*blend
    if(shift<.005)continue
    points[offset]+=Math.round(shift*side*rightX*100)
    points[offset+2]+=Math.round(shift*side*rightZ*100)
    points[offset+4]|=NEAR_RAIL|NO_OVERHEAD
    largest=Math.max(largest,shift)
    changed++
  }
  assert(changed>25 && largest<8.5,'长江二路原始断面或桥位已改变')
  // 将新增弧长计入车辆位置，不改变接线位置或道路末端。
  let gain=0
  function distance(row:number[],i:number){
    return Math.hypot(row[i]-row[i-5],row[i+1]-row[i-4],row[i+2]-row[i-3])
  }
  for(let i=5;i<points.length;i+=5){
    gain+=distance(points,i)-distance(prior,i)
    points[i+3]=prior[i+3]+Math.round(gain)
    assert(points[i+3]>points[i-2])
  }
  console.log(road.name,id,changed,'个断面，最大平移',largest.toFixed(2),'米，长度变化',(gain*.01).toFixed(2),'米')
}
await save(file,new TextEncoder().encode(JSON.stringify(scene)))
