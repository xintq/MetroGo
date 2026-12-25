#!/usr/bin/env bun
/** 逐条验证跨越露天轨道的公路桥。公路标桥不等于上跨，先按地图层级分组，再查实际渲染截面。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {fullTrip,lines} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track,trackStructure} from '../src/world/track'
import {type Road,edgeAt} from '../src/world/roads'
import {NO_ROAD_PIER} from '../src/world/viaduct'
import {avenueSection} from '../src/world/tram-avenue'
import {roadLevels,crossings} from './geo/road-crossings'
import {bridgeApproaches} from './geo/bridge-approaches'

const root=process.env.METRO_DIR??'public/api'
const records=[]
const approaches=[]
let planned=0,negative=0
for(const line of lines){
  const id=line.id
  for(const entry of crossings[id]){
    const {bridge,highway}=entry.tags
    if(!highway || !bridge || trackStructure(id,entry.start)==='tunnel')continue
    if(highway==='construction')planned++
    else if(bridge==='no')negative++
  }
  if(line.stations.every(s=>s.type==='tunnel'))continue
  const scene=JSON.parse(gunzipSync(await Bun.file(join(root,'scenes',id+'.gz')).bytes()).toString()) as {roads:Road[]}
  const trip=fullTrip(id)
  const outbound=new Track(new Train('T01',trip))
  const inbound=new Track(new Train('T02',{...trip,from:trip.to,to:trip.from}))
  const levels=roadLevels(id,scene.roads)
  for(const entry of bridgeApproaches(id,scene.roads)){
    const {way,other,top,bottom,inferred,delta}=entry
    assert(delta>=7.09,id+' 引桥与下方道路高差不足 '+way+' '+other+' '+delta)
    approaches.push({id,way,other,top:top.index,bottom:bottom.index,
      margin:+delta.toFixed(3),inferred,name:scene.roads[top.index].name,below:scene.roads[bottom.index].name})
  }
  for(const entry of levels){
    const road=scene.roads[entry.index]
    const {start,way,name,upper,sameLayer}=entry
    const label=[id,name,way,start].join(' ')
    if(!sameLayer)assert.notEqual(upper,entry.railAbove,label+' 轨道与公路高低颠倒')
    assert(road.bridge && entry.offset<3.5,label+' 偏离交叉点')
    const center=outbound.frame(outbound.distanceAt(start))
    let profiles=0,streetProfiles=0,smallest=Infinity,street=Infinity
    let nearestPier=Infinity
    const samples=[]
    for(let i=1;i<road.points.length/5;i++){
      const a=edgeAt(road,i-1),b=edgeAt(road,i)
      if(Math.hypot(center.x-a.x,center.z-a.z)>95)continue
      const flags=road.points[5*i+4]
      const post=!(flags&NO_ROAD_PIER) && Math.floor(a.distance/26)!==Math.floor(b.distance/26)
      const dx=b.x-a.x,dz=b.z-a.z
      samples.push({a,b,dx,dz,post,length:Math.max(.00001,dx**2+dz**2)})
    }
    const tram=line.kind==='tram'
    const upperLevel=!entry.railAbove
    for(const track of [outbound,inbound]){
      const mid=track.distanceAt(start)
      let measured=0
      for(let d=mid-62;d<=mid+62;d+=.5){
        if(track.environment(d)==='tunnel')continue
        const first=track.frame(d),second=track.frame(d,true)
        const extra=tram?avenueSection(track,d):undefined
        for(const {a,b,dx,dz,post,length} of samples){
          const test=(p:{x:number;y:number;z:number},extent:number,roadway=false)=>{
            if(upperLevel && post){
              const gap=Math.hypot(p.x-b.x,p.z-b.z)-extent
              nearestPier=Math.min(nearestPier,gap)
              assert(gap>.76,label+' 桥墩抵近行车区 '+gap)
            }
            const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.z-a.z)*dz)/length))
            const distance=Math.hypot(p.x-a.x-dx*t,p.z-a.z-dz*t)
            if(distance>extent+a.half+(b.half-a.half)*t)return
            const dy=(a.y+(b.y-a.y)*t-p.y)*(upperLevel?1:-1)
            if(roadway){
              assert(dy>9.6,label+' 公路桥压住电车街 '+dy)
              streetProfiles++
              street=Math.min(street,dy)
            }else{
              assert(dy>(upperLevel?8.15:6.85),label+' 轨道与路面高差不足 '+dy)
              smallest=Math.min(smallest,dy)
              profiles++
              measured++
            }
          }
          test(first,2.22)
          test(second,2.22)
          if(extra)test(extra,extra.half+3.16,true)
        }
      }
      assert(measured>0,label+' 实际路面未经过两股道')
    }
    if(id==='cq2' && name==='曾家岩大桥')assert(smallest>=19.8,'曾家岩公路层压住中间铁路层')
    const digits=(v:number)=>Number.isFinite(v)?+v.toFixed(3):null
    records.push({id,...entry,profiles,minimum:digits(smallest),nearestPier:digits(nearestPier),
      ...(tram?{streetProfiles,streetMinimum:digits(street)}:{})})
  }
  if(levels.length)console.log(id,'交叉',levels.length,'公路上跨',levels.filter(e=>e.upper).length)
}
const upper=records.filter(e=>e.upper)
const lower=records.filter(e=>!e.upper && !e.sameLayer)
const uncertain=records.filter(e=>e.sameLayer)
assert.equal(records.length,191)
assert.equal(upper.length,70)
assert.equal(lower.length,119)
assert.equal(uncertain.length,2)
assert(uncertain.every(e=>e.id==='cq15' && e.railAbove))
assert.equal(approaches.filter(row=>!row.inferred).length,269)
assert.equal(approaches.filter(row=>row.inferred).length,1)
const summary={total:records.length,upper:upper.length,lower:lower.length,sameLayer:uncertain.length,planned,negative,
  approaches:approaches.length,approachMinimum:Math.min(...approaches.map(row=>row.margin)),
  profiles:records.reduce((n,e)=>n+e.profiles,0),streetProfiles:records.reduce((n,e)=>n+(e.streetProfiles??0),0),
  minimumOver:Math.min(...upper.map(e=>e.minimum!)),minimumUnder:Math.min(...lower.map(e=>e.minimum!))}
console.log(JSON.stringify(summary))
if(process.argv.includes('--report'))await Bun.write('docs/map-update/road-overpasses.json',JSON.stringify({summary,records,approaches},null,2)+'\n')
