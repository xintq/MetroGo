#!/usr/bin/env bun
/** 以正式网页实际提供的区间为准，逐项核对整线、站间和观察入口的浏览器记录。 */
import {strict as assert} from 'node:assert'
import {byId} from '../src/game/network'
import {Train} from '../src/game/train'
import {BLOCK} from '../src/world/infrastructure'
import {crossings} from '../src/world/river-city'
import {Track} from '../src/world/track'

type Kind='section'|'deck'|'rail'|'river'|'divided'|'overhead'|'review'
interface Item {
  portions:[number,number][]
  returnTrip?:{portions:[number,number][]}
  under:{kind:string;from:number;to:number}[]
  sights?:{kind:string;name:string;at:number}[]
  observations?:{at:number;end?:number;review:boolean}[]
  heads?:{back:boolean;marked:number;modeled:number}[]
}
interface Line {id:string;city:string;title:string;sections:Item[]}
interface Run {
  line:string;direction:string;entry:string;arrivals:number;meters:number;peakError:number
  cover?:{draws:number};walls?:{draws:number}
  deck:{blocks:number;submissions:number}
  rendered:{spans:unknown[];onBridge:number}
}
interface Observed {
  href:string;build?:string;draws?:number|{draws:number}[];frames?:number;samples?:number
  spans?:number;blocks?:number;submissions?:number;meters?:number;error?:number
  snapshots?:number;onBridge?:number;bridgePackets?:number
  firstFrame?:number;firstPacket?:number;lastPacket?:number;start?:number;target?:number;exit?:number;last?:number
  states?:string[];packets?:string[];walls?:number
  cover?:{draws:number}
  crossings?:{start:number;end:number;first:number;last:number;frames:number
    firstPacket:number;lastPacket:number;packets:number}[]
}
function checkReview(row:Observed,farEnd:number){
  const search=new URL(row.href,base).searchParams
  const lineId=search.get('line')!
  const from=Number(search.get('from')),to=Number(search.get('to'))
  const track=new Track(new Train('T01',{lineId,from,to,skip:[]}))
  const target=track.distanceAt(Number(search.get('inspect'))+.5)
  const exit=track.distanceAt(farEnd+.5)
  assert.equal(row.target,target,row.href)
  assert.equal(row.start,target-137,row.href)
  assert.equal(row.exit,exit,row.href)
  assert(row.snapshots!>0 && row.frames!>0 && exit>=target,row.href)
  for(const [first,last,states] of [
    [row.firstFrame,row.last,row.states],[row.firstPacket,row.lastPacket,row.packets],
  ] as const){
    assert(first!==undefined && last!==undefined && first<target && last>exit,row.href)
    const expected:string[]=[]
    for(let d=target-137;d<=last;d+=.25){
      const state=track.environment(d)
      if(state!==expected.at(-1))expected.push(state)
    }
    assert.deepEqual(states,expected,row.href)
  }
  if(lineId==='cq6'){
    assert.deepEqual(row.states,['tunnel','ground','tunnel'])
    assert(row.walls!>0,row.href+' 缺少挡墙绘制记录')
  }
}
// 逐个站间按真实驾驶里程复算。即使误差在合计时相抵，也能定位到单独的入口。
function checkSection(row:Observed,count:number){
  const search=new URL(row.href,base).searchParams
  const lineId=search.get('line')!
  const from=Number(search.get('from')),to=Number(search.get('to'))
  const track=new Track(new Train('T01',{lineId,from,to,skip:[]}))
  assert.equal(row.meters,track.length,row.href)
  if(lineId==='cq5' && Math.min(from,to)===1)assert(row.cover && row.cover.draws>0,row.href)
  assert(Math.abs(row.error!)<=1.5 && row.snapshots!>0 && row.frames!>0,row.href)
  assert(row.crossings && row.crossings.length===count && row.spans===count,row.href)
  const blocks=new Set<number>()
  const ranges:{start:number;end:number}[]=[]
  for(let m=0;m<track.length;m++){
    if(track.environment(m+.5)!=='elevated')continue
    const previous=ranges.at(-1)
    if(previous?.end===m)previous.end++
    else ranges.push({start:m,end:m+1})
    blocks.add(Math.floor(m/BLOCK))
  }
  assert.deepEqual(row.crossings.map(({start,end})=>({start,end})),ranges,row.href)
  let packets=0,frames=0
  for(const span of row.crossings){
    for(const [a,b] of [[span.firstPacket,span.lastPacket],[span.first,span.last]]){
      assert(a<=b && a>=span.start-1 && b<=span.end+1,row.href)
    }
    assert(span.packets>0 && span.frames>0,row.href+' 缺少服务端或画面的桥上采样')
    packets+=span.packets
    frames+=span.frames
  }
  assert.equal(row.bridgePackets,packets,row.href)
  assert.equal(row.onBridge,frames,row.href)
  assert(packets<=row.snapshots! && frames<=row.frames!,row.href)
  assert.equal(row.blocks,blocks.size,row.href)
  assert(row.submissions!>=blocks.size,row.href)
}
const base=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const page=await (await fetch(base)).text()
const build=page.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
assert(build)
const guide=await (await fetch(new URL('/api/bridge-guide.json',base))).json() as {lines:Line[]}
assert.deepEqual(guide,await Bun.file('public/api/bridge-guide.json').json(),'本机游戏与项目内的线路表不同')
const network=await Bun.file('docs/network-audit.json').json() as Run[]
const directory='docs/map-update/'
const expected=new Map<string,Kind>()
const sectionsPerLink=new Map<string,number>()
const reviewEnds=new Map<string,number>()
const tally=()=>({section:0,deck:0,rail:0,river:0,divided:0,overhead:0,review:0})
const full=tally()
const lines=[]
const total={directions:0,arrivals:0,meters:0,spans:0,blocks:0,submissions:0}
assert.equal(network.length,78)
assert.equal(guide.lines.length,Object.keys(byId).length)
for(const {id,city,title,sections} of guide.lines){
  assert.equal(sections.length,byId[id].stations.length-1)
  const pair=network.filter(row=>row.line===id)
  assert.deepEqual(pair.map(row=>row.direction).sort(),['forward','reverse'],id+' 缺少全程试跑记录')
  const runs={directions:pair.length,arrivals:0,meters:0,spans:0,blocks:0,submissions:0}
  for(const trip of pair){
    assert.equal(trip.entry,build,id+' 行车版本不同')
    assert.equal(trip.arrivals,sections.length)
    assert(trip.peakError<=1.5)
    if(id==='cq5')assert(trip.cover && trip.cover.draws>0,'5 号线整线缺少顶盖提交')
    if(id==='cq6')assert(trip.walls && trip.walls.draws>0,'6 号线整线缺少路堑挡墙提交')
    runs.meters+=trip.meters
    runs.arrivals+=trip.arrivals
    runs.spans+=trip.rendered.spans.length
    runs.blocks+=trip.deck.blocks
    runs.submissions+=trip.deck.submissions
  }
  for(const key of Object.keys(total) as (keyof typeof total)[])total[key]+=runs[key]
  const buttons=tally()
  for(const [index,s] of sections.entries())for(const back of [false,true]){
    const from=back?index+1:index,to=back?index:index+1
    const baseLink='/?practice=section&line='+id+'&from='+from+'&to='+to
    const add=(category:Kind,field?:'bridge'|'over'|'under'|'inspect',at?:number)=>{
      const href=baseLink+(field?'&'+field+'='+at:'')
      assert(!expected.has(href),'重复的入口 '+href)
      expected.set(href,category)
      buttons[category]++
      full[category]++
      return href
    }
    add('section')
    const spans=back && s.returnTrip?s.returnTrip.portions:s.portions
    sectionsPerLink.set(baseLink,spans.length)
    for(const [a,b] of spans)add('deck','bridge',back?b-1:a)
    for(const point of s.observations??[]){
      if(!point.review)continue
      const end=(point.end??point.at+1)-1
      const href=add('review','inspect',back?end:point.at)
      reviewEnds.set(href,back?point.at:end)
    }
    for(const p of s.under)add(p.kind==='铁路桥'?'rail':'overhead','under',back?p.to:p.from)
    for(const sight of s.sights??[]){
      if(sight.kind==='跨铁路')add('rail','over',sight.at)
      else if(sight.kind==='分幅高架')add('divided','bridge',sight.at)
      else if(crossings[id]?.some(p=>p.name===sight.name))add('river','bridge',sight.at)
      else add('deck','bridge',sight.at)
    }
  }
  lines.push({id,city,title,runs,buttons})
}
assert.deepEqual([total.directions,total.arrivals,total.meters,total.spans,total.blocks],[78,1610,2864842,343,10141])
assert.deepEqual(full,{section:1610,deck:753,rail:76,river:38,divided:10,overhead:88,review:22})
const links=expected.size
assert.equal(links,2597)
const intervals={meters:0,spans:0,blocks:0,submissions:0,frames:0,snapshots:0,bridgePackets:0,onBridge:0}
for(const category of Object.keys(full) as Kind[]){
  const data=await Bun.file(directory+category+'-browser.json').json()
  const records:Observed[]=category==='deck'?data.report.flatMap((line:{rows:Observed[]})=>line.rows):
    category==='section'?data.results:data
  const version=category==='deck'?data.summary.entry:category==='section'?data.summary.build:undefined
  assert.equal(records.length,full[category])
  for(const row of records){
    assert.equal(expected.get(row.href),category,'遗漏、重复或错分 '+row.href)
    expected.delete(row.href)
    assert.equal(version??row.build,build,row.href+' 页面版本不同')
    assert((row.frames??row.samples??0)>0,row.href+' 没有实际画面')
    if(category==='section'){
      checkSection(row,sectionsPerLink.get(row.href)!)
      for(const field of Object.keys(intervals) as (keyof typeof intervals)[])intervals[field]+=row[field]!
    }else if(category==='review'){
      checkReview(row,reviewEnds.get(row.href)!)
    }else if(Array.isArray(row.draws)){
      assert(row.draws.length && row.draws.every(item=>item.draws>0))
    }else assert(row.draws!>0,row.href+' 未绘制桥体')
  }
}
assert.deepEqual([...expected.keys()],[])
assert.deepEqual([intervals.meters,intervals.spans,intervals.blocks],[total.meters,663,10309])
const markers=await Bun.file(directory+'markers-browser.json').json()
assert.equal(markers.build,build)
assert.equal(markers.rows.length,19)
const marked=new Set<string>()
for(const row of markers.rows){
  const key=row.id+' '+row.meter
  assert(!marked.has(key),key)
  marked.add(key)
  assert.equal(row.samples.length,2,key)
  const [whole,direct]=row.samples
  assert(whole.frames>0 && direct.frames>0 && whole.skips===0 && direct.skips>0,key)
  assert.equal(whole.structure,direct.structure,key)
  for(const sample of row.samples){
    const track=new Track(new Train('T01',{lineId:row.id,from:sample.from,to:sample.to,skip:[]}))
    assert.equal(track.chainage(sample.position),row.meter,key)
    assert.equal(track.environment(sample.position),sample.structure,key)
  }
}
const catalog=await Bun.file(directory+'catalog-browser.json').json()
assert.deepEqual([catalog.lines,catalog.sections,catalog.driveLinks,catalog.reviewLinks,catalog.bridgeRows],[39,805,1610,22,338])
assert.deepEqual([catalog.heads,catalog.shortMeters],[89,106])
const heads=await Bun.file(directory+'heads-browser.json').json()
assert.equal(heads.build,build)
const expectedHeads=guide.lines.flatMap(line=>line.sections.flatMap((section,index)=>
  (section.heads??[]).map(edge=>({id:line.id,index,...edge}))))
