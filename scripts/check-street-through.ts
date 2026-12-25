#!/usr/bin/env bun
/** 直接读取车辆实例。每个连续接头两侧各核对两次，包含反向行驶、跨地块和转弯减速。 */
import {strict as assert} from 'node:assert'
import {Group,InstancedMesh,MeshBasicMaterial} from 'three'
import {lines} from '../src/game/network'
import {Materials,release,smooth} from '../src/world/primitives'
import {buildStreets} from '../src/world/roads'
import {laneSettings,roadVehicles,throughLanes,vehiclePose} from '../src/world/road-flow'
import {Traffic} from '../src/world/traffic'
import {WheelContact} from '../src/world/road-contact'
import {vehicleMetrics} from '../src/world/vehicles'
import {cacheStreets,streetScene} from './geo/road_surface/rendered'

const options=process.argv.slice(2)
const selected=options.filter(s=>!s.startsWith('--'))
const input=process.env.METRO_SCENES_IN??'public/api/scenes'
const plans=process.env.METRO_PAVING??'public/api/paving'
const checks=[]
for(const line of lines){
  if(selected.length && !selected.includes(line.id))continue
  if(line.stations.every(s=>s.type==='tunnel'))continue
  const scene=await streetScene(line.id,input,plans)
  const {roads,tiles}=scene
  const route=throughLanes(roads)
  const materials=new Materials()
  materials.textures.set('underbody',new MeshBasicMaterial())
  cacheStreets(materials,roads)
  const traffic=new Traffic(materials,false,roads)
  const ground=new WheelContact()
  let routes=0,joins=0,active=0,sampled=0,crossings=0,reverse=0,poses=0,overhangs=0
  let maxDeviation=0,opacityError=0
  const problems:unknown[]=[]
  for(const [name,tile] of Object.entries(tiles)){
    const group=new Group()
    buildStreets(group,materials,tile,roads,true,false,true)
    // 只启用有自动接线的路线，轮胎接地仍使用整幅路面，包括路口和邻近支路。
    const ways=tile.ways?.filter(([key])=>route.get(key)?.road.street?.continuation)
    traffic.enable(name,{...tile,ways},group)
    ground.add(name,group)
    release(group)
  }
  for(const [id,piece] of roads.entries()){
    if(!piece.street?.continuation)continue
    routes++
    const road=route.get(id)!.road
    const span=road.points.at(-2)!*.01
    for(const next of piece.street.continuation){
      joins++
      const section=route.get(next)!
      assert.equal(section.id,id)
      assert(!roads[next].departures?.some(row=>row.length>0),line.id+' 后续路段重复发车')
      if(!road.departures?.some(row=>row.length))continue
      active++
      const at=road.points[section.shift*5+3]*.01
      let touched=false
      for(const [lane,entries] of road.departures.entries()){
        if(!entries.length)continue
        const {speed,offset,reach,clock,forward,from,to}=laneSettings(id,road,lane)
        const direction=forward?1:-1
        const margin=Math.min(at-from,span-to-at)
        const entry=entries.find(value=>vehicleMetrics[roadVehicles[value&7]][1]*.5+.57<margin)??entries[0]
        const kind=roadVehicles[entry&7]
        const [width,length]=vehicleMetrics[kind]
        // 两端不足半个车长的短引道，接缝经过的是车头或车尾。按实际车身长度移动中心，
        // 让同一个车端在四个位置跨缝，仍要求车辆在场，且不更换颜色或突然改变透明度。
        let center=at
        if(margin<length*.5+.57){
          center+=at-from<span-to-at?length*.5:-length*.5
          overhangs++
        }
        assert(Math.min(center-from,span-to-center)>length*.5+.54,line.id+' 接缝不足以容纳完整车辆')
        touched=true
        crossings++
        if(!forward)reverse++
        const model=traffic.group.children.find(item=>item.name==='交通 · '+kind) as InstancedMesh
        let paint:string|undefined
        for(const step of [-.3,-.001,.001,.3]){
          const meters=center+direction*step
          const seconds=clock?.at(meters).seconds??meters/speed
          const elapsed=(entry>>3)*.1+(forward?seconds:(clock?.duration??span/speed)-seconds)
          const point=vehiclePose(road,meters,offset,reach)
          const contact=ground.support(point,direction,kind,width,length)
          traffic.update(point.x,point.z,false,elapsed)
          let index=-1,error=Infinity
          const transforms=model.instanceMatrix.array
          for(let k=0;k<model.count;k++){
            const start=16*k+12
            const gap=Math.hypot(transforms[start]-point.x,transforms[start+1]-contact.height-.003,transforms[start+2]-point.z)
            if(gap<error){
              index=k
              error=gap
            }
          }
          poses++
          const color=index<0?'':model.instanceColor!.array.slice(index*3,index*3+3).join('/')
          const expected=smooth((Math.min(meters-from,span-to-meters)-length*.5-.24)/13)
          const alpha=index<0?0:model.geometry.getAttribute('visibility').getX(index)
          if(error>.004 || Math.abs(alpha-expected)>.0001 || (paint!==undefined && paint!==color)){
            if(problems.length<12)problems.push({id,next,lane,entry,meters,error,expected,alpha,paint,color})
          }
          maxDeviation=Math.max(maxDeviation,error)
          opacityError=Math.max(opacityError,Math.abs(alpha-expected))
          paint=color
        }
      }
      if(touched)sampled++
    }
  }
  traffic.dispose()
  materials.dispose()
  assert.equal(sampled,active,line.id+' 未完整复查有车辆通过的接缝')
  const record={id:line.id,routes,joins,active,sampled,crossings,reverse,poses,overhangs,
    maxDeviation:+maxDeviation.toFixed(6),opacityError:+opacityError.toFixed(7),problems}
  checks.push(record)
  console.log(JSON.stringify(record))
}
const totals={routes:0,joins:0,active:0,sampled:0,crossings:0,reverse:0,poses:0,overhangs:0}
for(const row of checks)for(const key of Object.keys(totals) as (keyof typeof totals)[])totals[key]+=row[key]
console.log(JSON.stringify(totals))
assert(checks.every(row=>!row.problems.length),'车辆在分段接头消失、错位或变色')
if(options.includes('--report')){
  assert(!selected.length && totals.sampled>0)
  await Bun.write('docs/road-network/through.json',JSON.stringify({...totals,checks},null,2)+'\n')
}
