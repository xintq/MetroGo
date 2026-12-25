#!/usr/bin/env bun
/** 桥墩随测绘里程定位。对照起点、返程和各站间单独发车时的柱位，
 * 测量普通梁的支承间距。跨江、短桥和电车专用梁分别有独立的实体验证。 */
import {strict as assert} from 'node:assert'
import type {Vector3} from 'three'
import {fullTrip,byId,type Trip} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track,surveyAt} from '../src/world/track'
import {RoadSpace,pierSites,pierPhase,regularPier} from '../src/world/viaduct'
import {crossings,crossingAt} from '../src/world/river-city'
import {dalianCrossings} from '../src/world/short-bridges'
import {crossingScene} from './geo/crossing-space'

type Span=[number,number]
interface Audit {lines:{id:string;spans:Span[];length:number;returnSurvey:{spans:Span[]}}[]}
interface Pier {at:number;head:number;columns:Vector3[];returnRail?:boolean}
const siteKey=(p:Pier)=>Math.round(p.head*100)+':'+(p.returnRail===undefined?'both':p.returnRail?'back':'first')
const audit=await Bun.file('docs/map-update/bridge-audit.json').json() as Audit
const report=[]
const problems:string[]=[]
let checked=0,sections=0
for(const {id,spans,length,returnSurvey} of audit.lines){
  if(!spans.length || byId[id].kind==='tram')continue
  const scene=crossingScene(id)
  const space=new RoadSpace(scene.roads,scene.tiles)
  const mono=byId[id].kind==='monorail'
  const spacing=mono?24:28
  const trip=fullTrip(id)
  const river=crossings[id]??[]
  const unavailable:number[]=[]
  const positions=(selection:Trip,full=false)=>{
    const t=new Track(new Train('T01',selection))
    const start=surveyAt(id,Math.min(selection.from,selection.to))
    const end=surveyAt(id,Math.max(selection.from,selection.to))
    const phase=pierPhase(t,spacing)
    const result:Pier[]=[]
    for(let d=phase-spacing*6;d<t.length+spacing*3;d+=spacing){
      const head=t.chainage(d)
      if(head<start || head>=end || !regularPier(t,d) || crossingAt(t,d))continue
      if(t.coveredStation && Math.abs(t.coveredStation.distance-d)<27)continue
      const sites=pierSites(t,d,space,mono)
      if(t.divided(d)){
        for(const opposite of [false,true]){
          const exists=sites.some(site=>site.returnRail===t.isReturn(opposite))
          assert.equal(exists,t.environment(d,opposite)==='elevated',id+' 分幅支承不符 '+head)
        }
      }
      if(!sites.length){
        if(full)unavailable.push(head)
        continue
      }
      for(const site of sites){
        const at=t.chainage(site.at)
        const columns=site.columns.map(x=>site.frame.local(x+site.center,0))
        result.push({head,at,columns,returnRail:site.returnRail})
      }
    }
    return result.sort((a,b)=>a.head-b.head)
  }
  assert.equal(length,surveyAt(id,trip.to))
  const forward=positions(trip,true)
  const reverse=positions({...trip,from:trip.to,to:0})
  const reference=new Map(forward.map(p=>[siteKey(p),p]))
  assert.equal(reference.size,forward.length)
  let drift=0
  function match(site:Pier,label:string){
    const same=reference.get(siteKey(site))
    const name=label+' '+id+' '+site.head.toFixed(2)
    if(!same || same.columns.length!==site.columns.length){
      problems.push(name+' 支承数不一致')
      return
    }
    // 门式墩和三柱盖梁反向后左右对调，按三维距离一对一匹配。
    const remaining=same.columns.slice()
    for(const point of site.columns){
      remaining.sort((a,b)=>point.distanceTo(a)-point.distanceTo(b))
      const distance=point.distanceTo(remaining.shift()!)
      if(distance>.003)problems.push(name+' 柱位偏差 '+distance.toFixed(3))
      drift=Math.max(drift,distance)
    }
  }
  for(const item of reverse)match(item,'返程')
  if(forward.length!==reverse.length)problems.push(id+' 返程支承总数不同')
  let shortRuns=0
  for(let i=0;i<trip.to;i++){
    for(const [from,to] of [[i,i+1],[i+1,i]]){
      const sample=positions({lineId:id,from,to,skip:[]})
      const start=surveyAt(id,i),end=surveyAt(id,i+1)
      const count=forward.filter(p=>p.head>=start && p.head<end).length
      if(count!==sample.length)problems.push(id+' '+from+'→'+to+' 站间墩数 '+sample.length+' / '+count)
      for(const item of sample)match(item,'站间')
      shortRuns+=sample.length
      sections++
    }
  }
  let longest=0,abutments=0
  const special=[]
  for(const back of [false,true]){
    for(const [start,end] of back?returnSurvey.spans:spans){
      if(id==='dl13' && dalianCrossings.some(span=>span.from===start))continue
      const meters=forward.filter(p=>p.returnRail===undefined || p.returnRail===back)
        .map(p=>p.at).filter(s=>s>=start && s<end)
      if(!back && !meters.length && end-start<=spacing+10)abutments++
      const points=[start,...meters,end]
      for(let i=1;i<points.length;i++){
        const left=points[i-1],right=points[i]
        const cross=river.find(c=>left<c.to && right>c.from)
        if(cross){
          if(cross.from-left>50 || right-cross.to>50)problems.push(cross.name+' 桥头与普通高架支承脱开')
          continue
        }
        if(id==='cq2' && left<5305 && right>5305)continue // 李子坝站楼自身承托
        const gap=right-left
        longest=Math.max(longest,gap)
        if(gap<=spacing*2+5)continue
        // 无法在路口落柱时，buildPiers 的 bridgeJunction 会绘制两根连续纵梁。
        const joint=unavailable.some(s=>s>left && s<right)
        if(!joint || gap>spacing*2+14){
          problems.push(id+' '+left.toFixed(1)+'—'+right.toFixed(1)+' 缺少支承')
        }
        if(!back)special.push([+left.toFixed(1),+right.toFixed(1)])
      }
    }
  }
  checked+=forward.length
  const row={id,piers:forward.length,columns:forward.reduce((n,r)=>n+r.columns.length,0),
    divided:forward.filter(p=>p.returnRail!==undefined).length,
    shortRuns,drift:+drift.toFixed(6),longest:+longest.toFixed(2),abutments,special}
  report.push(row)
  console.log(id,forward.length,reverse.length,shortRuns,row.longest,row.drift)
}
if(problems.length)console.error(problems.length,problems.slice(0,14))
assert.equal(problems.length,0)
assert.equal(report.length,24)
if(process.argv.includes('--report'))await Bun.write('docs/map-update/bridge-spans.json',JSON.stringify(report,null,2)+'\n')
console.log('常规高架墩位',checked,'个，另核对单独试驾方向',sections,'个，正反向一致')
