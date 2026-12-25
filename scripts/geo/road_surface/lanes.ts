#!/usr/bin/env bun
/** 用调度表内实际出现的车型，沿轨旁每条活跃机动车道导出车身断面。 */
import {join,resolve} from 'node:path'
import {meshWriter} from './mesh-writer'
import {fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {Materials} from '../../../src/world/primitives'
import {laneSettings,vehiclePose,roadVehicles,throughLanes} from '../../../src/world/road-flow'
import {vehicleMetrics,vehicleShape} from '../../../src/world/vehicles'
import {transferredLanes} from '../../../src/world/tram-routes'
import {streetScene} from './rendered'

export async function vehicleLanes(id:string,source:string,plans:string,dir:string){
  const {roads,tramLanes}=await streetScene(id,source,plans)
  const trip=fullTrip(id)
  const track=new Track(new Train('T01',trip))
  const skipped:Record<number,number[]>[]=[]
  if(track.line.kind==='tram'){
    const reverse=new Track(new Train('T02',{...trip,from:trip.to,to:trip.from}))
    for(const direction of [track,reverse])skipped.push(transferredLanes(direction,tramLanes))
  }
  const through=throughLanes(roads)
  const materials=new Materials()
  const shapes=roadVehicles.map(kind=>{
    const mesh=vehicleShape(kind,materials)
    mesh.computeBoundingBox()
    const {min,max}=mesh.boundingBox!
    // 车宽使用排程所用的实体车身尺寸，车高包括车顶设备、悬挂和轮胎离地量。
    return {half:vehicleMetrics[kind][0]*.5,height:max.y-min.y+.099}
  })
  const writer=await meshWriter(join(dir,id+'.lanes'))
  const buffer=new Float64Array(9*8192)
  let index=0,lanes=0,count=0
  for(const [key,piece] of roads.entries()){
    const section=through.get(key)
    if(section && section.id!==key)continue
    const road=section?.road??piece
    if(road.retired || !road.departures?.length)continue
    const span=road.points.at(-2)!*.01
    for(const [lane,entries] of road.departures.entries()){
      if(!entries.length || (skipped.length && skipped.every(table=>table[key]?.includes(lane))))continue
      const {offset,reach}=laneSettings(key,road,lane)
      let half=0,height=0
      for(const entry of entries){
        const body=shapes[entry&7]
        half=Math.max(half,body.half)
        height=Math.max(height,body.height)
      }
      const samples=Math.max(1,Math.ceil((span-.98)/(reach?.8:2.4)))
      for(let j=0;j<=samples;j++){
        const at=.49+(span-.98)*j/samples
        const point=vehiclePose(road,at,offset,reach)
        buffer[index++]=key
        buffer[index++]=lane
        buffer[index++]=at
        buffer[index++]=point.x
        buffer[index++]=point.y
        buffer[index++]=point.z
        buffer[index++]=-point.dz*half
        buffer[index++]=point.dx*half
        buffer[index++]=height
        if(index===buffer.length){
          writer.write(buffer.slice())
          index=0
        }
        count++
      }
      lanes++
    }
  }
  if(index)writer.write(buffer.slice(0,index))
  await writer.end()
  materials.dispose()
  console.log(id,lanes,'条活跃车道',count,'个车身断面')
}

if(import.meta.main){
  const source=resolve(process.env.METRO_DIR??'public/api','scenes')
  const plans=resolve(process.argv[2])
  const dir=resolve(process.argv[3])
  const selected=process.argv.slice(4)
  const routes=selected.length?selected:[...new Bun.Glob('*.gz').scanSync(source)].map(s=>s.slice(0,-3)).sort()
  for(const id of routes)await vehicleLanes(id,source,plans,dir)
}
