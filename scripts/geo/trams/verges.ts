#!/usr/bin/env bun
/** 电车沿途的绿地和沿街花池。默认逐项复核，指定目录时写入一套新数据。 */
import {strict as assert} from 'node:assert'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {gunzipSync,gzipSync} from 'node:zlib'
import {join} from 'node:path'
import {fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {randomSeed} from '../../../src/world/primitives'
import {Track,TRACK_GAP} from '../../../src/world/track'
import {curbStart,footwayWidth} from '../../../src/world/tram-street'
import {intersections} from '../../../src/world/tram-way'
import {storefront} from '../../../src/world/street-front'
import type {TramVerge} from '../../../src/world/street-projection'
import {TramSpace} from '../tram-space'
import {SpatialGrid} from '../chongqing/clearance'

interface Point {x:number;z:number}
interface Door extends Point {dx:number;dz:number}
const output=process.argv[2]
if(output)mkdirSync(output,{recursive:true})
const round=(v:number)=>Math.round(v*100)/100
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.z-b.z)
for(const id of ['dl201','dl202']){
  const track=new Track(new Train('T01',fullTrip(id)))
  const space=new TramSpace(track)
  const {terrain}=space
  const random=randomSeed(id==='dl201'?2010619:2020619)
  const axis=new SpatialGrid<Point>(24)
  const doors=new SpatialGrid<Door>(24)
  const placed=new SpatialGrid<Point & {radius:number}>(16)
  const results:Record<string,TramVerge>={}
  const totals={trees:0,shrubs:0,beds:0}
  let minimumClearance=Infinity
  // 两个行驶方向的对向股道在测绘线两侧。用两侧步道最外边界的并集限制树冠。
  const corridor=TRACK_GAP+curbStart+footwayWidth
  for(let d=-350;d<=track.length+350;d++){
    const p=track.frame(d)
    axis.insert({x:p.x,z:p.z},p.x,p.z,p.x,p.z,27)
  }
  for(const tile of Object.values(space.scene.tiles)){
    for(const [x,,z,angle,width,kind] of tile.frontages??[]){
      const {door}=storefront(x,z,width,kind)
      const dx=Math.sin(angle),dz=Math.cos(angle)
      const p={x:x+dz*door,z:z-dx*door,dx,dz}
      doors.insert(p,p.x,p.z,p.x,p.z,34)
    }
  }

  function place(p:Point,radius:number,height:number,bed:boolean){
    const {x,z}=p
    const ground=terrain.ground(x,z)
    if(!ground || ground.y<.91)return
    const {y,parcel}=ground
    if(space.blocked({x,z,y:y+.06},radius,height))return
    if(placed.at(x,z)?.some(q=>distance(q,p)<q.radius+radius+.33))return
    let setback=Infinity
    for(const q of axis.at(x,z)??[])setback=Math.min(setback,distance(q,p)-corridor-radius)
    if(setback<.5)return
    let shop=false
    for(const door of doors.at(x,z)??[]){
      if(distance(p,door)>32)continue
      const along=(x-door.x)*door.dx+(z-door.z)*door.dz
      if(along<0)continue
      const across=(x-door.x)*door.dz-(z-door.z)*door.dx
      if(Math.abs(across)<radius+1.6 && along<15)return
      shop=true
    }
    if(bed && !shop)return
    const cover=terrain.cover(parcel,x,z)
    if(bed && cover.green>.11)return
    if(!bed && (height>3?cover.trees<.23:cover.green<.19))return
    const slope=terrain.slope(x,y,z)
    if(slope>(bed?.078:.53))return
    placed.insert({...p,radius},x,z,x,z,11)
    minimumClearance=Math.min(minimumClearance,setback)
    const patch=results[parcel.key]??={plants:[],beds:[]}
    return {patch,y}
  }

  for(let d=0;d<=track.length;d+=5){
    if(track.environment(d)!=='ground')continue
    const frame=track.frame(d)
    for(const side of [-1,1])for(let across=21;across<82;across+=6){
      const p=frame.local(side*(across+2.6*random()),0,random()*3.8-1.9)
      const x=round(p.x),z=round(p.z)
      const tall=random()>.37
      const height=round(tall?4.1+random()*2.58:.75+random()*1.07)
      const radius=height*(tall?.58:.8)+.22
      const hit=place({x,z},radius,height+.36,false)
      if(!hit)continue
      hit.patch.plants.push([x,round(hit.y),z,height,tall?2:3])
      if(tall)totals.trees++
      else totals.shrubs++
    }
  }

  // 已建成区只在店前平坦、留有足够通行空间的地方摆放矮花池，不把空地都视为树林。
  for(let d=12;d<track.length;d+=13+random()*9){
    if(track.environment(d)!=='ground' || track.platform(d,5))continue
    if(intersections[id].some(at=>Math.abs(track.chainage(d)-at)<18))continue
    const frame=track.frame(d)
    for(const side of [-1,1]){
      for(const across of [20.7,23.8]){
        const p=frame.local(side*across,0)
        const x=round(p.x),z=round(p.z)
        const hit=place({x,z},2.36,1.43,true)
        if(!hit)continue
        const y=round(hit.y+.302)
        hit.patch.beds.push([x,y,z,Math.round(frame.yaw*10000)/10000])
        for(const offset of [-1.12,0,1.12]){
          const shrub=frame.local(side*across,0,offset)
          hit.patch.plants.push([round(shrub.x),y,round(shrub.z),round(.77+.27*random()),3])
        }
        totals.beds++
        break
      }
    }
  }
  const binary=Buffer.from(JSON.stringify(results))
  const target=join(output??'public/api/tram-verges',id+'.gz')
  if(output)writeFileSync(target,gzipSync(binary,{level:9}),{flag:'wx'})
  assert(gunzipSync(readFileSync(target)).equals(binary),id+' 街边绿化与路网不一致')
  assert(totals.trees>0 && totals.shrubs>0 && totals.beds>0)
  console.log(JSON.stringify({id,tiles:Object.keys(results).length,...totals,minimumClearance}))
}
