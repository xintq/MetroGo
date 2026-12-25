#!/usr/bin/env bun
/** 202 路独立高架沿测绘里程选墩。对向复用同一落点，绝不在行车道或横路中央随机立柱。 */
import {strict as assert} from 'node:assert'
import {readFileSync,writeFileSync} from 'node:fs'
import {fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track,trackStructure} from '../../../src/world/track'
import {avenueSection,detachedRails} from '../../../src/world/tram-avenue'
import {TramSpace} from '../tram-space'
import {SpatialGrid} from '../chongqing/clearance'

const track=new Track(new Train('T01',fullTrip('dl202')))
const space=new TramSpace(track)
const avenue=new SpatialGrid<ReturnType<typeof avenueSection>>(16)
const distance=(at:number)=>at-track.trainLength*.5
for(let at=5100;at<8900;at++){
  const section=avenueSection(track,distance(at))
  avenue.insert(section,section.x,section.z,section.x,section.z,19)
}

function footing(at:number,offset:number){
  const axis=track.frame(distance(at))
  const p=axis.local(-2.25+offset,0)
  const ground=space.terrain.ground(p.x,p.z)
  if(!ground || p.y-ground.y<2.35)return
  let gap=Infinity,median=false,edge=0
  for(const road of avenue.at(p.x,p.z)??[]){
    const delta=Math.hypot(p.x-road.x,p.z-road.z)
    if(delta>=gap)continue
    gap=delta
    median=gap<.81
    edge=road.half
  }
  // 独立桥下的步道本身有三米多宽。保留车道外两米后才允许在外侧设支承。
  if(!median && gap<edge+2.01)return
  if(space.blocked({...p,y:ground.y+.06},1.26,p.y-ground.y))return
  let low=ground.y
  for(const dx of [-.88,.88])for(const dz of [-.95,.95]){
    const corner=axis.local(-2.25+offset+dx,0,dz)
    low=Math.min(low,space.terrain.ground(corner.x,corner.z)?.y??low)
  }
  return {offset,base:Math.floor((low-.72)*100)/100,median}
}

function choose(design:number,start:number,end:number){
  let best:{at:number;columns:NonNullable<ReturnType<typeof footing>>[]}|undefined
  let score=Infinity
  for(const shift of [0,-2,2,-4,4,-6,6,-8,8,-10,10]){
    const at=design+shift
    if(at-start<5 || end-at<5)continue
    const single=footing(at,0)
    const find=(direction:number)=>{
      for(let x=.5;x<=26;x+=.5){
        const point=footing(at,direction*x)
        if(point)return point
      }
    }
    const a=single??find(-1),b=single??find(1)
    const near=Math.abs(a?.offset??Infinity)<Math.abs(b?.offset??Infinity)?a:b
    const columns=near && Math.abs(near.offset)<=4.6?[near]:a && b?[a,b]:[]
    if(!columns.length)continue
    const cost=Math.abs(shift)*.45+columns.reduce((v,c)=>v+Math.abs(c.offset),0)
    if(cost<score){
      best={at,columns}
      score=cost
    }
    if(!cost)break
  }
  return best
}

const sites=[]
let start=0
for(let at=1;at<track.length;at++){
  if(trackStructure('dl202',at)==='elevated' && detachedRails(at)){
    if(!start)start=at
    continue
  }
  if(!start)continue
  const spans=Math.max(1,Math.round((at-start)/26))
  const supports=[start]
  for(let i=1;i<spans;i++){
    const pier=choose(Math.round(start+(at-start)*i/spans),start,at)
    if(!pier || pier.at-supports.at(-1)!<10)continue
    supports.push(pier.at)
    sites.push(pier)
  }
  supports.push(at)
  const gaps=supports.slice(1).map((value,i)=>value-supports[i])
  console.log(start,at,'桥墩',supports.length-2,'最长跨',Math.max(...gaps),'大跨',supports.filter((_,i)=>gaps[i]>50))
  start=0
}
const json=JSON.stringify(sites)+'\n'
if(process.argv[2])writeFileSync(process.argv[2],json,{flag:'wx'})
else assert.equal(readFileSync('src/world/tram-piers.json','utf8'),json)
