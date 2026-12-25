#!/usr/bin/env bun
/** 从核查页点击每个待核实点，核对实际起点、驶过标记前后的结构和暂存行程。 */
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {practiceFleet} from '../src/game/practice'
import type {RequestPacket,UpdatePacket} from '../src/game/protocol'
import {Track} from '../src/world/track'
import type {BridgeObservation} from './geo/bridge-observations'
import {observeBridges,readBridgeFrames} from './observe-bridges'

const base=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const guide=await (await fetch(new URL('/api/bridge-guide.json',base))).json() as {
  lines:{id:string;sections:{observations?:BridgeObservation[]}[]}[]
}
const entry=await (await fetch(base)).text()
const build=entry.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
assert(build)
const requested=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const original=new Fleet()
original.options.sound=false
original.options.quality='high'
const stored=original.serialize()
const browser=await chromium.launch({channel:'chrome',headless:true})
const records:Awaited<ReturnType<typeof inspect>>[]=[]

function structures(track:Track,first:number,last:number){
  const kinds:string[]=[]
  for(let m=first;m<=last;m+=.25){
    const kind=track.environment(m)
    if(kind!==kinds.at(-1))kinds.push(kind)
  }
  return kinds
}

async function inspect(id:string,from:number,to:number,point:BridgeObservation){
  const back=from>to
  const end=(point.end??point.at+1)-1
  const at=back?end:point.at
  const trip={lineId:id,from,to,skip:[]}
  const href='/?practice=section&line='+id+'&from='+from+'&to='+to+'&inspect='+at
  const plan=practiceFleet('section',original.options,trip,undefined,undefined,undefined,at)
  const track=new Track(plan.active)
  const start=plan.active.state.position
  const target=track.distanceAt(at+.5)
  const exit=track.distanceAt((back?point.at:end)+.5)
  assert.equal(target-start,137,href)
  assert(exit>=target && exit+26<track.length)
  const page=await browser.newPage({viewport:{width:1180,height:768}})
  const errors:string[]=[]
  const positions:number[]=[]
  let joined=false
  page.on('pageerror',err=>errors.push(err.message))
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
  page.on('response',response=>{if(response.status()>=400)errors.push(response.status()+' '+response.url())})
  page.on('websocket',socket=>{
    if(!socket.url().endsWith('/simulation'))return
    socket.on('framesent',frame=>{
      const packet=JSON.parse(String(frame.payload)) as RequestPacket
      if(packet.type!=='join')return
      const {state}=Fleet.restore(packet.saved).active
      joined=state.position===start && state.trip.lineId===id && state.trip.from===from && state.trip.to===to
    })
    socket.on('framereceived',frame=>{
      const packet=JSON.parse(String(frame.payload)) as UpdatePacket
      const train=packet.trains.find(item=>item.id===packet.activeId)
      if(!train || train.trip.lineId!==id || train.trip.from!==from || train.trip.to!==to){
        errors.push('服务端返回了其他行程')
        return
      }
      if(train.speed>0 && (train.opening || train.door>0))errors.push('列车开门行驶')
      positions.push(train.position)
    })
  })
  try{
    await page.addInitScript(observeBridges,id)
    await page.addInitScript(([key,value])=>{
      if(localStorage.getItem(key)===null)localStorage.setItem(key,value)
    },[SAVE_KEY,stored])
    await page.goto(new URL('/world/bridge-audit.html?filter=review',base).href)
    await page.waitForSelector('.drive[href*="&inspect="]')
    assert(await page.locator('#near').isChecked())
    const button=page.locator('.drive[href="'+href+'"]')
    assert.equal(await button.count(),1,href)
    assert((await button.getAttribute('aria-label'))?.includes(point.name))
    await button.click()
    await page.waitForSelector('#game[data-rendered][data-practice="section"][data-view="front"]')
    assert.equal(page.url(),new URL(href,base).href)
    assert.equal(await page.locator('script[type="module"][src]').first().getAttribute('src'),build)
    await page.keyboard.press('t')
    await page.keyboard.press('t')
    assert.equal(await page.locator('#rate').textContent(),'4×')
    await page.waitForFunction(goal=>Reflect.get(window,'bridgeFrames').farthest>=goal,exit+26,{timeout:50000})
    const gpu=await page.evaluate(readBridgeFrames)
    assert(joined,href+' 练习起点不符')
    assert.equal(gpu.disconnected,0)
    assert.equal(gpu.hidden,0)
    assert(gpu.snapshots>0 && positions.length>0)
    assert(positions[0]<target && positions.at(-1)!>exit,href+' 服务端未经过完整标记段')
    assert(gpu.states[0].at<target && gpu.farthest>exit,href+' 主画面未经过完整标记段')
    const states=gpu.states.map(s=>s.kind)
    assert.deepEqual(states,structures(track,start,gpu.farthest),href)
    for(const state of gpu.states)assert.equal(state.kind,track.environment(state.at),href)
    const packets=positions.map(m=>track.environment(m)).filter((kind,i,list)=>!i || kind!==list[i-1])
    assert.deepEqual(packets,structures(track,start,positions.at(-1)!),href)
    if(id==='cq6'){
      assert.deepEqual(states,['tunnel','ground','tunnel'])
      const walls=gpu.decks['walls:cq6']
      assert(walls && walls.draws>0 && walls.first<target && walls.last>=exit-26,href+' 路堑挡墙未送入主画面')
    }
    await page.keyboard.press('p')
    const repeat=page.locator('.practice-links a',{hasText:'再练一次'})
    await repeat.waitFor({state:'visible'})
    assert.equal(await repeat.getAttribute('href'),href)
    assert.equal(await page.evaluate(k=>localStorage.getItem(k),SAVE_KEY),stored)
    assert.deepEqual(errors.slice(0,5),[])
    const row={href,build,start,target,exit,last:gpu.farthest,firstFrame:gpu.states[0].at,
      firstPacket:positions[0],lastPacket:positions.at(-1),frames:gpu.snapshots,snapshots:positions.length,states,packets,
      walls:gpu.decks['walls:'+id]?.draws}
    console.log(id,from,to,point.name,states.join(' → '),row.frames,'帧')
    return row
  }finally{await page.context().close()}
}
try{
  for(const {id,sections} of guide.lines){
    if(requested.length && !requested.includes(id))continue
    for(const [index,section] of sections.entries()){
      for(const point of section.observations??[]){
        if(!point.review)continue
        records.push(await inspect(id,index,index+1,point))
        records.push(await inspect(id,index+1,index,point))
      }
    }
  }
}finally{await browser.close()}
assert(records.length)
if(!requested.length){
  assert.equal(records.length,22)
  assert.equal(new Set(records.map(row=>row.href)).size,22)
  if(process.argv.includes('--report'))await Bun.write('docs/map-update/review-browser.json',JSON.stringify(records,null,2)+'\n')
}
console.log('待核实区间双向试驾通过',records.length,'个入口')
