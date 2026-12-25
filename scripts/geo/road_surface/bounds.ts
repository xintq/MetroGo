#!/usr/bin/env bun
/** 逐条车道求取可下调余量，并沿游戏里的两股道导出净空。所有距离和标高的存储单位为毫米。 */
import {strict as assert} from 'node:assert'
import {join,resolve} from 'node:path'
import {gzipSync,gunzipSync} from 'node:zlib'
import {fullTrip,lines} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {avenueSection} from '../../../src/world/tram-avenue'
import {tramEnds} from '../../../src/world/tram-terminals'
import {drivewayAt,curbStart,footwayWidth} from '../../../src/world/tram-street'
import {streetPlan} from '../../../src/world/tram-routes'
import {roadContacts} from '../road-contact'
import {roadDecks} from '../../../src/world/road-overpasses'
import type {CrossingScene} from '../crossing-space'

const output=resolve(process.argv[2])
const source=resolve(process.env.METRO_DIR??'public/api')
const selected=process.argv.slice(3)
const mm=(v:number)=>Math.round(v*1000)
for(const line of lines){
  if(selected.length && !selected.includes(line.id))continue
  if(line.stations.every(s=>s.type==='tunnel'))continue
  const {id}=line
  const file=join(source,'scenes',id+'.gz')
  const {roads,tiles}=JSON.parse(gunzipSync(await Bun.file(file).bytes()).toString()) as CrossingScene
  const slack=roads.map(r=>Array<number>(r.points.length/5).fill(32000))
  const result=roadContacts(tiles,roads,(_,gap,i,j)=>{
    const free=Math.floor(gap*1000)
    const heights=slack[i]
    if(free<heights[j])heights[j]=free
    if(free<heights[j+1])heights[j+1]=free
  })
  assert.equal(result.buried+result.missing,0,id+' 原车道有地形遮挡或缺口')
  const rails:number[][]=[],streets:number[][]=[]
  for(const reverse of [false,true]){
    const trip=fullTrip(id)
    if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
    const track=new Track(new Train('T01',trip))
    const tram=line.kind==='tram'
    const plan=tram?streetPlan(track):undefined
    // 端站外只有两条窄接线，不能再按等宽电车街把相邻原有机动车道压低。
    const ends=tram?tramEnds(track):undefined
    const first=ends?.first.cut??-track.trainLength-40
    const stop=ends?ends.last.cut+2:track.length+60
    for(let d=first;d<stop;d+=2){
      const mode=track.environment(d)
      if(mode==='tunnel')continue
      const frame=track.frame(d)
      const reach=track.platform(d,6)?.right?8.6:tram?4.6:3.98
      rails.push([frame.x,frame.y,frame.z,reach,track.chainage(d)].map(mm))
      if(plan){
        const {x,y,z,half,rightX,rightZ}=avenueSection(track,d)
        const width=half+curbStart+footwayWidth-10.05
        const cuts=plan.cuts.map(side=>drivewayAt(side,track.chainage(d)))
        streets.push([x,y,z,width,rightX,rightZ,track.chainage(d),cuts[0].ramp,cuts[1].ramp,
          cuts[0].drop,cuts[1].drop,mode==='elevated'?1:0].map(mm))
      }
    }
  }
  const spans=roadDecks[id]??{}
  await Bun.write(join(output,id+'.bounds.gz'),gzipSync(JSON.stringify({slack,rails,streets,spans})))
  console.log(id,rails.length,'双向轨道断面',result.contacts,'个路面与地形交点')
}
