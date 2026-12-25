#!/usr/bin/env bun
/** 刘家坪从正线、支线两个场景分别量取站内四线、门位及桥下实际车道。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {applyStreetPlan} from '../src/world/road-plan'
import {Box3,Group,InstancedMesh,Matrix4,Vector3} from 'three'
import {Batch,Materials,release} from '../src/world/primitives'
import {PLATFORM_EDGE} from '../src/world/track'
import {doorCenters} from '../src/world/vehicle-layout'
import {liujiaInnerGap,liujiaOuterGap,liujiaMainAt,liujiaBetween} from '../src/world/paired-track'
import {accessLandings,connectWalkway,liujiaHall} from '../src/world/liujiaping'
import {crossingFrames} from '../src/world/railway-bridges'
import {roadPose} from '../src/world/road-flow'
import {edgeAt,guardSections} from '../src/world/roads'
import {pierSites,pierPhase,regularPier,RoadSpace} from '../src/world/viaduct'
import {crossingScene,CrossingSpace} from './geo/crossing-space'

const report=[]
for(const id of ['cq6','cq6b'] as const){
  const scene=crossingScene(id)
  const {roads,tiles}=scene
  const plans=process.env.METRO_PAVING??join(process.env.METRO_DIR??'public/api','paving')
  const file=await Bun.file(join(plans,id+'.gz')).bytes()
  applyStreetPlan(roads,tiles,JSON.parse(gunzipSync(file).toString()))
  const main=id==='cq6'
  const at=main?liujiaMainAt:0
  const {primary,reverse}=new CrossingSpace(id,scene,[at],600)
  const terrain=new RoadSpace(roads,tiles)
  const d=primary.distanceAt(at)
  const face=primary.frame(d)
  const sign=main?-1:1
  const center=face.local(-primary.gap(d)*.5,0)
  const local=(p:{x:number;y:number;z:number})=>{
    const dx=p.x-center.x,dz=p.z-center.z
    return new Vector3(sign*(dx*Math.cos(face.yaw)-dz*Math.sin(face.yaw)),p.y-center.y,
      sign*(dx*Math.sin(face.yaw)+dz*Math.cos(face.yaw)))
  }
  const crossTracks=Object.values(tiles).flatMap(t=>t.railBridges??[]).filter(r=>r.platform)
  const surveyed:number[]=[]
  let samples=0,axisError=0,doorError=0,doors=0,piers=0
  const axis=(p:Vector3,expected:number)=>{
    axisError=Math.max(axisError,Math.abs(p.x-expected),Math.abs(p.y))
    samples++
  }
  for(const item of crossTracks){
    const frames=crossingFrames(item)
    const [from,to]=item.platform!
    for(const offset of item.gap?[-item.gap*.5,item.gap*.5]:[0]){
      const start=local(frames[from].local(offset,0))
      const expected=Math.sign(start.x)*(main?liujiaOuterGap:liujiaInnerGap)*.5
      surveyed.push(expected)
      assert(start.z>70 && local(frames[to]).z< -70)
      for(let i=from;i<=to;i++)axis(local(frames[i].local(offset,0)),expected)
    }
    for(const [i,...columns] of item.piers){
      for(let j=0;j<columns.length;j+=2){
        const p=local(frames[i].local(columns[j]*.01,0))
        if(Math.abs(p.z)>74)continue
        assert(Math.abs(p.x)<1.1 || Math.abs(p.x)>17.81,'外线桥柱侵入站厅或北侧楼梯')
        assert(Math.abs(p.x)<1.1 || Math.abs(p.z-2.7)>3.5,'外线桥柱侵入南侧通道')
        piers++
      }
    }
  }
  for(const track of [primary,reverse]){
    const stop=track.stops.find(s=>s.name==='刘家坪')!
    const expected=Math.sign(local(track.frame(stop.distance)).x)*(main?liujiaInnerGap:liujiaOuterGap)*.5
    surveyed.push(expected)
    assert.equal(stop.right,main)
    const origin=track.platformFrame(stop)
    for(let i=0;i<track.line.cars;i++){
      const car=track.frame(track.carCenter(stop.distance,i))
      axis(local(car),expected)
      for(const z of doorCenters(track.line,i)){
        const screen=origin.local(0,0,(i+.5)*track.carLength+z)
        const door=car.local(0,0,z)
        doorError=Math.max(doorError,door.distanceTo(screen))
        const platform=local(car.local((stop.right?1:-1)*liujiaBetween*.5,0,z))
        assert(Math.abs(Math.abs(platform.x)-(liujiaInnerGap+liujiaOuterGap)*.25)<.01)
        doors++
      }
    }
    for(let i=-68;i<=68;i+=.25)axis(local(track.frame(track.distanceAt(at+i))),expected)
    for(let u=pierPhase(track,28)-168;u<track.length+165;u+=28){
      if(Math.abs(track.chainage(u)-at)>74 || !regularPier(track,u))continue
      for(const site of pierSites(track,u,terrain,false))for(const x of site.columns){
        const p=site.frame.local(site.center+x,0)
        assert(!terrain.occupied(p.x,p.z,p.y,1.32),'站台支柱落在路面')
        piers++
      }
    }
  }
  assert.deepEqual(surveyed.sort((a,b)=>a-b),[-19.56,-2.51,2.51,19.56])
  assert(doors===48 && doorError<.01 && axisError<.01 && piers>10)
  connectWalkway(roads,id)
  const north=roads[main?2870:466]
  assert(north.bridge && north.rank===0 && north.gates?.length===2)
  for(const [i,landing] of accessLandings[id].entries()){
    const gate=north.gates[i]
    const point=local(roadPose(north,gate.meter,gate.side*(north.width*.5+.14)))
    assert(Math.abs(point.x-landing.edge)<.08 && Math.abs(point.y-landing.y)<.015 && Math.abs(point.z+landing.s)<.015)
    let open=0
    for(let j=1;j<north.points.length/5;j++){
      const a=edgeAt(north,j-1),b=edgeAt(north,j)
      if(a.distance>=gate.meter+gate.half || b.distance<=gate.meter-gate.half)continue
      const remaining=guardSections(a,b,gate.meter,gate.half)
      open+=b.distance-a.distance-remaining.reduce((n,[p,q])=>n+q.distance-p.distance,0)
    }
    assert(Math.abs(open-2.3)<1e-6,'北侧人行桥入口被阻挡')
  }

  // 在站厅局部坐标中使用每个实际构件的包围盒，检查车行道和消防通道的完整横断面。
  const materials=new Materials(),batch=new Batch(materials),group=new Group()
  liujiaHall(batch,id,0,0,1,primary.line.color)
  batch.finish(group)
  const parts:Box3[]=[]
  const matrix=new Matrix4()
  for(const mesh of group.children){
    if(!(mesh instanceof InstancedMesh))continue
    mesh.geometry.computeBoundingBox()
    for(let i=0;i<mesh.count;i++){
      mesh.getMatrixAt(i,matrix)
      parts.push(mesh.geometry.boundingBox!.clone().applyMatrix4(matrix))
    }
  }
  assert(parts.length>500)
  for(const part of parts){
    const p=part.getCenter(new Vector3())
    if(part.min.y< -10 && p.x>=28 && part.max.y-part.min.y>5){
      const foot=face.local(p.x*sign-primary.gap(d)*.5,part.min.y,p.z*sign)
      assert(terrain.elevation(foot.x,foot.z)>foot.y+.18,'连廊塔脚悬空')
    }
  }
  const streets=[]
  for(const number of main?[1351,2870,3010,3011]:[113,466,334,335]){
    const road=roads[number]
    let clearance=Infinity,probes=0
    for(let m=0;m<road.points.at(-2)!*.01;m+=.2){
      const center=local(roadPose(road,m,0))
      if(center.x< -35 || center.x>90 || Math.abs(center.z)>60)continue
      for(let i=-5;i<=5;i++){
        const p=local(roadPose(road,m,road.width*i*.1))
        for(const box of parts){
          if(box.max.x<p.x || box.min.x>p.x || box.max.z<p.z || box.min.z>p.z || box.max.y<p.y)continue
          clearance=Math.min(clearance,box.min.y-p.y)
        }
        probes++
      }
    }
    assert(probes>100 && clearance>(road.rank?4.5:2.4),'连廊侵入 '+number+' 净高 '+clearance)
    if(road.rank)assert(Number.isFinite(clearance) && road.name==='茶园路')
    streets.push({number,probes,clearance:Number.isFinite(clearance)?+clearance.toFixed(3):null})
  }
  release(group)
  materials.dispose()
  const row={id,tracks:surveyed,islandWidth:+(liujiaBetween-2*PLATFORM_EDGE).toFixed(2),samples,doors,piers,
    axisError:+axisError.toFixed(5),doorError:+doorError.toFixed(5),openings:north.gates.length,parts:parts.length,streets}
  console.log(JSON.stringify(row))
  report.push(row)
}
if(process.argv.includes('--report'))await Bun.write('docs/map-update/liujiaping.json',JSON.stringify(report,null,2)+'\n')
console.log('刘家坪四线、双岛、车门对位与三组出入口通过')