assert.equal(heads.rows.length,catalog.heads)
assert.equal(expectedHeads.length,catalog.heads)
let headScenes=0
for(const [i,row] of heads.rows.entries()){
  const {samples,...edge}=row
  assert.deepEqual(edge,expectedHeads[i])
  const {id,index,back,modeled,marked}=expectedHeads[i]
  assert.equal(samples.length,2)
  for(const [k,sample] of samples.entries()){
    const meter=modeled-.5+k
    assert.equal(sample.meter,meter)
    assert.equal(sample.full.structure,sample.local.structure)
    assert.equal(sample.full.structure==='elevated',marked<modeled?meter>modeled:meter<modeled)
    for(const result of [sample.full,sample.local]){
      const {from,to,skips,position,structure,frames}=result
      const ends=result===sample.full?[0,byId[id].stations.length-1]:[index,index+1]
      assert.deepEqual([from,to],back?ends.reverse():ends)
      assert(skips===0 && frames>=6)
      const track=new Track(new Train('T01',{lineId:id,from,to,skip:[]}))
      assert.equal(track.chainage(position),meter)
      assert.equal(track.environment(position),structure)
      headScenes++
    }
  }
}
assert.equal(headScenes,356)
for(const [published,local,size] of [
  ['bridge-sections.csv','sections.csv',catalog.download],['bridge-matches.csv','bridge-matches.csv',catalog.bridgeDownload],
] as const){
  const response=await fetch(new URL('/api/'+published,base))
  assert(response.ok,published)
  const bytes=Buffer.from(await response.bytes())
  assert.equal(bytes.length,size,published)
  assert(bytes.equals(await Bun.file(directory+local).bytes()),published+' 本机与报告不同')
}
const custom=(await Bun.file(directory+'custom-drives.json').json()).summary
assert.deepEqual([custom.routes,custom.express,custom.drives,custom.arrivals,custom.rails,custom.maxDrift,custom.peakError],
  [20620,19010,39630,219006,1251402892,0,0])
const service=(await Bun.file(directory+'section-drives.json').json()).summary
assert.deepEqual([service.runs,service.stops,service.peak,service.drift],[links,2603,0,0])
const covered=await Bun.file(directory+'covered-browser.json').json()
assert.equal(covered.build,build)
const cases=new Set<string>()
for(const row of covered.rows){
  cases.add([row.from,row.to,row.weather].join('/'))
  assert(row.frames>0 && row.packets>0 && row.roof.draws>0 && row.screen.tests>0)
  assert.deepEqual(row.states,['tunnel','elevated','tunnel'])
  assert.deepEqual([row.screen.wet,row.screen.notices,row.screen.wiping],[0,0,0])
}
assert.equal(covered.rows.length,4)
assert.deepEqual([...cases].sort(),['1/2/rain','1/2/snow','2/1/rain','2/1/snow'])
const summary={build,full:total,intervals,buttons:full,links,comparisons:marked.size,headScenes,
  coveredDrives:cases.size,service,custom,catalog}
if(process.argv.includes('--report')){
  await Bun.write(directory+'browser-coverage.json',JSON.stringify({summary,lines},null,2)+'\n')
}
console.log(JSON.stringify(summary))
