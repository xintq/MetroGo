#!/usr/bin/env bun
/** 202 路独立高架下方的中山路、黄浦路。将两幅实测单行路按长度配准给同一条双向道路。
 * 离线打磨接坡，网页按同一组控制点铺路、布置车流和避让桥墩。 */
import {strict as assert} from 'node:assert'
import {readFileSync,writeFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {mix,smooth} from '../../../src/world/primitives'
import type {Road} from '../../../src/world/roads'

const {roads}=JSON.parse(gunzipSync(readFileSync('public/api/scenes/dl202.gz')).toString()) as {roads:Road[]}
const track=new Track(new Train('T01',fullTrip('dl202')))
const round=(x:number)=>Math.round(x*1000)
const center=(s:number)=>track.frame(s-track.trainLength*.5).local(-2.25,-.068)
interface Point {x:number;y:number;z:number}

// 这些断面落在同一条实测主路上。过黑石礁后两者斜交，不能逐点简单地选最近的车道。
const ties=[6060,6240,6370,6580,6690,6810,6920,7050,7290,7410,7600,7820,8070,8240,8460,8610]
function follow(ids:number[],reverse:boolean){
  const chain:(Point & {at:number})[]=[]
  for(const id of ids){
    const road=roads[id]
    assert(road.one && (road.name==='中山路' || road.name==='黄浦路') && road.rank===4)
    for(let i=0;i<road.points.length;i+=5){
      const offset=reverse?road.points.length-i-5:i
      const x=road.points[offset]*.01,y=road.points[offset+1]*.01,z=road.points[offset+2]*.01
      const last=chain.at(-1)
      const length=last?Math.hypot(last.x-x,last.z-z):0
      if(last && length<.1)continue
      assert(length<28,'主路未相接 '+id+' '+length)
      chain.push({x,y,z,at:(last?.at??0)+length})
    }
  }
  const anchors=ties.map(s=>{
    const ref=center(s)
    let gap=Infinity,at=-1
    for(let i=1;i<chain.length;i++){
      const a=chain[i-1],b=chain[i]
      const dx=b.x-a.x,dz=b.z-a.z
      const t=Math.max(0,Math.min(1,((ref.x-a.x)*dx+(ref.z-a.z)*dz)/(dx*dx+dz*dz)))
      const distance=Math.hypot(a.x+dx*t-ref.x,a.z+dz*t-ref.z)
      if(distance<gap){
        gap=distance
        at=mix(a.at,b.at,t)
      }
    }
    assert(gap<65 && at>=0)
    return at
  })
  for(let i=1;i<anchors.length;i++)assert(anchors[i]>anchors[i-1])
  let interval=1,index=1
  return (s:number)=>{
    while(interval<ties.length-1 && s>ties[interval])interval++
    const u=Math.max(0,Math.min(1,(s-ties[interval-1])/(ties[interval]-ties[interval-1])))
    const at=mix(anchors[interval-1],anchors[interval],u)
    while(index<chain.length-1 && chain[index].at<at)index++
    const a=chain[index-1],b=chain[index]
    const t=(at-a.at)/(b.at-a.at)
    return {x:mix(a.x,b.x,t),y:mix(a.y,b.y,t),z:mix(a.z,b.z,t)}
  }
}
const outbound=follow([1688,1691,8,1880,6],false)
const inbound=follow([1686,1690,7,1879,5],true)
function target(s:number){
  const rail=center(s)
  const a=outbound(s),b=inbound(s)
  // 路面在站前接回城市街道。在长桥交叉处给桥底、汽车和灯具分别留出净空。
  const blend=smooth((s-6050)/158)*smooth((8566-s)/156)
  const x=mix(rail.x,(a.x+b.x)*.5,blend)
  const z=mix(rail.z,(a.z+b.z)*.5,blend)
  const drop=smooth((s-5972)/105)*smooth((8700-s)/136)*6.27
  let y=mix(rail.y-drop,(a.y+b.y)*.5+.09,blend)
  if((s>6060 && s<6845) || (s>=7850 && s<8560))y=Math.min(y,rail.y-5.8)
  // 在梁底投影与路面相交处下挖。中山路斜穿门式横梁，桥下预留 4.5 米的模拟通行高度。
  const cut=(from:number,until:number)=>smooth((s-from+125)/125)*smooth((until+125-s)/125)
  y-=1.07*cut(6090,6136)+1.08*cut(6380,6825)+.57*cut(6800,6840)+1.05*cut(8100,8510)
  return {x,y,z}
}
const samples=Array.from({length:2961},(_,i)=>target(i+5840))
function filtered(s:number,field:keyof Point){
  let total=0,mass=0
  const sigma=field==='y'?30:22
  for(let i=-3*sigma;i<=3*sigma;i++){
    const weight=Math.exp(-.5*(i/sigma)**2)
    total+=weight*samples[s+i-5840][field]
    mass+=weight
  }
  return total/mass
}

const profile:number[][]=[]
for(let s=5950;s<=8700;s+=5){
  const original=center(s)
  const vertical=smooth((s-5950)/48)*smooth((8700-s)/48)
  // 黑石礁站台与候车岛外侧对齐，过了站台再向中山路方向收窄。
  const horizontal=smooth((s-5995)/70)*smooth((8680-s)/75)
  profile.push((['x','y','z'] as const).map(field=>{
    const weight=field==='y'?vertical:horizontal
    return round(mix(original[field],filtered(s,field),weight))
  }))
}
const raw=JSON.stringify({start:5950,step:5,profile})+'\n'
if(process.argv[2])writeFileSync(process.argv[2],raw,{flag:'wx'})
else assert.equal(readFileSync('src/world/tram-avenue.json','utf8'),raw)
console.log('中山路和黄浦路双向合并',profile.length,'个断面')
