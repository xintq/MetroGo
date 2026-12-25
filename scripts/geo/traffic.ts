#!/usr/bin/env bun
/** 离线为相交道路编排车辆进入时刻。运行时只查表，不对整座城市逐帧做碰撞求解。 */
import { gunzipSync, gzipSync } from 'node:zlib'
import { mkdir, rename } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { randomSeed } from '../../src/world/primitives.ts'
import { COMPACT_ONLY, FLOW_TICKS, NO_THROUGH_CAR, laneSettings, vehiclePose, throughLanes } from '../../src/world/road-flow.ts'
import type { Road } from '../../src/world/roads.ts'
import {applyStreetPlan,type StreetPlan} from '../../src/world/road-plan.ts'
import {fullTrip} from '../../src/game/network'
import {Train} from '../../src/game/train'
import {Track} from '../../src/world/track'
import {streetKey} from '../../src/world/tram-street'
import {streetLanes} from './tram-space'

const cell=15
const step=1.65
const period=FLOW_TICKS
interface Mark {
  x:number; z:number; y:number
  dx:number; dz:number
  length:number; width:number
  time:number; margin:number
  lane:Lane
}
interface Lane {
  id:number
  lane:number
  road:Road
  span:number
  slots:number[]
  profile?:{marks:Mark[];heavy:boolean}
}

const gridKey=(x:number,z:number)=>Math.floor(x/cell)*100000+Math.floor(z/cell)

function intersects(a:Mark,b:Mark){
  const x=b.x-a.x,z=b.z-a.z
  if(Math.abs(x)>14 || Math.abs(z)>14 || Math.abs(a.y-b.y)>4.65)return false
  const aligned=Math.abs(a.dx*b.dx+a.dz*b.dz)
  const across=Math.abs(a.dx*b.dz-a.dz*b.dx)
  // 在两车各自的长轴和短轴上比较投影，近乎平行的相邻车道仍可同时通过。
  if(Math.abs(x*a.dz-z*a.dx)>a.width+b.width*aligned+b.length*across)return false
  if(Math.abs(x*b.dz-z*b.dx)>b.width+a.width*aligned+a.length*across)return false
  if(Math.abs(x*a.dx+z*a.dz)>a.length+b.length*aligned+b.width*across)return false
  return Math.abs(x*b.dx+z*b.dz)<=b.length+a.length*aligned+a.width*across
}

function reserve(blocked:Uint8Array,start:number,end:number) {
  const n=Math.ceil(end)-Math.floor(start)+1
  const first=(Math.floor(start)%period+period)%period
  blocked.fill(1,first,first+n)
  if(first+n>period)blocked.fill(1,0,first+n-period)
}

function sweptLane(stream:Lane,settings:ReturnType<typeof laneSettings>){
  const {road,lane,span}=stream
  const {speed,forward,offset,reach:turnReach,limit,clock}=settings
  const samples=Math.ceil(span/step)
  const ds=span/samples
  const marks:Mark[]=[]
  let curvature=0
  for(let i=0;i<samples;i++) {
    const meters=(i+.5)*ds
    const here=vehiclePose(road,meters,offset,turnReach)
    const last=marks.at(-1)
    if(last)curvature=Math.max(curvature,Math.hypot(last.dx-here.dx,last.dz-here.dz)/ds)
    const time=clock?.at(meters)
    const seconds=time?.seconds??meters/speed
    const duration=clock?.duration??span/speed
    const margin=time?Math.max(seconds-clock!.at(i*ds).seconds,
      clock!.at((i+1)*ds).seconds-seconds)*10:ds*5/speed
    marks.push({...here,lane:stream,length:0,width:0,time:(forward?seconds:duration-seconds)*10,
                margin:margin+1.35})
  }
  const outer=forward?lane===road.lanes-1:lane===0
  const heavy=limit>=3 && outer && road.rank>=2 && span>=125 && curvature<.051
  const length=heavy?5.5:2.7
  const width=heavy?1.32:1.04
  for(let i=0;i<marks.length;i++){
    const a=marks[i]
    const before=marks[Math.max(i-1,0)],after=marks[Math.min(i+1,marks.length-1)]
    const turn=Math.hypot(after.dx-before.dx,after.dz-before.dz)*.34
    const reach=.54*Math.max(Math.hypot(after.x-a.x,after.z-a.z),Math.hypot(before.x-a.x,before.z-a.z))
    a.length=length+reach+.12
    a.width=width+.06+turn*(length+reach)
  }
  return {marks,heavy}
}

