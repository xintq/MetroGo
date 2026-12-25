#!/usr/bin/env bun
/** 滨江路双孔下穿。检查原双向车道、洞口接头、侧墙、上层桥梁，以及实际提交的车辆实例。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {Group,InstancedMesh,MeshBasicMaterial} from 'three'
import {Materials,release} from '../src/world/primitives'
import {buildStreets,edgeAt,type Road} from '../src/world/roads'
import {roadDecks} from '../src/world/road-overpasses'
import {FLOW_TICKS,laneSettings,roadPose,roadVehicles,throughLanes,vehiclePose} from '../src/world/road-flow'
import {WheelContact} from '../src/world/road-contact'
import {vehicleMetrics} from '../src/world/vehicles'
import {applyStreetPlan} from '../src/world/road-plan'
import {cacheStreets} from './geo/road_surface/rendered'
import {Traffic} from '../src/world/traffic'
import {NO_OVERHEAD,NO_ROAD_PIER} from '../src/world/viaduct'
import {crossingScene,CrossingSpace,type CrossingScene} from './geo/crossing-space'
import {riverside} from './geo/chongqing/niujiaotuo'
import {withinOutline} from './geo/chongqing/clearance'
import {Way} from './geo/rail-sites'

/** 对每个排班跟随同一辆车，进洞前至出洞后各多查 20 米。路线一般长于一个排程周期。 */
function vehicles(scene:CrossingScene,route:Road,id:number,index:number,shift:number){
  const materials=new Materials()
  materials.textures.set('underbody',new MeshBasicMaterial())
  cacheStreets(materials,scene.roads)
  const traffic=new Traffic(materials,false,scene.roads)
  const active=new Set([id,...scene.roads[id].through!])
  const ground=new WheelContact()
  for(const [key,tile] of Object.entries(scene.tiles)){
    const ways=tile.ways?.filter(([i])=>active.has(i))
    if(!ways?.length)continue
    const block=new Group()
    buildStreets(block,materials,tile,scene.roads,false,false,true)
    traffic.enable(key,{...tile,ways},block)
    ground.add(key,block)
    release(block)
  }
  const first=route.points[5*shift+3]/100
  const last=first+scene.roads[index].points.at(-2)!/100
  let samples=0,passed=0,maxDeviation=0
  for(const [lane,entries] of route.departures!.entries()){
    const {speed,offset,forward,clock,reach}=laneSettings(id,route,lane)
    assert(forward && entries.length>0)
    for(const entry of entries){
      const kind=roadVehicles[entry&7]
      const mesh=traffic.group.children.find(item=>item.name==='交通 · '+kind) as InstancedMesh
      const departure=clock?.at(first-20).seconds??(first-20)/speed
      const arrival=clock?.at(last+20).seconds??(last+20)/speed
      const steps=Math.ceil((arrival-departure)*10)
      const begin=(entry>>3)*.1+departure
      const start=begin%(FLOW_TICKS/10)
      for(let j=0;j<=steps;j++){
        const dt=(arrival-departure)*j/steps
        const meters=clock?.motion(departure+dt).meters??first-20+dt*speed
        const p=vehiclePose(route,meters,offset,reach)
        const [width,length]=vehicleMetrics[kind]
        assert(ground.height(p.x,p.z,p.y)!==undefined,'车辆沿线缺少沥青面')
        const contact=ground.support(p,1,kind,width,length)
        const elapsed=start+dt
        traffic.update(p.x,p.z,false,elapsed)
        const data=mesh.instanceMatrix.array
        let error=Infinity
        for(let k=12;k<mesh.count*16;k+=16){
          const gap=Math.hypot(data[k]-p.x,data[k+1]-contact.height-.003,data[k+2]-p.z)
          error=Math.min(error,gap)
        }
        assert(error<.004,'车辆在接缝消失或错位 '+[index,lane,entry,meters,error])
        maxDeviation=Math.max(error,maxDeviation)
        samples++
      }
      passed++
    }
  }
  traffic.dispose()
  materials.dispose()
  return {passed,samples,maxDeviation:+maxDeviation.toFixed(5)}
}

