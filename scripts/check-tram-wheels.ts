#!/usr/bin/env bun
/** 从游戏模型中读取每条胎面的两端，与车轮正下方的实际铺装三角形比较。 */
import {strict as assert} from 'node:assert'
import {Euler,Matrix4,Vector3} from 'three'
import {fullTrip} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'
import {TrackClearance} from '../src/world/clearance'
import {Materials} from '../src/world/primitives'
import {MotorLane,streetKey} from '../src/world/tram-street'
import {tramRoadSurface} from '../src/world/tram-way'
import {tramIsland} from '../src/world/tram-island'
import {vehicleMetrics,vehicleShape} from '../src/world/vehicles'
import type {Pavement} from '../src/world/roads'

// 胎面落点以车轮的实际网格为准，独立于摆放车身时采用的轴距。
const materials=new Materials()
const bodies=(['car','suv','van'] as const).map(kind=>{
  const shape=vehicleShape(kind,materials)
  const positions=shape.getAttribute('position')
  const tires=new Map<string,Vector3>()
  for(let i=0;i<positions.count;i++){
    const vertex=new Vector3().fromBufferAttribute(positions,i)
    if(Math.abs(vertex.y)<.00001)tires.set(vertex.x+','+vertex.z,vertex)
  }
  assert.equal(tires.size,8,kind+' 车轮接地点不完整')
  return {length:vehicleMetrics[kind][1],tires:[...tires.values()]}
})
materials.dispose()

/** 车流比车站两端各多画 330 米。用最长厢式车的外廓复核地景的净空遮罩，避免车身被地表或楼墙挡住。 */
function checkCarClearance(track:Track,lanes:MotorLane[]){
  const field=new TrackClearance(track)
  const rotation=new Euler()
  const matrix=new Matrix4()
  const point=new Vector3()
  const length=Math.max(...bodies.map(body=>body.length))
  const end=length*.5+.08
  let samples=0
  try{
    for(let d=-330;d<=track.length+330;d+=.5){
      field.align(Math.max(0,Math.min(track.length,d)))
      for(const lane of lanes){
        const car=lane.pose(lane.atTrack(d).meters,length)
        rotation.set(car.pitch,car.yaw,car.roll,'YXZ')
        matrix.makeRotationFromEuler(rotation).setPosition(car.x,car.y,car.z)
        for(const x of [-1.195,0,1.195])for(const y of [0,2.2])for(const z of [-end,0,end]){
          point.set(x,y,z).applyMatrix4(matrix)
          if(!field.excludes(point.x,point.y,point.z)){
            throw Error(streetKey(track)+' 里程 '+d+' 米，车道方向 '+lane.direction+' 的车身超出地景净空')
          }
          samples++
        }
      }
    }
    return samples
  }finally{field.dispose()}
}

/** 路面每两米一个断面。以落点的水平投影求三角形重心坐标，保留坡道高度。 */
function surfaceHeight(road:Pavement,at:number,point:Vector3){
  const {indices,xyz}=road
  const middle=Math.floor(at/2)*6
  for(let index=middle-24;index<middle+30;index+=3){
    const a=indices[index]*3,b=indices[index+1]*3,c=indices[index+2]*3
    const bx=xyz[b]-xyz[a],bz=xyz[b+2]-xyz[a+2]
    const cx=xyz[c]-xyz[a],cz=xyz[c+2]-xyz[a+2]
    const x=point.x-xyz[a],z=point.z-xyz[a+2]
    const scale=1/(bx*cz-bz*cx)
    const u=(x*cz-z*cx)*scale,v=(z*bx-x*bz)*scale
    if(u>=-1e-6 && v>=-1e-6 && u+v<=1.000001){
      return xyz[a+1]+u*(xyz[b+1]-xyz[a+1])+v*(xyz[c+1]-xyz[a+1])
    }
  }
  throw Error('车轮下方缺少铺装，断面行程 '+at+' 米')
}

function check(track:Track){
  const first=-12
  const road=tramRoadSurface(track,first,Math.ceil(track.length/2)*2+24)
  const island=tramIsland(track.line)
  const rotation=new Euler()
  const matrix=new Matrix4()
  const point=new Vector3()
  let samples=0,minGap=Infinity,maxGap=-Infinity,minPlatformGap=Infinity
  let minSpeed=Infinity,maxTurn=0,slowerAt=0
  const lanes=[new MotorLane(track,-1),new MotorLane(track,1)]
  const clearanceSamples=checkCarClearance(track,lanes)
  for(const lane of lanes){
    const direction=lane.direction
    for(let d=0;d<track.length;d+=.5){
      const {meters,seconds,speed}=lane.atTrack(d)
      const distance=lane.metersAt(seconds)
      if(Math.abs(distance-meters)>1e-6)throw Error('车道时间与里程不一致 '+d)
      if(speed<minSpeed){
        minSpeed=speed
        slowerAt=d
      }
      const stop=track.platform(d,5)
      const frame=stop && track.frame(stop.distance)
      for(const body of bodies){
        const car=lane.pose(distance,body.length)
        const next=lane.pose(lane.metersAt(seconds+direction*.1),body.length)
        const yaw=next.yaw-car.yaw
        maxTurn=Math.max(maxTurn,Math.abs(Math.atan2(Math.sin(yaw),Math.cos(yaw))))
        rotation.set(car.pitch,car.yaw,car.roll,'YXZ')
        matrix.makeRotationFromEuler(rotation).setPosition(car.x,car.y,car.z)
        for(const tire of body.tires){
          point.copy(tire)
          point.y+=tire.x*Math.sign(tire.z)*car.twist
          point.applyMatrix4(matrix)
          const gap=point.y-surfaceHeight(road,d-first,point)
          minGap=Math.min(minGap,gap)
          maxGap=Math.max(maxGap,gap)
          samples++
        }
        if(!frame || !stop)continue
        // 学苑广场两股车流都在同侧。取车辆四角，对两侧安全岛分别核对净空。
        for(const side of [-1,1])for(const end of [-1,1]){
          point.set(side*1.195,0,end*(body.length*.5+.08)).applyMatrix4(matrix)
          const x=point.x-frame.x,z=point.z-frame.z
          const along=x*Math.sin(frame.yaw)+z*Math.cos(frame.yaw)
          if(along< -7 || along>track.trainLength+7)continue
          const middle=track.gap(stop.distance)*.5
          const across=x*Math.cos(frame.yaw)-z*Math.sin(frame.yaw)+middle
          minPlatformGap=Math.min(minPlatformGap,Math.abs(across)-middle-island.edge-4.505)
        }
      }
    }
  }
  const result={key:streetKey(track),samples,clearanceSamples,minGap,maxGap,minPlatformGap,minSpeed,slowerAt,maxTurn}
  console.log(JSON.stringify(result))
  assert(minGap>-.003 && maxGap<.005)
  assert(minPlatformGap>.6 && Number.isFinite(minPlatformGap))
  assert(maxTurn<.06 && minSpeed>2.8 && minSpeed<8)
  return result
}

const report=[]
for(const id of ['dl201','dl202'])for(const reverse of [false,true]){
  const route=fullTrip(id)
  if(reverse)[route.from,route.to]=[route.to,route.from]
  report.push(check(new Track(new Train('T01',route))))
}
if(process.argv.includes('--report'))await Bun.write('docs/tram-wheels.json',JSON.stringify(report,null,2)+'\n')
