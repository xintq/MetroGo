#!/usr/bin/env bun
/** 离线烘焙两侧行人的可通行区间与重复车流。短交路按实际里程裁剪相同结果。 */
import {strict as assert} from 'node:assert'
import {readFileSync,writeFileSync} from 'node:fs'
import {fullTrip} from '../../src/game/network'
import {Train} from '../../src/game/train'
import {Track} from '../../src/world/track'
import {walkingLines,streetKey,streetPoint,footwayRise,drivewayAt,type Driveway} from '../../src/world/tram-street'
import {intersections} from '../../src/world/tram-way'
import {TramSpace} from './tram-space'

const file=process.argv[2]
const routes:Record<string,{lanes:Record<number,number[]>;walks:number[][];cuts:Driveway[][]}>={}
for(const id of ['dl201','dl202']){
  for(const flip of [false,true]){
    const trip=fullTrip(id)
    if(flip)[trip.from,trip.to]=[trip.to,trip.from]
    const track=new Track(new Train('T01',trip))
    const space=new TramSpace(track)
    const cuts=[-1,1].map(side=>space.driveways(track,side,intersections[id]))
    const walks:number[][]=[]
    const skipped:Record<string,number>={}
    for(const side of [-1,1])for(const offset of walkingLines){
      // 区间端点使用自兴工街起的厘米数。每 25 厘米检查一次，包含身高、摆臂、跨步及转身余量。
      const stretches:number[]=[]
      let start:number|undefined
      for(let d=0;d<=track.length;d+=.25){
        const point=streetPoint(track,d,side,offset,footwayRise)
        // 保留完整的两米断面以及转身时前后脚的活动范围。
        const ramp=drivewayAt(cuts[side>0?1:0],track.chainage(d),2.6)
        const conflict=ramp.ramp>0?'路口坡道':space.blocked(point,.94)
        if(conflict)skipped[conflict]=(skipped[conflict]??0)+1
        if(!conflict && d<track.length){
          start??=d
          continue
        }
        if(start===undefined)continue
        if(d-start>8){
          const a=Math.round(track.chainage(start+.5)*100)
          const b=Math.round(track.chainage(d-.75)*100)
          stretches.push(Math.min(a,b),Math.max(a,b))
        }
        start=undefined
      }
      if(flip)stretches.sort((a,b)=>a-b)
      walks.push(stretches)
    }
    const key=streetKey(track)
    const {total,removed,conflicts}=space.lanes
    routes[key]={lanes:conflicts,walks,cuts}
    console.log(key,'普通道路保留车道',total-removed,'独立街道承接',removed,'人行道分段',walks.map(s=>s.length/2),skipped)
  }
}
const json=JSON.stringify(routes)+'\n'
if(file)writeFileSync(file,json,{flag:'wx'})
else assert(json===readFileSync('src/world/tram-routes.json','utf8'),'街景或车道变更后需要更新行走区间')