const report=[]
for(const [id,plan] of Object.entries(riverside)){
  const scene=crossingScene(id)
  const {roads,tiles}=scene
  const directory=process.env.METRO_PAVING??join(process.env.METRO_DIR??'public/api','paving')
  const file=await Bun.file(join(directory,id+'.gz')).bytes()
  applyStreetPlan(roads,tiles,JSON.parse(gunzipSync(file).toString()))
  for(const [key,bridge] of Object.entries(roadDecks[id]??{}))roads[Number(key)].overpass=bridge
  const bore=roads.flatMap((r,i)=>r.underpass?[i]:[])
  assert.deepEqual(bore.map(i=>roads[i].underpass),[176512371,176512373])
  const connections=throughLanes(roads)
  // 独立检查滨江路的专用接线，其他普通桥头的连续车流也在同一张表内。
  const riversideSections=roads.flatMap((road,i)=>road.through?[i,...road.through]:[])
  assert.equal(riversideSections.length,11)
  for(const key of riversideSections)assert.equal(connections.get(key)?.road.name,'嘉陵江滨江路')
  assert.equal(connections.size,11+roads.reduce((sum,r)=>sum+(r.street?.continuation?1+r.street.continuation.length:0),0))
  const space=new CrossingSpace(id,scene,[id==='cq2'?4218:id==='cq3'?26201:8600],2400)
  for(const [direction,index] of bore.entries()){
    const tunnel=roads[index]
    const route=connections.get(index)!
    const pieces=direction?plan.west:plan.east
    const prev=roads[pieces[1]],next=roads[pieces[2]]
    const entry=edgeAt(tunnel,0),exit=edgeAt(tunnel,tunnel.points.length/5-1)
    assert.deepEqual(entry, {...edgeAt(prev,prev.points.length/5-1),distance:0})
    assert.deepEqual({...exit,distance:0},edgeAt(next,0))
    assert.equal(exit.distance,direction?49.24:51.02)
    assert(tiles['26081-13564'].ways?.some(([n,from,to])=>n===index && from===0 && to===tunnel.points.length/5-1))
    let grade=0,overhead=Infinity,checks=0
    for(const r of [prev,tunnel,next]){
      for(let i=5;i<r.points.length;i+=5){
        const slope=Math.abs((r.points[i+1]-r.points[i-4])/(r.points[i+3]-r.points[i-2]))
        if(r===tunnel)assert((r.points[i+4]&NO_OVERHEAD) && (r.points[i+4]&NO_ROAD_PIER))
        grade=Math.max(slope,grade)
      }
    }
    assert(grade<.07,id+' 进出洞纵坡不连续 '+grade)
    const upper=new Set<number>()
    for(let i=0;i<=256;i++){
      for(const side of [-4.33,-3.6,-1.8,0,1.8,3.6,4.33]){
        const p=roadPose(tunnel,exit.distance*i/256,side)
        for(const v of space.blocks.at(p.x,p.z)??[]){
          if(!['公路','公路柱','轨道','建筑'].includes(v.kind))continue
          if(v.road===index || v.road===pieces[1] || v.road===pieces[2])continue
          if(!withinOutline(p.x,p.z,v.outline,v.radius+.05))continue
          assert.equal(v.kind,'公路',id+' 隧道被占用 '+[v.kind,v.road])
          const deck=roadDecks[id]?.[v.road!]
          const girder=deck?Math.max(0,deck.depth+.15-1.06):0
          overhead=Math.min(overhead,v.bottom-p.y-girder)
          upper.add(v.road!)
        }
        checks++
      }
    }
    assert(upper.has(plan.bridge) && overhead>5.7,id+' 隧道顶板与上层桥梁冲突 '+overhead)
    const observed=vehicles(scene,route.road,route.id,index,route.shift)
    const row={id,way:tunnel.underpass,length:exit.distance,grade:+grade.toFixed(4),
      overhead:+overhead.toFixed(3),checks,...observed}
    console.log(JSON.stringify(row))
    report.push(row)
  }
  if(id==='cq3'){
    const lower=Object.values(tiles).flatMap(t=>t.railBridges??[]).find(b=>b.ways.includes(825814199))!
    const rail=new Way(lower.points.map(([x,,z])=>[x*.01,z*.01]))
    for(const road of [roads[plan.east[0]],roads[plan.west[3]]]){
      let minimum=Infinity
      for(let i=0;i<road.points.at(-2)!/100;i+=.5){
        const p=roadPose(road,i,0)
        const cross=rail.nearest(p)
        if(cross.distance>road.width*.5+lower.gap*.5+1.1)continue
        const n=rail.meters.findIndex(m=>m>=cross.meter)
        minimum=Math.min(minimum,lower.points[n][1]*.01-p.y)
      }
      assert(Number.isFinite(minimum) && minimum>6.85,'滨江路应在两条单轨下方 '+minimum)
      console.log('经渝澳大桥方向，滨江路至 2 号线轨面最小高差',minimum.toFixed(2))
    }
  }
}
if(process.argv.includes('--report'))await Bun.write('docs/map-update/riverside.json',JSON.stringify(report,null,2)+'\n')
console.log('三处场景双幅隧道与车流连续性检查通过')
