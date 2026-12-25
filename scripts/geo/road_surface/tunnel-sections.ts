#!/usr/bin/env bun
/** 以全线站心为里程原点，对两股轨道分别采样。保留洞口内的双向可见范围，
 * 另留一个 84 米渲染区块和约 20 米的接坡余量。坐标和长度单位均为米。 */
import {join,resolve} from 'node:path'
import {fullTrip,lines} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'

const output=resolve(process.argv[2])
const selected=process.argv.slice(3)
for(const line of lines){
  if(selected.length && !selected.includes(line.id))continue
  if(line.kind==='tram' || line.stations.every(s=>s.type==='tunnel'))continue
  const track=new Track(new Train('T01',fullTrip(line.id)))
  const count=Math.floor((track.length+track.trainLength*.5)/2)+1
  const samples:number[]=[]
  for(const opposite of [false,true]){
    const distance=(i:number)=>2*i-track.trainLength*.5
    const inside=Array.from({length:count},(_,i)=>track.environment(distance(i),opposite)==='tunnel')
    const margin=new Float64Array(count)
    let away=Infinity
    for(let i=0;i<count;i++){
      away=inside[i]?away+2:0
      margin[i]=away
    }
    away=Infinity
    for(let i=count-1;i>=0;i--){
      away=inside[i]?away+2:0
      margin[i]=Math.min(margin[i],away)
    }
    for(let i=0;i<count;i++){
      if(!inside[i] || margin[i]>366)continue
      const d=distance(i)
      const frame=track.frame(d,opposite)
      samples.push(frame.x,frame.y,frame.z,track.chainage(d),margin[i],Number(opposite),
        Math.cos(frame.yaw),-Math.sin(frame.yaw))
    }
  }
  await Bun.write(join(output,line.id+'.tunnels'),new Float64Array(samples))
  console.log(line.id,samples.length/8,'个进出洞断面')
}
