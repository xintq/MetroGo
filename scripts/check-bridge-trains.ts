#!/usr/bin/env bun
/** 线路里程只用于确定车头位置。对照真实渲染所用的首尾车厢、各车门和站台局部坐标。 */
import {strict as assert} from 'node:assert'
import {fullTrip,lines} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'
import {doorCenters} from '../src/world/vehicle-layout'

const report=[]
const precision=(value:number)=>+value.toFixed(5)
let connections=0,stops=0,doors=0,bridgeMeters=0,seams=0
for(const line of lines){
  if(line.stations.every(station=>station.type==='tunnel'))continue
  for(const back of [false,true]){
    const trip=fullTrip(line.id)
    if(back)[trip.from,trip.to]=[trip.to,trip.from]
    const track=new Track(new Train('T01',trip))
    let maximum=0,at=0,meters=0,joints=0,along=0,across=0,vertical=0,doorCount=0,jump=0
    for(const stop of track.stops){
      const platform=track.platformFrame(stop)
      const sin=Math.sin(platform.yaw),cos=Math.cos(platform.yaw)
      for(let index=0;index<line.cars;index++){
        const car=track.frame(track.carCenter(stop.distance,index))
        for(const z of doorCenters(line,index)){
          const mark=platform.local(0,0,(index+.5)*track.carLength+z)
          const actual=car.local(0,0,z)
          const dx=actual.x-mark.x,dz=actual.z-mark.z
          along=Math.max(along,Math.abs(dx*sin+dz*cos))
          across=Math.max(across,Math.abs(dx*cos-dz*sin))
          vertical=Math.max(vertical,Math.abs(actual.y-mark.y))
          doorCount++
        }
      }
    }
    const label=line.id+(back?' 返程':' 正向')
    assert(along<.01 && across<.03 && vertical<.03,label+' 车门未对准站台 '+[along,across,vertical])
    stops+=track.stops.length
    doors+=doorCount

    // 把两端各多算半列车，覆盖始发和终到站的高架站台。弯道上车心直线距离略短于弧长。
    for(let d=-Math.ceil(track.trainLength*.5);d<=track.length+Math.ceil(track.trainLength*.5);d++){
      if(track.environment(d)!=='elevated')continue
      meters++
      let last=track.frame(track.carCenter(d,0))
      for(let index=1;index<line.cars;index++){
        const next=track.frame(track.carCenter(d,index))
        const length=Math.hypot(next.x-last.x,next.y-last.y,next.z-last.z)
        const error=Math.abs(length-track.carLength)
        if(error>maximum){
          at=track.chainage(d)
          maximum=error
        }
        assert(Number.isFinite(error),label+' 车厢间距无效 '+d)
        last=next
        joints++
      }
      // 共用整米采样点的两块必须连续。用前后两毫米之内的车尾位移检查换块。
      if(d%64)continue
      const rear=line.cars-1
      const before=track.frame(track.carCenter(d-.001,rear))
      const after=track.frame(track.carCenter(d+.001,rear))
      jump=Math.max(jump,Math.hypot(after.x-before.x,after.y-before.y,after.z-before.z))
      seams++
    }
    assert(maximum<(line.kind==='monorail'?.09:.03),label+' 车身沿高架伸缩 '+at+' '+maximum)
    assert(jump<.005,label+' 车尾在弧长缓存交界处跳动 '+jump)
    connections+=joints
    bridgeMeters+=meters
    report.push({id:line.id,back,meters,joints,maximum:precision(maximum),at:precision(at),
      jump:precision(jump),stops:track.stops.length,doorCount,along:precision(along),
      across:precision(across),vertical:precision(vertical)})
    console.log(label,'相邻车心距离最大偏差',precision(maximum),'米，车门纵向、横向和竖向偏差',
      precision(along),precision(across),precision(vertical))
  }
}

assert.equal(report.length,52)
assert.equal(stops,1018)
const total={directions:report.length,stops,doors,bridgeMeters,connections,seams}
if(process.argv.includes('--report')){
  await Bun.write('docs/map-update/bridge-trains.json',JSON.stringify({total,report},null,2)+'\n')
}
console.log(JSON.stringify(total))
