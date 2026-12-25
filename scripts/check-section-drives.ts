#!/usr/bin/env bun
/** 逐站单独发车与整线经过时应看到同一套高架。每个观察入口都用服务端的行车逻辑开到终点。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {Fleet} from '../src/game/fleet'
import {fullTrip,lines} from '../src/game/network'
import {Train,advance} from '../src/game/train'
import {practiceFleet} from '../src/game/practice'
import {Track,surveyAt} from '../src/world/track'

type Span=[number,number]
interface Section {
  start:number
  end:number
  portions:Span[]
  returnTrip?:{portions:Span[]}
  under:{from:number;to:number}[]
  sights?:{kind:string;at:number}[]
  observations?:{at:number;end?:number;review:boolean}[]
}
interface Catalog {lines:{id:string;sections:Section[]}[]}
const folder=process.env.METRO_DIR??'public/api'
const guide=await Bun.file(join(folder,'bridge-guide.json')).json() as Catalog
const original=new Fleet()
const before=original.serialize()
const report=[]
const counters=()=>({sections:0,portions:0,under:0,over:0,landmarks:0,review:0,
  checks:0,runs:0,stops:0,upstreamStarts:0,atPlatform:0})
const total=counters()
let peak=0,drift=0,maximumSpeed=0
for(const line of lines){
  const sections=guide.lines.find(l=>l.id===line.id)!.sections
  assert.equal(sections.length,line.stations.length-1)
  for(const back of [false,true]){
    const trip=fullTrip(line.id)
    if(back)[trip.from,trip.to]=[trip.to,trip.from]
    const full=new Track(new Train('T01',trip))
    const counts=counters()
    const drive=(i:number,bridge?:number,under?:number,over?:number,inspect?:number)=>{
      const route={lineId:line.id,from:back?i+1:i,to:back?i:i+1,skip:[]}
      const fleet=practiceFleet('section',original.options,route,bridge,under,over,inspect)
      const train=fleet.active
      const state=train.state
      const track=new Track(train)
      const marker=bridge??under??over??inspect
      const description=[line.id,route.from,route.to,marker].join(' ')
      assert.equal(state.trip.to,route.to)
      assert.equal(fleet.options.camera,bridge!==undefined || over!==undefined?'outside':'front',description)
      if(route.from!==state.trip.from){
        assert(under!==undefined || over!==undefined,description)
        counts.upstreamStarts++
      }
      let target=0
      if(marker!==undefined){
        target=track.distanceAt(marker+.5)
        if(inspect!==undefined){
          assert(target>=137 && Math.abs(state.position-target+137)<.001,description+' 应从标记前发车')
          assert.equal(track.environment(target),full.environment(full.distanceAt(marker+.5)),description)
        }else if(under!==undefined)assert.notEqual(track.environment(target),'tunnel',description)
        else assert.equal(track.environment(target),'elevated',description)
        if(target<0)counts.atPlatform++
        assert(target>=state.position-track.trainLength*.5-.1 && target<track.length,description)
      }
      const stops:number[]=[]
      let boarded=0,shut=0
      train.onEvent=event=>{
        if(event==='miss')throw Error(description+' 越过停车标')
        if(event==='arrive'){
          stops.push(train.current.index)
          peak=Math.max(peak,Math.abs(state.error))
        }
        if(event==='board')boarded++
        if(event==='shut')shut++
      }
      const limit=180+track.length*.45
      let passed=state.position>=target
      for(let tick=0;tick<limit*4 && state.phase!=='complete';tick++){
        advance(train,.25,fleet.options.assist)
        if(state.speed>0 && (state.opening || state.door>0))throw Error(description+' 行车门未关')
        if(state.position>=target)passed=true
        maximumSpeed=Math.max(maximumSpeed,state.speed)
      }
      assert.equal(state.phase,'complete',description)
      assert(passed && state.door===0 && state.speed===0,description)
      assert.deepEqual(stops,train.stops.slice(1).map(s=>s.index),description)
      assert.equal(boarded,stops.length,description)
      assert.equal(shut,stops.length,description)
      counts.runs++
      counts.stops+=stops.length
      return track
    }

    for(const [i,s] of sections.entries()){
      assert.equal(s.start,surveyAt(line.id,i))
      assert.equal(s.end,surveyAt(line.id,i+1))
      const section=drive(i)
      counts.sections++
      const review=s.observations?.filter(point=>point.review)??[]
      assert(review.length<=1,line.id+' 同一区间标记多处时需要分别列入口')
      for(const row of review){
        const marker=back && row.end!==undefined?row.end-1:row.at
        assert(marker>=s.start && marker<s.end)
        drive(i,undefined,undefined,undefined,marker)
        counts.review++
      }
      for(let m=s.start+.5;m<s.end;m++){
        const a=full.distanceAt(m)
        const b=section.distanceAt(m)
        for(const opposite of [false,true]){
          const kind=full.environment(a,opposite)
          if(section.environment(b,opposite)!==kind)throw Error(line.id+' 站间与整线结构不符 '+m)
          counts.checks++
          if(kind!=='elevated')continue
          const p=full.frame(a,opposite),q=section.frame(b,opposite)
          drift=Math.max(drift,Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z))
          if(drift>.005)throw Error(line.id+' 站间试驾的高架位置改变 '+m+' '+drift)
        }
      }
      for(const [a,b] of back && s.returnTrip?s.returnTrip.portions:s.portions){
        drive(i,back?b-1:a)
        counts.portions++
      }
      for(const p of s.under){
        drive(i,undefined,back?p.to:p.from)
        counts.under++
      }
      for(const {at,kind} of s.sights??[]){
        if(kind==='跨铁路'){
          drive(i,undefined,undefined,at)
          counts.over++
        }else{
          drive(i,at)
          counts.landmarks++
        }
      }
    }
    for(const name of Object.keys(total) as (keyof typeof total)[])total[name]+=counts[name]
    report.push({id:line.id,back,...counts})
    console.log(line.id,back?'返程':'正向',counts.runs,'个试驾入口，停站',counts.stops)
  }
}
assert.equal(original.serialize(),before)
assert.deepEqual([total.sections,total.portions,total.under,total.over,total.landmarks,total.review],[1610,663,136,28,138,22])
assert.deepEqual([total.runs,total.stops],[2597,2603])
assert.equal(total.checks,4*1432376)
assert(peak<=1.5 && maximumSpeed>0)
const summary={...total,peak,drift:+drift.toFixed(7)}
if(process.argv.includes('--report')){
  await Bun.write('docs/map-update/section-drives.json',JSON.stringify({summary,report},null,2)+'\n')
}
console.log(JSON.stringify(summary))
