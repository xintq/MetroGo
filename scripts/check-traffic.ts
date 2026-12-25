#!/usr/bin/env bun
/** 用绘制整车的实例矩阵检查相交，覆盖会车、转弯、路口与分块交接。 */
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { Group, InstancedMesh, MeshBasicMaterial } from 'three'
import { lines, fullTrip } from '../src/game/network.ts'
import { Train } from '../src/game/train.ts'
import { Track } from '../src/world/track.ts'
import { Materials } from '../src/world/primitives.ts'
import { Traffic } from '../src/world/traffic.ts'
import { TramTraffic } from '../src/world/tram-way.ts'
import { transferredLanes } from '../src/world/tram-routes.ts'
import {streetLanes} from './geo/tram-space'
import { buildStreets } from '../src/world/roads.ts'
import {cacheStreets,streetScene} from './geo/road_surface/rendered'
import { vehicleMetrics, type VehicleKind } from '../src/world/vehicles.ts'

interface Vehicle {
  x:number; y:number; z:number
  dx:number; dz:number
  width:number; length:number
  type:VehicleKind
}
function intersect(a:Vehicle,b:Vehicle){
  const x=b.x-a.x,z=b.z-a.z
  const aligned=Math.abs(a.dx*b.dx+a.dz*b.dz)
  const across=Math.abs(a.dx*b.dz-a.dz*b.dx)
  return Math.abs(x*a.dx+z*a.dz)<a.length+b.length*aligned+b.width*across &&
    Math.abs(x*a.dz-z*a.dx)<a.width+b.width*aligned+b.length*across &&
    Math.abs(x*b.dx+z*b.dz)<b.length+a.length*aligned+a.width*across &&
    Math.abs(x*b.dz-z*b.dx)<b.width+a.width*aligned+a.length*across
}

const report=[]
const problems:unknown[]=[]
const root=process.env.METRO_SCENES_OUT??'public/api/scenes'
const plans=process.env.METRO_PAVING??resolve(root,'../paving')
const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const quick=process.argv.includes('--quick')
const times=quick?[.2,17.2,42.7]:[.2,1.35,9.78,17.2,25.9,42.7,66.94,82.65,119,132.05,159.99,160.01]
for(const line of lines){
  if(selected.length && !selected.includes(line.id))continue
  if(line.stations.every(s=>s.type==='tunnel'))continue
  const {tiles,roads,tramLanes}=await streetScene(line.id,root,plans)
  for(const road of roads){
    if(road.street?.closedSpur){
      assert(road.bridge && !road.through)
      assert(!road.departures?.some(slots=>slots.length),line.id+' 未接通的桥头不应安排车流')
    }
    if(road.dirt || road.rank===0 || road.points.at(-2)!<4900)continue
    assert.equal(road.departures?.length,road.lanes)
  }
  const m=new Materials()
  cacheStreets(m,roads)
  // 离线环境无需绘制阴影的 Canvas 贴图，实例几何和运动计算仍与游戏相同。
  m.textures.set('underbody',new MeshBasicMaterial())
  let frames=0,vehicles=0,overlaps=0,near=0,nearOverlaps=0
  for(const reverse of quick?[false]:[false,true]){
    const trip=fullTrip(line.id)
    if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
    const track=new Track(new Train('DL1201',trip))
    const street=line.kind==='tram'?new TramTraffic(m,track,false):undefined
    const excluded=street?transferredLanes(track,tramLanes):undefined
    if(street){
      assert(tramLanes,line.id+' 未提供新车流的避让表')
      assert.equal(JSON.stringify(excluded),JSON.stringify(streetLanes(track,roads).conflicts),line.id+' 车道与调度表不符')
    }
    const traffic=new Traffic(m,false,roads,excluded)
    for(const [key,tile] of Object.entries(tiles)){
      const group=new Group()
      buildStreets(group,m,tile,roads,true,false)
      traffic.enable(key,tile,group)
    }
    const layers=traffic.group.children.concat(street?.group.children??[])
    for(let d=0;d<track.length;d+=quick?227:83){
      if(track.environment(d)==='tunnel')continue
      const here=track.frame(d)
      for(const delta of times){
        const all:Vehicle[]=[]
        const time=delta+d*.049
        traffic.update(here.x,here.z,false,time)
        street?.updateCars(d,time)
        for(const mesh of layers){
          if(!(mesh instanceof InstancedMesh) || !mesh.name.includes(' · '))continue
          const type=mesh.name.split(' ').at(-1) as VehicleKind
          const [width,length]=vehicleMetrics[type]
          const mat=mesh.instanceMatrix.array
          for(let index=0;index<mesh.count;index++){
            const i=index*16
            const x=mat[i+12],y=mat[i+13],z=mat[i+14]
            const body={x,y,z,type,dx:mat[i+8],dz:mat[i+10],width:width/2,length:length/2}
            vehicles++
            const close=Math.hypot(x-here.x,z-here.z)<165
            if(close)near++
            for(const other of all){
              if(Math.abs(x-other.x)>12 || Math.abs(z-other.z)>12 || Math.abs(y-other.y)>3.5)continue
              if(intersect(body,other)){
                overlaps++
                if(close)nearOverlaps++
                if(problems.length<6)problems.push({line:line.id,reverse,d,time,body,other})
              }
            }
            all.push(body)
          }
        }
        frames++
      }
    }
    street?.dispose()
    traffic.dispose()
  }
  m.dispose()
  assert(vehicles>frames && near>0)
  const row={line:line.id,frames,vehicles,overlaps,near,nearOverlaps}
  report.push(row)
  console.log(JSON.stringify(row))
}
if(problems.length)console.error(JSON.stringify(problems))
assert.equal(problems.length,0)
if(process.argv.includes('--report'))await Bun.write('docs/traffic-audit.json',JSON.stringify(report,null,2)+'\n')
console.log('车道排程与车辆轮廓检查通过')
