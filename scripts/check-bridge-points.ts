#!/usr/bin/env bun
/** 直接读取主画面。用隔离存档把车头对到同一座桥的分界，再从其他站发车核实判断不会翻转。 */
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {fullTrip,type Trip} from '../src/game/network'
import type {UpdatePacket} from '../src/game/protocol'
import {Track} from '../src/world/track'
import {observeBridges,readBridgeFrames} from './observe-bridges'

const origin=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const actual=await (await fetch(origin)).text()
const build=actual.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
assert(build)
const markers:[string,number,number,number[]][]=[
  ['dl3',7,3,[11987.1]],['dl3',5,1,[5417.1,5659.1,3484.1]],
  ['dl13',7,4,[10714.1,12099.6]],['qd11',9,3,[4828.6]],
  ['cq18',12,1,[3580.4]],['cqgb',9,2,[2951.9]],['cqjt',4,1,[2143.9]],
  ['cqbt',5,3,[14369.1,15381.6,15457.1]],['cqbt',4,2,[10906.1,11080.1,12055.1]],
  ['cqbt',3,1,[2294.1,4895.1,5141.6]],
]
const requested=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const headMode=process.argv.includes('--heads')
const browser=await chromium.launch({channel:'chrome',headless:true})

async function snapshot(service:Trip,meter:number,exact:boolean){
  const id=service.lineId
  const fleet=new Fleet()
  assert(fleet.assign(service))
  const train=fleet.active
  const track=new Track(train)
  const d=track.distanceAt(meter)
  assert(d>0 && d<track.length)
  assert.equal(track.chainage(d),meter)
  const kind=track.environment(d)
  if(exact)assert.notEqual(track.environment(d-.001),track.environment(d+.001))
  const upcoming=train.stops.findIndex(stop=>stop.distance>=d)
  const current=upcoming-1
  assert(upcoming>0)
  Object.assign(train.state,{current,position:d,phase:'driving',held:true,speed:0,power:0,auto:false})
  Object.assign(fleet.options,{sound:false,quality:'low',camera:'front'})
  const page=await browser.newPage({viewport:{width:1024,height:690}})
  const errors:string[]=[]
  let received=false
  page.on('pageerror',err=>errors.push(err.message))
  page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
  page.on('websocket',ws=>{
    if(!ws.url().endsWith('/simulation'))return
    ws.on('framereceived',frame=>{
      const packet=JSON.parse(String(frame.payload)) as UpdatePacket
      const model=packet.trains.find(item=>item.id===packet.activeId)
      if(model?.trip.lineId===id && model.trip.from===service.from && model.trip.to===service.to &&
        model.position===d && model.speed===0)received=true
    })
  })
  try{
    await page.addInitScript(observeBridges,id)
    await page.addInitScript(([key,value])=>localStorage.setItem(key,value),[SAVE_KEY,fleet.serialize()])
    await page.goto(origin,{waitUntil:'domcontentloaded'})
    await page.waitForSelector('#game[data-rendered][data-view="front"]')
    await page.waitForFunction(()=>Reflect.get(window,'bridgeFrames').snapshots>=6)
    assert.equal(await page.locator('script[type="module"][src]').first().getAttribute('src'),build)
    const rendered=await page.evaluate(readBridgeFrames)
    assert(received,id+' 服务端未返回对应里程')
    assert.equal(rendered.farthest,d)
    assert.equal(rendered.structure,kind)
    assert.equal(rendered.disconnected,0)
    assert.equal(rendered.hidden,0)
    if(kind==='elevated'){
      assert.equal(rendered.runs.length,1)
      assert(Object.keys(rendered.decks).some(key=>key.startsWith('block:')),id+' 未提交桥面')
    }else assert.equal(rendered.runs.length,0)
    assert.deepEqual(errors,[])
    return {from:service.from,to:service.to,skips:service.skip.length,position:d,
      structure:rendered.structure,frames:rendered.snapshots}
  }finally{await page.context().close()}
}

async function compareMarkers(){
  const rows=[]
  for(const [id,from,to,positions] of markers){
    if(requested.length && !requested.includes(id))continue
    for(const meter of positions){
      const trip=fullTrip(id)
      const reverse={...trip,to:0,from:trip.to}
      const express={lineId:id,from,to,skip:Array.from({length:from-to-1},(_,i)=>from-1-i)}
      const samples=[await snapshot(reverse,meter,true),await snapshot(express,meter,true)]
      assert.equal(samples[0].structure,samples[1].structure)
      rows.push({id,meter,samples})
      console.log(id,meter,samples[0].structure,'整线和自选直达一致')
    }
  }
  assert(rows.length)
  if(!requested.length){
    assert.equal(rows.length,19)
    if(process.argv.includes('--report')){
      await Bun.write('docs/map-update/markers-browser.json',JSON.stringify({build,rows},null,2)+'\n')
    }
  }
  console.log('同一分界处整线和直达对照',rows.length,'处',rows.length*2,'个浏览器场景')
}

interface Head {back:boolean;marked:number;modeled:number}
async function compareHeads(){
  const catalog=await (await fetch(new URL('/api/bridge-guide.json',origin))).json() as {
    lines:{id:string;sections:{heads?:Head[]}[]}[]
  }
  const rows=[]
  for(const {id,sections} of catalog.lines){
    if(requested.length && !requested.includes(id))continue
    for(const [index,section] of sections.entries())for(const head of section.heads??[]){
      const {back,marked,modeled}=head
      const whole=fullTrip(id)
      if(back)[whole.from,whole.to]=[whole.to,whole.from]
      const short={lineId:id,from:back?index+1:index,to:back?index:index+1,skip:[]}
      const samples=[]
      // 逐桥表按整米中点统计。分别在两侧的中点停车，避免行驶速度和帧率掩盖一米的差异。
      for(const meter of [modeled-.5,modeled+.5]){
        const full=await snapshot(whole,meter,false)
        const local=await snapshot(short,meter,false)
        assert.equal(full.structure,local.structure,id+' 桥头换起点后判定不同 '+meter)
        const bridge=marked<modeled?meter>modeled:meter<modeled
        assert.equal(full.structure==='elevated',bridge,id+' 桥头与逐桥表不符 '+meter)
        samples.push({meter,full,local})
      }
      const row={id,index,...head,samples}
      rows.push(row)
      console.log(id,back?'返程':'正向',marked,modeled,'桥头两侧驾驶画面一致')
    }
  }
  assert(rows.length)
  if(!requested.length){
    assert.equal(rows.length,89)
    if(process.argv.includes('--report')){
      await Bun.write('docs/map-update/heads-browser.json',JSON.stringify({build,rows},null,2)+'\n')
    }
  }
  console.log('桥头两侧整线与站间对照',rows.length,'处',rows.length*4,'个浏览器场景')
}

try{
  if(headMode)await compareHeads()
  else await compareMarkers()
}finally{await browser.close()}
