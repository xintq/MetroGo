#!/usr/bin/env bun
/** 从游戏模型中取出电车终点外的接线路面和真实轮胎落点，供独立几何验收。 */
import {strict as assert} from 'node:assert'
import {join,resolve} from 'node:path'
import {gzipSync} from 'node:zlib'
import {Euler,Matrix4,Vector3} from 'three'
import {fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {Materials} from '../../../src/world/primitives'
import type {Pavement} from '../../../src/world/roads'
import {tramEnds,streetKey,type TerminalModel,type TramEnd} from '../../../src/world/tram-terminals'
import {terminalSurface} from '../../../src/world/tram-terminal-model'
import {tramRoadSurface} from '../../../src/world/tram-way'
import {MotorLane} from '../../../src/world/tram-street'
import {vehicleShape,vehicleMetrics} from '../../../src/world/vehicles'
import {streetLanes} from '../tram-space'
import {streetFootprints} from './footprints'
import {streetScene} from './rendered'

const plans=resolve(process.argv[2])
const drawn=resolve(process.argv[3])
const profiles:Record<string,TerminalModel>=await Bun.file(process.argv[4]).json()
const materials=new Materials()
const vehicles=(['car','suv','van'] as const).map(kind=>{
  const positions=vehicleShape(kind,materials).getAttribute('position')
  const contacts=new Map<string,Vector3>()
  for(let i=0;i<positions.count;i++){
    const vertex=new Vector3().fromBufferAttribute(positions,i)
    if(Math.abs(vertex.y)<.00001)contacts.set(vertex.x+','+vertex.z,vertex)
  }
  assert.equal(contacts.size,8)
  return {length:vehicleMetrics[kind][1],tires:[...contacts.values()]}
})
materials.dispose()

function roadMesh(road:Pavement){
  return {
    xyz:road.xyz.map(Math.fround),faces:road.indices,
    sides:road.kerb.map(Math.fround),walls:road.walls,
  }
}

function surveyLane(lane:MotorLane,end:TramEnd,trackLength:number){
  const section:number[]=[]
  const contacts:number[]=[]
  const rotation=new Euler()
  const transform=new Matrix4()
  const point=new Vector3()
  let speed=Infinity,turn=0,grade=0,roll=0,spacing=Infinity
  // 站内最后六米、两段接缝以及站外整段可见车道。前后额外留足一辆车的轴距。
  const limit=end.outward<0?336+end.distance:trackLength+336-end.distance
  for(let offset=-6;offset<=limit;offset+=.25){
    const distance=end.distance+offset*end.outward
    const sample=lane.atTrack(distance)
    assert(Math.abs(sample.meters-lane.metersAt(sample.seconds))<.000001)
    speed=Math.min(speed,sample.speed)
    if(offset<258){
      const neighbor=lane.metersAt(sample.seconds+end.outward*(lane.interval-lane.stagger))
      spacing=Math.min(spacing,Math.abs(sample.meters-neighbor))
    }
    for(const {length,tires} of vehicles){
      const car=lane.pose(sample.meters,length)
      const next=lane.pose(lane.metersAt(sample.seconds+lane.direction*.1),length)
      turn=Math.max(turn,Math.abs(Math.atan2(Math.sin(next.yaw-car.yaw),Math.cos(next.yaw-car.yaw))))
      grade=Math.max(grade,Math.abs(Math.tan(car.pitch)))
      roll=Math.max(roll,Math.abs(Math.tan(car.roll)))
      rotation.set(car.pitch,car.yaw,car.roll,'YXZ')
      transform.makeRotationFromEuler(rotation).setPosition(car.x,car.y,car.z)
      // 车辆以单精度实例矩阵提交给 WebGL。
      for(let i=0;i<16;i++)transform.elements[i]=Math.fround(transform.elements[i])
      for(const tire of tires){
        point.copy(tire)
        point.y+=tire.x*Math.sign(tire.z)*Math.fround(car.twist)
        point.applyMatrix4(transform)
        contacts.push(point.x,point.y,point.z)
      }
    }
    const longest=lane.pose(sample.meters,vehicles.at(-1)!.length)
    section.push(longest.x,longest.y,longest.z,Math.cos(longest.yaw),-Math.sin(longest.yaw),longest.roll)
  }
  assert(speed>2.8 && turn<.04 && spacing>8,'站外弯道车速、方向或跟车间距异常')
  assert(grade<.2 && roll<.09,'站外车道坡度异常')
  return {section,contacts,stats:{speed,turn,grade,roll,spacing}}
}

for(const id of process.argv.slice(5)){
  const {roads,tiles,tramLanes}=await streetScene(id,resolve(process.env.METRO_DIR??'public/api','scenes'),plans)
  const footprints=streetFootprints(tiles)
  await Bun.write(join(drawn,id+'.sites.gz'),gzipSync(JSON.stringify(footprints)))
  for(const reverse of [false,true]){
    const trip=fullTrip(id)
    if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
    const track=new Track(new Train('T01',trip))
    const key=streetKey(track)
    assert.equal(JSON.stringify(streetLanes(track,roads,profiles).conflicts),JSON.stringify(tramLanes?.[key]),
      key+' 普通车道与接线车流重复或缺失')
    const lanes=([-1,1] as const).map(dir=>new MotorLane(track,dir,profiles))
    for(const end of Object.values(tramEnds(track,profiles))){
      const terminal=key+(track.chainage(end.distance)<0?'0':'1')
      const start=end.cut-(end.outward>0?16:0)
      const street=roadMesh(tramRoadSurface(track,start,16))
      const ramp=roadMesh(terminalSurface(track,end))
      const stats=[]
      for(const lane of lanes){
        const {contacts,section,stats:motion}=surveyLane(lane,end,track.length)
        const base=join(drawn,terminal+'.'+lane.direction)
        await Bun.write(base+'.tires',new Float64Array(contacts))
        await Bun.write(base+'.axis',new Float64Array(section))
        stats.push(motion)
      }
      await Bun.write(join(drawn,terminal+'.link'),JSON.stringify({street,ramp,stats}))
      console.log(terminal,ramp.faces.length/3,'个接坡面，已导出两股车道')
    }
  }
}