function schedule(stream:Lane,grid:Map<number,Mark[]>,firstDeparture=false){
  const {road,id,lane,slots}=stream
  const settings=laneSettings(id,road,lane)
  const {speed,spacing,limit,clock}=settings
  if(limit===NO_THROUGH_CAR)return 0
  const random=randomSeed(1231467+id*1700043+lane*56773)
  const insert=!stream.profile
  const {marks,heavy}=stream.profile??=sweptLane(stream,settings)
  const blocked=new Uint8Array(period)
  const self:number[]=[]
  for(const a of marks){
    const key=gridKey(a.x,a.z)
    for(let x=-1;x<=1;x++)for(let z=-1;z<=1;z++) {
      const row=grid.get(key+x*100000+z)
      if(!row)continue
      for(const b of row) {
        if(b.lane===stream && Math.abs(a.time-b.time)<200/speed)continue
        if(!intersects(a,b))continue
        const lag=b.time-a.time
        const limit=a.margin+b.margin
        if(b.lane===stream) {
          self.push(lag,limit)
          continue
        }
        for(const entry of b.lane.slots){
          const center=(entry>>3)+lag
          reserve(blocked,center-limit,center+limit)
        }
      }
    }
    if(insert){
      const here=grid.get(key)
      if(here)here.push(a)
      else grid.set(key,[a])
    }
  }

  const count=Math.max(1,Math.round(period*speed/(10*spacing)))
  const gap=period/count
  const start=random()*gap
  const length=heavy?5.5:2.7
  const buffer=Math.max(10*(length*2+4)/speed,10*(length*2+1.2)/(clock?.slowest??speed),gap*.53)
  function protect(tick:number){
    reserve(blocked,tick-buffer,tick+buffer)
    for(let j=0;j<self.length;j+=2){
      const center=self[j],spread=self[j+1]
      reserve(blocked,tick+center-spread,tick+center+spread)
      reserve(blocked,tick-center-spread,tick-center+spread)
    }
  }
  for(const entry of slots)protect(entry>>3)
  const requested=firstDeparture?1:count
  for(let n=slots.length;n<requested;n++){
    const wish=Math.round(start+n*gap+gap*(random()-.5)*.51)
    for(let delta=0;delta<period;delta++){
      const tick=(wish+(delta%2?1:-1)*Math.ceil(delta/2)+period)%period
      if(blocked[tick])continue
      const pick=random()
      const desired=heavy && pick>.846?4:heavy && pick>.683?3:pick>.83?2:pick>.50?1:0
      // 窄弯按整段道路可容纳的车型发车。途中不换车、不隐藏被卡住的车辆。
      const type=limit===COMPACT_ONLY?5:Math.min(desired,limit)
      slots.push((tick<<3)+type)
      protect(tick)
      break
    }
  }
  return count
}

