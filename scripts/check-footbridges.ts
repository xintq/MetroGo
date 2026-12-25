#!/usr/bin/env bun
/** 以当前场景的地基、铺装和实物网格复查行人桥，避免跨路楼梯挤入车道或候车岛。 */
import {strict as assert} from 'node:assert'
import {Group,InstancedMesh,Matrix4,Vector3} from 'three'
import {fullTrip} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track,trackStructure} from '../src/world/track'
import {Batch,Materials,release} from '../src/world/primitives'
import {buildFootbridges,footbridgeFrame,footbridges} from '../src/world/footbridges'
import {BLOCK} from '../src/world/infrastructure'
import {footwayRise,motorLane,streetPoint,walkingLines} from '../src/world/tram-street'
import {avenueSection} from '../src/world/tram-avenue'
import lighting from '../src/world/tram-lighting.json'
import {crossings} from './geo/road-crossings'
import {TramSpace} from './geo/tram-space'

const report=[]
const independent=[]
const sidewalks=[]
for(const [id,contacts] of Object.entries(crossings)){
  for(const record of contacts){
    const {tags,way,start}=record
    if(!['footway','steps','pedestrian','cycleway','path'].includes(tags.highway))continue
    if(!tags.bridge || tags.bridge==='no' || trackStructure(id,start)==='tunnel')continue
    if(Number(tags.layer??1)<=Number(record.railLayer??0))continue
    if(tags.footway==='sidewalk' || (id==='cq2' && [1417570349,1417570351].includes(way))){
      sidewalks.push({id,way,start})
      continue
    }
    const span=footbridges[id]?.find(span=>span.way===way)
    assert(span && Math.abs(start-span.at)<.15,id+' 未覆盖的人行桥 '+way)
    independent.push(way)
  }
}
assert.equal(independent.length,5)
assert.equal(sidewalks.length,2)
const m=new Materials()
for(const [id,entries] of Object.entries(footbridges)){
  const trip=fullTrip(id)
  const outbound=new Track(new Train('T01',trip))
  const inbound=new Track(new Train('T02',{...trip,from:trip.to,to:trip.from}))
  const space=new TramSpace(outbound)
  for(const span of entries){
    const {name,at,way}=span
    assert(independent.includes(way))
    const origin=footbridgeFrame(outbound,span)
    let treeProbes=0,stairProbes=0,roadProbes=0
    const inspect=(x:number,u:number,width:number,deck=false)=>{
      const p=origin.local(x,0,-u)
      const floor=space.terrain.ground(p.x,p.z)
      assert(floor,name+' 脚下缺少地形')
      const y=deck?p.y+span.deck-1.02:floor.y+.1
      const obstruction=space.blocked({x:p.x,y,z:p.z},width,p.y+span.deck+1.29-y)
      assert(!obstruction,[name,'接触',obstruction,x,u].join(' '))
      if(deck)treeProbes++
      else stairProbes++
      return floor.y-p.y
    }
    for(let x=span.edges[0];x<=span.edges[1];x+=.25)inspect(x,0,1.56,true)
    for(const [x,base] of span.piers){
      for(const u of [-.78,.78]){
        const ground=inspect(x,u,id==='dl202' && x===8.4?.34:.41)
        assert(ground>base-.3 && ground<base+.98,name+' 柱脚高度异常')
      }
    }
    for(const stair of span.stairs){
      const {x,run,back,floor}=stair
      for(let d=0;d<=Math.abs(run);d+=.25){
        inspect(x,Math.sign(run)*d,1.21)
        if(back!==undefined)inspect(back,Math.sign(run)*d,1.21)
      }
      const foot=inspect(back??x,back===undefined?run:0,1.21)
      assert(foot<floor+.03 && foot>floor-.68,name+' 末级台阶未接地')
    }
    const poses:number[]=[]
    let minimumHeight=Infinity,minimumWalk=Infinity,minimumLane=Infinity
    let parts=0,supports=0
    for(const track of [outbound,inbound]){
      const current=track.distanceAt(at)
      const reference=footbridgeFrame(track,span)
      const block=Math.floor(current/BLOCK)*BLOCK
      for(const offset of [-BLOCK,0,BLOCK]){
        const group=new Group()
        const b=new Batch(m)
        buildFootbridges(b,track,block+offset,BLOCK,true)
        b.finish(group)
        assert.equal(!!group.children.length,offset===0,name+' 重复或缺失')
        let i=0
        for(const mesh of group.children){
          assert(mesh instanceof InstancedMesh)
          const matrix=new Matrix4()
          for(let index=0;index<mesh.count;index++){
            mesh.getMatrixAt(index,matrix)
            for(const component of matrix.elements){
              if(track===outbound)poses.push(component)
              else assert(Math.abs(poses[i]-component)<.003,name+' 往返错位')
              i++
            }
            if(track===outbound)parts++
            const size=new Vector3().setFromMatrixScale(matrix)
            const center=new Vector3().setFromMatrixPosition(matrix)
            if(mesh.geometry===m.cylinder && size.y>2){
              const grade=space.terrain.ground(center.x,center.z)
              assert(grade && grade.y>center.y-size.y*.5+.15,name+' 支柱悬空')
              if(track===outbound)supports++
            }
          }
        }
        if(!offset)assert.equal(i,poses.length)
        release(group)
      }
      for(let u=-2.5;u<=2.5;u+=.1){
        const d=current+u
        for(const opposite of [false,true]){
          const axis=track.frame(d,opposite)
          const x=(axis.x-reference.x)*Math.cos(reference.yaw)-(axis.z-reference.z)*Math.sin(reference.yaw)
          assert(span.edges[0]<x-2.6 && span.edges[1]>x+2.6,name+' 漏跨股道')
          for(const [pier] of span.piers)assert(Math.abs(pier-x)>3.01,name+' 支柱靠近接触线')
          minimumHeight=Math.min(minimumHeight,reference.y+span.deck-1.02-axis.y)
        }
        if(id!=='dl202')continue
        const section=avenueSection(track,d)
        assert(reference.y+span.deck-1.02-section.y>5.1)
        for(const side of [-1,1]){
          for(const offset of [motorLane,...walkingLines]){
            const p=streetPoint(track,d,side,offset,footwayRise)
            for(const [x] of span.piers){
              const q=reference.local(x,0)
              const distance=Math.abs((p.x-q.x)*section.rightX+(p.z-q.z)*section.rightZ)
              if(offset===motorLane)minimumLane=Math.min(minimumLane,distance)
              else minimumWalk=Math.min(minimumWalk,distance)
              roadProbes++
            }
          }
        }
      }
    }
    assert(minimumHeight>6.79 && parts>100 && supports>=span.piers.length*2)
    if(id==='dl202'){
      assert(minimumWalk>.75 && minimumLane>2.42,name+' 立柱挤入人行道或机动车道')
      assert(lighting.dl202.posts.every(([meter])=>Math.abs(meter-at)>3),name+' 路灯伸进桥面')
    }
    const row={id,way,name,at,parts,supports,treeProbes,stairProbes,roadProbes,
      minRailHeight:+minimumHeight.toFixed(3),
      ...(id==='dl202'?{minWalkingCenter:+minimumWalk.toFixed(3),minLaneCenter:+minimumLane.toFixed(3)}:{})}
    report.push(row)
    console.log(JSON.stringify(row))
  }
}
m.dispose()
if(process.argv.includes('--report')){
  await Bun.write('docs/map-update/footbridges.json',JSON.stringify({sidewalks,report},null,2)+'\n')
}
console.log('独立人行天桥',report.length,'座，黄花园公路桥附属步道',sidewalks.length,'条')
