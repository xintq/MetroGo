#!/usr/bin/env bun
/** 地形图和逐站双侧核查表必须使用同一站台边界、同一轨距和同一条横断线。 */
import {fullTrip,lines} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {surveyAt,Track} from '../../../src/world/track'

export function* stationSlices(track:Track,index:number){
  const line=track.line
  const center=surveyAt(line.id,index)
  const end=surveyAt(line.id,line.stations.length-1)
  for(let d=-450;d<=450;d+=15){
    const at=center+d
    if(at<0 || at>end)continue
    const position=track.distanceAt(at)
    if(track.environment(position)==='tunnel')continue
    const frame=track.frame(position)
    const gap=track.gap(position)
    const mid=frame.local(-gap/2,0)
    yield {d,frame,gap,mid,c:Math.cos(frame.yaw),s:Math.sin(frame.yaw)}
  }
}

if(import.meta.main){
  const result:Record<string,Record<number,number[][]>>={}
  for(const line of lines){
    if(line.stations.every(stop=>stop.type==='tunnel'))continue
    const track=new Track(new Train('T01',fullTrip(line.id)))
    const rows:Record<number,number[][]>={}
    for(const [index,stop] of line.stations.entries()){
      if(stop.type==='tunnel')continue
      // 局部 X、Z 坐标从行车图原点起算。向左为正，对应网页刻度的负向。
      rows[index]=Array.from(stationSlices(track,index),({d,mid,c,s,frame})=>[d,mid.x,mid.z,-c,s,frame.y])
    }
    result[line.id]=rows
  }
  process.stdout.write(JSON.stringify(result))
}
