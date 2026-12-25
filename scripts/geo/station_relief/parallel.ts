#!/usr/bin/env bun
/** 仅导出常规轨道保护带以外的分幅股道。与行车使用相同的插值、交路方向和变轨距。 */
import {fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track, surveyAt} from '../../../src/world/track'
import {pairedLines} from '../../../src/world/paired-track'

const result:Record<string,number[][]>={}
for(const id of pairedLines){
  const track=new Track(new Train('T01', fullTrip(id)))
  const samples:number[][]=[]
  const end=surveyAt(id,track.line.stations.length-1)
  for(let at=0;at<end;at+=2){
    const d=track.distanceAt(at)
    if(track.gap(d)<10)continue
    const f=track.frame(d,true)
    samples.push([+f.x.toFixed(2),+f.z.toFixed(2)])
  }
  if(samples.length)result[id]=samples
}
process.stdout.write(JSON.stringify(result))