function plan(roads:Road[]){
  const lanes:Lane[]=[]
  const through=throughLanes(roads)
  for(const [id,piece] of roads.entries()){
    const group=through.get(id)
    if(group && group.id!==id){
      piece.departures=Array.from({length:piece.lanes},()=>[])
      continue
    }
    const road=group?.road??piece
    const span=road.points.at(-2)!*.01
    if(road.retired || road.street?.closedSpur){
      road.departures=Array.from({length:road.lanes},()=>[])
      continue
    }
    if(road.dirt || road.rank===0 || span<49)continue
    piece.departures=road.departures=[]
    for(let lane=0;lane<road.lanes;lane++){
      const slots:number[]=[]
      lanes.push({id,lane,road,span,slots})
      road.departures.push(slots)
    }
  }
  lanes.sort((a,b)=>b.road.rank-a.road.rank || b.span-a.span || a.lane-b.lane)
  const grid=new Map<number,Mark[]>()
  // 长通道要连续越过多处街口。先为每股可行车道寻找一个完整时段，再按道路等级补班。
  // 两轮使用同一份车身扫掠区，第二轮还要同时避开第一轮发出的所有车辆。
  if(roads.some(r=>r.street?.continuation))for(const lane of lanes)schedule(lane,grid,true)
  let target=0,actual=0,unused=0
  for(const lane of lanes){
    target+=schedule(lane,grid)
    actual+=lane.slots.length
    if(!lane.slots.length)unused++
  }
  return {lanes:lanes.length,target,actual,unused}
}

const root=process.env.METRO_SCENES_IN??'public/api/scenes'
const revised=process.argv.indexOf('--paving')
const out=revised<0?(process.env.METRO_SCENES_OUT??root):resolve(process.argv[revised+1])
if(revised>=0 && resolve(out)===resolve(root))throw Error('重算时刻表需传入独立铺装目录')
await mkdir(out,{recursive:true})
const ids=process.argv.slice(revised<0?2:revised+2)
const terminalFile=process.env.METRO_TRAM_TERMINALS
const terminalPlans=terminalFile?await Bun.file(terminalFile).json():undefined
// 重排到独立铺装目录时，输入场景既可以是文件也可以是只读地图链接。
// 先核对完整清单，避免漏掉某条线路后继续沿用原图的车流。
const sceneNames=[...new Bun.Glob('*.gz').scanSync({cwd:root,followSymlinks:revised>=0})]
if(!sceneNames.length)throw Error('未找到需要排班的道路场景')
for(const id of ids){
  if(!sceneNames.includes(id+'.gz'))throw Error('找不到排班线路 '+id)
}
for(const name of sceneNames){
  const id=name.slice(0,-3)
  if(ids.length && !ids.includes(id))continue
  const start=performance.now()
  const data=JSON.parse(gunzipSync(await Bun.file(join(root,name)).bytes()).toString())
  const dest=join(out,name)
  let layer:StreetPlan|undefined
  const roads:Road[]=data.roads
  const prior=roads.map(r=>r.departures)
  if(revised>=0){
    layer=JSON.parse(gunzipSync(await Bun.file(dest).bytes()).toString()) as StreetPlan
    delete layer.departures
    applyStreetPlan(roads,data.tiles,layer)
  }
  const report=plan(roads)
  if(layer){
    if(id==='dl201' || id==='dl202'){
      // 只在排班完成后核对。以前没有发车的车道可能因桥下净空恢复而重新出现。
      // 同一车道交给沿线的连续车流承接，避免车辆驶到电车街口才被临时隐藏。
      layer.tramLanes={}
      for(const reverse of [false,true]){
        const trip=fullTrip(id)
        if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
        const track=new Track(new Train('T01',trip))
        layer.tramLanes[streetKey(track)]=streetLanes(track,roads,terminalPlans).conflicts
      }
    }
    // 仅写入确实受调坡、立交分层或车道缩窄影响的时刻，避免重复下发整套车流。
    layer.departures=[]
    for(const [i,r] of roads.entries()){
      if(r.departures && JSON.stringify(r.departures)!==JSON.stringify(prior[i])){
        layer.departures.push([i,r.departures])
      }
    }
  }
  await Bun.write(dest+'.next',gzipSync(JSON.stringify(layer??data),{level:6}))
  await rename(dest+'.next',dest)
  console.log(id,JSON.stringify(report),layer?.departures?.length??0,'条更新',Math.round(performance.now()-start)+'ms')
}
