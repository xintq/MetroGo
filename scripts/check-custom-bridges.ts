#!/usr/bin/env bun
/** 任意起终站及越站直达的高架、洞口、对向股道应与整线在同一位置。
 * 行车用与 Bun 服务相同的列车模型。网格绘制另在正式网页验证。 */
import {strict as assert} from 'node:assert'
import {fullTrip,lines,type Trip} from '../src/game/network'
import {Train,advance} from '../src/game/train'
import {Track} from '../src/world/track'
import {BLOCK} from '../src/world/infrastructure'

const categories={ground:0,elevated:1,tunnel:2}

function signature(track:Track,d:number){
  // 两股各用两位表示承轨结构。顶盖单列，避免把有顶高架判成隧道。
  return categories[track.environment(d)]+4*categories[track.environment(d,true)]
    +(track.canopy(d)?16:0)+(track.canopy(d,true)?32:0)
}

function serve(train:Train,label:string){
  const stops=train.stops.slice(1).filter(station=>!station.pass)
  const state=train.state
  let arrivals=0,boardings=0,closed=0,departures=0,finished=0,peak=0
  train.onEvent=event=>{
    if(event==='miss')throw Error(label+' 越过停车标')
    if(event==='depart')departures++
    if(event==='board')boardings++
    if(event==='shut')closed++
    if(event==='finish')finished++
    if(event==='arrive'){
      assert.equal(train.current.index,stops[arrivals].index,label+' 停靠站有误')
      peak=Math.max(peak,Math.abs(state.error))
      arrivals++
    }
  }
  const limit=180+train.end.distance*.45+stops.length*30
  for(let tick=0;tick<limit*4 && !finished;tick++){
    advance(train,.25)
    if(state.speed>0 && train.doorLocked)throw Error(label+' 车门未关')
  }
  assert(finished===1 && peak<=1.5 && train.last && state.phase==='complete',label)
  assert(Math.abs(state.position-train.end.distance)<.005 && state.speed===0 && !train.doorLocked,label)
  assert([arrivals,departures,boardings,closed].every(value=>value===stops.length),label)
  return {arrivals,peak}
}

const requested=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const counters=()=>({routes:0,express:0,drives:0,arrivals:0,passed:0,meters:0,bridgeMeters:0,coveredDeckMeters:0,
  fragments:0,coordinates:0,rails:0})
const total=counters()
let maxDrift=0,peakError=0
const report=[]

for(const line of lines){
  if(requested.length && !requested.includes(line.id))continue
  const counts=counters()
  for(const back of [false,true]){
    const trip=fullTrip(line.id)
    if(back)[trip.from,trip.to]=[trip.to,trip.from]
    const full=new Track(new Train('T01',trip))
    const reference=Uint8Array.from({length:full.length},(_,i)=>signature(full,i+.5))
    for(let i=0;i<full.stops.length-1;i++){
      const origin=full.stops[i]
      for(let j=i+1;j<full.stops.length;j++){
        const destination=full.stops[j]
        const base:Trip={lineId:line.id,from:origin.index,to:destination.index,skip:[]}
        const skip=full.stops.slice(i+1,j).map(stop=>stop.index)
        const label=[line.id,origin.name,destination.name].join(' ')
        const stopping=new Train('T01',base,true)
        const direct=skip.length?new Train('T02',{...base,skip},true):stopping
        const local=new Track(stopping)
        const express=direct===stopping?local:new Track(direct)
        assert.equal(local.length,destination.distance-origin.distance,label)
        assert.equal(local.length,express.length,label)
        counts.routes++
        counts.meters+=local.length
        counts.passed+=skip.length
        if(skip.length)counts.express++

        let previous=false
        for(let meter=0;meter<local.length;meter++){
          const d=meter+.5
          const expected=reference[origin.distance+meter]
          if(signature(local,d)!==expected || (local!==express && signature(express,d)!==expected)){
            throw Error(label+' '+d+' 米，站间、越站与整线结构不一致')
          }
          counts.rails+=local===express?2:4
          const onBridge=(expected&3)===1
          if(onBridge)counts.bridgeMeters++
          if(onBridge && (expected&16)!==0)counts.coveredDeckMeters++
          if(onBridge && !previous)counts.fragments++
          if(onBridge!==previous || (onBridge && meter%BLOCK===0)){
            for(const other of [false,true]){
              const a=full.frame(origin.distance+d,other)
              const b=express.frame(d,other)
              const drift=Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)
              if(!(drift<.005))throw Error(label+' '+d+' 米，桥面位置变化 '+drift)
              maxDrift=Math.max(maxDrift,drift)
              counts.coordinates++
            }
          }
          previous=onBridge
        }
        for(const train of direct===stopping?[stopping]:[stopping,direct]){
          const {arrivals,peak}=serve(train,label)
          counts.arrivals+=arrivals
          counts.drives++
          peakError=Math.max(peakError,peak)
        }
      }
    }
  }
  assert.equal(counts.routes,line.stations.length*(line.stations.length-1))
  assert.equal(counts.drives,counts.routes+counts.express)
  assert.equal(counts.arrivals,counts.drives+counts.passed)
  report.push({id:line.id,...counts})
  for(const key of Object.keys(total) as (keyof typeof total)[])total[key]+=counts[key]
  console.log(line.id,counts.routes,'个起终点组合，含',counts.express,'个直达对照，停站',counts.arrivals,'次')
}
assert(report.length)
const summary={...total,maxDrift,peakError}
if(!requested.length){
  assert.deepEqual([total.routes,total.express,total.meters],[20620,19010,314283144])
  if(process.argv.includes('--report')){
    await Bun.write('docs/map-update/custom-drives.json',JSON.stringify({summary,report},null,2)+'\n')
  }
}
console.log(JSON.stringify(summary))
