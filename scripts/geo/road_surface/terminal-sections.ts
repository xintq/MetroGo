#!/usr/bin/env bun
/** 电车站心外的轨道终止位置及接街方向。按正反向实际行车坐标分别导出。 */
import {join,resolve} from 'node:path'
import {fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {avenueSection} from '../../../src/world/tram-avenue'
import {streetKey,terminalReach} from '../../../src/world/tram-terminals'

const output=resolve(process.argv[2])
const records:Record<string,unknown>={}
for(const id of ['dl201','dl202']){
  for(const reverse of [false,true]){
    const trip=fullTrip(id)
    if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
    const track=new Track(new Train('T01',trip))
    const length=track.line.stations.at(-1)!.at
    records[streetKey(track)]=[0,length].map(at=>{
      const outward=at===0?-1:1
      const position=(extra:number)=>avenueSection(track,track.distanceAt(at+extra*outward))
      const prior=position(terminalReach-2),ahead=position(terminalReach)
      return {
        at,reach:terminalReach,step:[(ahead.x-prior.x)*.5,(ahead.z-prior.z)*.5],anchor:[ahead.x,ahead.z],
        height:ahead.y,half:ahead.half,
      }
    })
  }
}
await Bun.write(join(output,'tram-sections.json'),JSON.stringify(records,null,2)+'\n')
