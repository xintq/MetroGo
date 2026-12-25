#!/usr/bin/env bun
/** 每次沿实际露天轨道前进两米。装卸道路及接地网格后，核对两次时间采样中的车辆实例。 */
import {strict as assert} from 'node:assert'
import {Group,InstancedMesh,MeshBasicMaterial} from 'three'
import {fullTrip,lines} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'
import {Materials,release} from '../src/world/primitives'
import {buildStreets} from '../src/world/roads'
import {Traffic} from '../src/world/traffic'
import {transferredLanes} from '../src/world/tram-routes'
import {cacheStreets,streetScene} from './geo/road_surface/rendered'
import {tileBounds} from './geo/road_surface/browser'
import {type Car,carsInView} from './geo/road_surface/visible-cars'

type Center={x:number;z:number}
interface Frame {center:Center;cars:Car[]}
type Problem={meter:number;time:number;reason:string;car:Car}

function pair(previous:Frame,next:Frame,missing:(reason:string,car:Car)=>void){
  let matched=0,turn=0,jump=0
  for(const [a,b] of [[previous,next],[next,previous]]){
    const used=new Set<Car>()
    for(const car of a.cars){
      if(car.weight<.90 || Math.hypot(car.x-a.center.x,car.z-a.center.z)>115)continue
      let nearest:Car|undefined
      let distance=5
      for(const other of b.cars){
        if(car.family!==other.family || other.weight<.35 || used.has(other))continue
        const gap=Math.hypot(car.x-other.x,car.y-other.y,car.z-other.z)
        if(gap<distance){
          nearest=other
          distance=gap
        }
      }
      if(!nearest){
        missing(a===previous?'消失':'出现',car)
        continue
      }
      matched++
      used.add(nearest)
      const angle=Math.atan2(car.dx*nearest.dz-car.dz*nearest.dx,car.dx*nearest.dx+car.dz*nearest.dz)
      turn=Math.max(turn,Math.abs(angle))
      jump=Math.max(jump,distance)
    }
  }
  return {matched,turn,jump}
}

const options=process.argv.slice(2)
const selected=options.filter(value=>!value.startsWith('--'))
const from=process.env.METRO_SCENES_IN??'public/api/scenes'
const plans=process.env.METRO_PAVING??'public/api/paving'
const checks=[]
let total=0,samples=0,misses=0
for(const line of lines){
  if(selected.length && !selected.includes(line.id))continue
  if(line.stations.every(stop=>stop.type==='tunnel'))continue
  const scene=await streetScene(line.id,from,plans)
  const tiles=Object.entries(scene.tiles).map(([name,tile])=>({name,tile,...tileBounds(tile)}))
  const material=new Materials()
  material.textures.set('underbody',new MeshBasicMaterial())
  cacheStreets(material,scene.roads)
  for(const reverse of [false,true])for(const low of [false,true]){
    const trip=fullTrip(line.id)
    if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
    const track=new Track(new Train('T01',trip))
    const transfers=line.kind==='tram'?transferredLanes(track,scene.tramLanes):undefined
    const traffic=new Traffic(material,false,scene.roads,transfers)
    const active=new Map<string,Group>()
    const maximum:Record<string,number>={}
    const examples:Problem[]=[]
    let updated:Center|undefined
    let previous:Frame|undefined
    let frames=0,matches=0,jump=0,turn=0,missing=0,enabled=0,disabled=0
    for(let d=0;d<=track.length;d+=2){
      if(track.environment(d)==='tunnel'){
        previous=undefined
        continue
      }
      const center=track.frame(d)
      if(!updated || Math.hypot(center.x-updated.x,center.z-updated.z)>64){
        // 测试主动缩短远景保留距离，仍覆盖最大车流半径、地块伸出量和刷新间距。
        for(const box of tiles){
          const gap=Math.hypot(Math.max(0,box.left-center.x,center.x-box.right),
            Math.max(0,box.top-center.z,center.z-box.bottom))
          const group=active.get(box.name)
          if(!group && gap<495){
            const block=new Group()
            buildStreets(block,material,box.tile,scene.roads,low,false,true)
            active.set(box.name,block)
            traffic.enable(box.name,box.tile,block)
            enabled++
          }else if(group && gap>635){
            traffic.disable(box.name)
            release(group)
            active.delete(box.name)
            disabled++
          }
        }
        updated=center
      }
      const time=d*.05+(reverse?.32:0)+(low?.74:0)
      traffic.update(center.x,center.z,low,time)
      frames++
      for(const body of traffic.group.children){
        if(!(body instanceof InstancedMesh) || !body.name.startsWith('交通 · '))continue
        const key=body.name.slice(5)
        maximum[key]=Math.max(maximum[key]??0,body.count)
        assert(body.count<body.instanceMatrix.count,line.id+' 车流达到绘制上限 '+key+' '+d)
      }
      const current={center,cars:carsInView(traffic,center)}
      if(previous){
        const result=pair(previous,current,(reason,car)=>{
          missing++
          if(examples.length<5)examples.push({meter:d,time,reason,car})
        })
        matches+=result.matched
        jump=Math.max(jump,result.jump)
        turn=Math.max(turn,result.turn)
      }
      previous=current
    }
    traffic.dispose()
    for(const group of active.values())release(group)
    total+=frames
    samples+=matches
    misses+=missing
    const info={id:line.id,reverse,low,frames,enabled,disabled,matches,missing,maximum,
      step:+jump.toFixed(5),turn:+turn.toFixed(5),examples}
    checks.push(info)
    console.log(JSON.stringify(info))
  }
  material.dispose()
}
const totals={directions:checks.length,frames:total,matches:samples,missing:misses}
console.log(JSON.stringify(totals))
assert.equal(misses,0,'近处车辆有闪现或消失')
if(options.includes('--report')){
  assert(!selected.length && checks.length>0)
  await Bun.write('docs/road-network/flow.json',JSON.stringify({...totals,checks},null,2)+'\n')
}
