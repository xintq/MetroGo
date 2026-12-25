#!/usr/bin/env bun
/** 用实际车道、轨道变换和双向视角复核大连 202 路。测量桥下车道与梁底、墩柱的三维关系。 */
import {strict as assert} from 'node:assert'
import {Group,InstancedMesh,Matrix4,Vector3} from 'three'
import {fullTrip} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track,trackStructure} from '../src/world/track'
import {Batch,Materials,release} from '../src/world/primitives'
import {BLOCK} from '../src/world/infrastructure'
import {MotorLane} from '../src/world/tram-street'
import {bridgeCamera,runningSign,tramPiers} from '../src/world/tram-bridge'
import {detachedRails} from '../src/world/tram-avenue'
import piers from '../src/world/tram-piers.json'
import {TramSpace} from './geo/tram-space'
import {SpatialGrid} from './geo/chongqing/clearance'

const report=[]
const bySpan=piers.map(pier=>pier.at)
for(const reverse of [false,true]){
  const trip=fullTrip('dl202')
  if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
  const track=new Track(new Train('T01',trip))
  const direction=runningSign(track)
  const space=new TramSpace(track)
  const local=(s:number)=>(s-track.chainage(0))*direction
  const decks=new SpatialGrid<{at:number;center:Vector3;bottom:number}>(16)
  const columns:Vector3[]=[]
  const temp=new Matrix4()
  const size=new Vector3()
  const m=new Materials()
  for(let start=0;start<track.length;start+=BLOCK){
    const group=new Group()
    const batch=new Batch(m)
    tramPiers(batch,track,start,BLOCK)
    batch.finish(group)
    for(const obj of group.children){
      if(!(obj instanceof InstancedMesh) || obj.geometry!==m.box)continue
      for(let i=0;i<obj.count;i++){
        obj.getMatrixAt(i,temp)
        size.setFromMatrixScale(temp)
        if(Math.abs(size.x-1.49)>.001 || Math.abs(size.z-1.68)>.001)continue
        const point=new Vector3().setFromMatrixPosition(temp)
        const ground=space.terrain.ground(point.x,point.z)
        assert(ground && point.y-size.y*.5<ground.y-.42,'桥柱悬空')
        assert(!space.blocked({...point,y:ground.y+.06},1.24,size.y),'桥柱与现有街区冲突')
        columns.push(point)
      }
    }
    release(group)
  }
  m.dispose()
  assert.equal(columns.length,piers.reduce((n,p)=>n+p.columns.length,0))
  const bridges=[]
  let start=0,photos=0
  for(let s=0;s<track.length;s++){
    if(trackStructure('dl202',s+.5)==='elevated'){
      if(!start)start=s
    }else if(start){
      const sites=[start,...bySpan.filter(at=>at>start && at<s),s]
      const maxSpan=Math.max(...sites.slice(1).map((next,i)=>next-sites[i]))
      const separate=detachedRails((start+s)*.5)
      // 共用道路桥的支撑由道路模型生成。这里只统计独立电车桥跨内的墩位。
      const joints=track.tramBridgeEnds.map(d=>track.chainage(d))
      const beginning=joints.find(at=>Math.round(at)===start)
      const finish=joints.find(at=>Math.round(at)===s)
      assert(beginning!==undefined && finish!==undefined,'找不到电车桥台 '+start)
      bridges.push({from:start,to:s,exact:[+beginning.toFixed(2),+finish.toFixed(2)],independent:separate,
        ...(separate?{independentPierSites:sites.length-2,maxSpan}:{})})
      if(separate)assert(maxSpan<=40,'独立桥梁缺少支撑 '+start)
      start=0
    }
  }
  assert.equal(bridges.length,6)
  // 桥下最小净空扣除混凝土箱梁和墩帽。仅对投影重叠的车道比较高差。
  for(let s=5300;s<8730;s+=.5){
    const axis=track.frame(local(s))
    const center=axis.local(-track.gap(local(s))*.5,0)
    const cap=piers.find(p=>Math.abs(p.at-s)<1.02)
    const depth=cap?(cap.columns.length>1?2.484:2.084):1.422
    if(trackStructure('dl202',s)==='elevated'){
      decks.insert({at:s,center,bottom:axis.y-depth},center.x,center.z,center.x,center.z,8)
    }
    const camera=bridgeCamera(track,local(s))
    if(!camera)continue
    photos++
    const eye=axis.local(camera.x,camera.height,-camera.lead)
    const obstruction=space.blocked(eye,.52,.52)
    assert(!obstruction,'镜头在 '+s+' 米处碰到'+obstruction)
    const ahead=track.frame(local(s)+camera.lead)
    const x=(eye.x-ahead.x)*Math.cos(ahead.yaw)-(eye.z-ahead.z)*Math.sin(ahead.yaw)
    const y=eye.y-ahead.y
    assert(Math.abs(x+2.25)>.7 || y>7.2,'镜头接触中央杆 '+s)
    for(const rail of [0,-4.5]){
      assert(Math.abs(x-rail)>.7 || Math.abs(y-5.3)>.66,'镜头接触电线 '+s)
      assert(Math.abs(x-rail)>1.9 || y>4.2,'镜头侵入列车 '+s)
    }
  }
  let minimumDeck=Infinity,minimumColumn=Infinity,crossings=0,samples=0
  for(const sign of [-1,1] as const){
    const lane=new MotorLane(track,sign)
    for(let s=5300;s<=8730;s+=.5){
      const d=local(s)
      const car=lane.pose(lane.atTrack(d).meters,5.17)
      const sideX=Math.cos(car.yaw),sideZ=-Math.sin(car.yaw)
      for(const longitudinal of [-2.67,0,2.67]){
        const x=car.x-sideZ*longitudinal,z=car.z+sideX*longitudinal
        const y=car.y-longitudinal*Math.sin(car.pitch)
        samples++
        for(const col of columns){
          const dx=Math.abs(col.x-x),dz=Math.abs(col.z-z)
          if(dx<8 && dz<8)minimumColumn=Math.min(minimumColumn,Math.hypot(dx,dz))
        }
        for(const deck of decks.at(x,z)??[]){
          if(Math.hypot(deck.center.x-x,deck.center.z-z)>6.64)continue
          minimumDeck=Math.min(minimumDeck,deck.bottom-y)
          crossings++
        }
      }
    }
  }
  assert(minimumDeck>4.5 && crossings>1000,'桥底与主路高差不足 '+minimumDeck)
  assert(minimumColumn>3,'车道过于接近墩身 '+minimumColumn)
  const row={direction,bridges,columns:columns.length,eyeSamples:photos,samples,crossings,
    minimumDeck:+minimumDeck.toFixed(3),minimumColumn:+minimumColumn.toFixed(3)}
  report.push(row)
  console.log(JSON.stringify(row))
}
if(process.argv.includes('--report'))await Bun.write('docs/map-update/tram-bridges.json',JSON.stringify(report,null,2)+'\n')
