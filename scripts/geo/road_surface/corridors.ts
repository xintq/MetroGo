#!/usr/bin/env bun
/** 输出游戏里双向列车的扫过范围，以及有轨电车专用大道的实际三角面。 */
import {join,resolve} from 'node:path'
import {fullTrip,lines} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {tramRoadSurface} from '../../../src/world/tram-way'
import {tramEnds} from '../../../src/world/tram-terminals'

const output=resolve(process.argv[2])
const selected=process.argv.slice(3)

for(const line of lines){
  if(selected.length && !selected.includes(line.id))continue
  if(line.stations.every(s=>s.type==='tunnel'))continue
  const file=Bun.file(join(output,line.id+'.corridor')).writer()
  // 类型、方向、测绘里程、三角形的三个 XYZ。保留双精度，便于与显卡单精度比较。
  const block=new Float64Array(12*8192)
  let count=0,total=0
  function face(kind:number,direction:number,meter:number,xyz:ArrayLike<number>,a:number,b:number,c:number){
    if(count===block.length){
      file.write(block.slice())
      count=0
    }
    block[count++]=kind
    block[count++]=direction
    block[count++]=meter
    for(const i of [a,b,c]){
      block[count++]=xyz[3*i]
      block[count++]=xyz[3*i+1]
      block[count++]=xyz[3*i+2]
    }
    total++
  }
  for(const direction of [1,-1]){
    const trip=fullTrip(line.id)
    if(direction<0)[trip.from,trip.to]=[trip.to,trip.from]
    const track=new Track(new Train('T01',trip))
    const tram=line.kind==='tram'
    const beam=line.kind==='monorail'
    const ends=tram?tramEnds(track):undefined
    // 站外不再是等宽电车道。独立的转弯路面在原路网完成后放样和验收。
    const start=ends?.first.cut??(Number.isFinite(track.railStart)?track.railStart:2*Math.floor((-track.trainLength-40)/2))
    const end=ends?.last.cut??(Number.isFinite(track.railEnd)?track.railEnd:2*Math.ceil((track.length+40)/2))
    const width=tram?1.72:2.22
    const strip=new Float64Array(12)
    for(let d=start;d<=end;d++){
      const frame=track.frame(d)
      const left=frame.local(-width,0),right=frame.local(width,0)
      strip.copyWithin(0,6)
      left.toArray(strip,6)
      right.toArray(strip,9)
      if(d===start || track.environment(d-.5)==='tunnel')continue
      const meter=track.chainage(d-.5)
      const kind=tram?2:beam?1:0
      face(kind,direction,meter,strip,0,1,2)
      face(kind,direction,meter,strip,2,1,3)
    }
    if(!tram)continue
    for(let d=start;d<end;d+=84){
      const length=Math.min(84,end-d)
      const avenue=tramRoadSurface(track,d,length)
      function pavement(type:number,xyz:number[],index:number[],uv?:number[]){
        for(let i=0;i<index.length;i+=3){
          const at=uv?uv[index[i]*2+1]:d+length*.5
          face(type,direction,track.chainage(at),xyz,index[i],index[i+1],index[i+2])
        }
      }
      pavement(3,avenue.xyz,avenue.indices,avenue.uv)
      pavement(4,avenue.approaches.xyz,avenue.approaches.indices)
      pavement(5,avenue.kerb,avenue.walls)
    }
  }
  if(count)file.write(block.slice(0,count))
  await file.end()
  console.log(line.id,total,'个轨道限界和电车街三角形')
}
