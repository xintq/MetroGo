#!/usr/bin/env bun
/** 真实浏览器整线验收。隔离存档，接收游戏公开的模拟快照，驱动和播报均由页面自身执行。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { Fleet, SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip, byId } from '../src/game/network.ts'
import type { UpdatePacket } from '../src/game/protocol.ts'
import { Track } from '../src/world/track.ts'
import {observeBridges,readBridgeFrames,type BridgeRun} from './observe-bridges'

const key=process.argv[2]??'dl12'
const city=byId[key]
assert(city)
const fleet=new Fleet()
const trip=fullTrip(key)
if(process.argv.includes('--reverse'))[trip.from,trip.to]=[trip.to,trip.from]
fleet.assign(trip)
fleet.options.rate=process.argv.includes('--double')?2:process.argv.includes('--fourfold')?4:8
const fixedWeather=process.argv.includes('--rain')?'rain':process.argv.includes('--snow')?'snow':undefined
fleet.options.camera=fixedWeather?'cab':process.argv.includes('--outside')?'outside':'front'
fleet.setWeather(fixedWeather==='snow'?'winter':'summer',fixedWeather??'random')
const track=new Track(fleet.active)
const origin=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const browser=await chromium.launch({channel:'chrome',headless:true})
const viewport=process.argv.includes('--compact')?{width:1024,height:690}:{width:1440,height:900}
const page=await browser.newPage({viewport})
const errors:string[]=[]
page.on('pageerror',e=>errors.push(e.message))
page.on('console',m=>{if(['error','warning'].includes(m.type()) && !m.text().includes('ReadPixels'))errors.push(m.text())})
page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+r.url())})
let best=0
let finished=false
let boards=0
let closed=0
let entered=0
let previous=track.environment(0)
// 记录正式 WebSocket 真正送达的高架区间，包含从高架站始发或终到的情况。
// 保留进出桥前后的采样点，复核时可以区分短跨漏采和地图断桥。
const bridgeRuns:BridgeRun[]=[]
let onBridge:BridgeRun|undefined
let lastPosition=0
let maxStep=0
let snapshots=0
let weather=''
const start=performance.now()
let covered=track.sheltered(0)
let lastCoverChange=start
let openSamples=0
let coveredSamples=0
page.on('websocket',ws=>{
  if(!ws.url().endsWith('/simulation'))return
  ws.on('framereceived',frame=>{
    if(finished)return
    const packet=JSON.parse(String(frame.payload)) as UpdatePacket
    const train=packet.trains.find(t=>t.id===packet.activeId)!
    const sky=packet.forecast
    if(train.speed>0 && (train.opening || train.door>0))errors.push('车门联锁失败')
    if(fixedWeather){
      if(sky.from!==fixedWeather || sky.to!==fixedWeather)errors.push('天气意外切换')
      const currentCover=track.sheltered(train.position)
      if(covered!==currentCover){
        covered=currentCover
        lastCoverChange=performance.now()
      }
    }else if(sky.from==='snow' || sky.to==='snow')errors.push('夏季出现雪天')
    const kind=track.environment(train.position)
    snapshots++
    maxStep=Math.max(maxStep,train.position-lastPosition)
    if(kind==='elevated'){
      if(!onBridge){
        onBridge={before:lastPosition,first:train.position,last:train.position,after:train.position,samples:0}
        bridgeRuns.push(onBridge)
      }
      onBridge.samples++
      onBridge.last=train.position
      onBridge.after=train.position
    }else if(onBridge){
      onBridge.after=train.position
      onBridge=undefined
    }
    lastPosition=train.position
    if((kind==='tunnel')!==(previous==='tunnel')){
      console.log('洞口',Math.round(train.position),'米',kind,'时速',Math.round(train.speed*3.6))
      entered++
    }
    previous=kind
    const climate=sky.blend<.5?sky.from:sky.to
    if(climate!==weather) {
      weather=climate
      console.log('天气',weather,'里程',Math.round(train.position))
    }
    best=Math.max(train.position,best)
    for(const [id,event] of packet.events){
      if(id!==train.id)continue
      if(event==='board')boards++
      if(event==='shut')closed++
      if(event==='arrive')console.log('停站',fleet.active.stops[train.current].name,'误差',train.error)
      if(event==='finish')finished=true
    }
  })
})
try {
  await page.addInitScript(observeBridges,key)
  await page.addInitScript(([k,save])=>{
    localStorage.setItem(k,save)
    const frames:number[]=[]
    Object.assign(window,{measuredFrames:frames})
    let previous=0
    function count(t:number){
      if(previous && t>previous)frames.push(t-previous)
      previous=t
      requestAnimationFrame(count)
    }
    requestAnimationFrame(count)
  },[SAVE_KEY,fleet.serialize()])
  await page.goto(origin,{waitUntil:'networkidle'})
  await page.waitForSelector(`#game[data-rendered][data-view="${fleet.options.camera}"]`)
  const entry=await page.locator('script[type="module"][src]').first().getAttribute('src')
  console.log('网页入口',entry)
  await page.waitForFunction(rate=>document.getElementById('rate')?.textContent===rate+'×',fleet.options.rate)
  console.log('行车倍速',fleet.options.rate)
  await page.keyboard.press('a')
  let marker=0
  let lastProgress=performance.now()
  const maxRuntime=Math.max(540000,track.length*17,track.length*450/city.speed+city.stations.length*6200)
  while(!finished && performance.now()-start<maxRuntime*8/fleet.options.rate){
    await page.waitForTimeout(500)
    if(performance.now()-lastProgress>(fleet.options.rate===2?160000:80000))throw Error('长时间没有通过下一区间')
    if(fixedWeather && !finished && performance.now()-lastCoverChange>3200){
      // 只检查已经稳定的区间，留出刮片回位和进洞后原有水迹消退的时间。
      const coverAt=lastCoverChange
      const status=await page.evaluate(()=>({
        view:document.getElementById('game')?.dataset.view,
        automatic:document.getElementById('wiper-mode')?.textContent==='自动',
        sweeping:document.documentElement.classList.contains('wiping'),
        notice:!document.getElementById('glass-notice')?.hidden,
      }))
      if(!finished && coverAt===lastCoverChange){
        assert(status.view==='cab' && status.automatic && !status.notice,JSON.stringify(status))
        assert.equal(status.sweeping,!covered,Math.round(best)+' 米的自动雨刮状态与所在区间不符')
        if(covered)coveredSamples++
        else openSamples++
      }
    }
    if(best-marker>=2200){
      lastProgress=performance.now()
      const perf=await page.evaluate(()=>{
        const frames=(window as unknown as {measuredFrames:number[]}).measuredFrames.splice(0)
        frames.sort((a,b)=>a-b)
        return {
          fps:Math.round(1000*frames.length/frames.reduce((sum,n)=>sum+n,0)),
          p95:Math.round(frames[Math.floor(.95*frames.length)]),
          max:Math.round(frames.at(-1)??0),
          guide:document.querySelector('#guide')?.textContent,
        }
      })
      console.log(Math.round(best),'米',JSON.stringify(perf))
      marker=best
    }
    if(errors.length)throw Error(errors.slice(0,5).join('\n'))
  }
  assert(finished,'列车未到终点')
  assert.equal(boards,city.stations.length-1)
  assert.equal(closed,boards)
  if(key==='dl12')assert.equal(entered,9)
  if(fixedWeather){
    if(key==='dl12')assert(openSamples>0 && coveredSamples>0)
    console.log('自动雨刮检查',fixedWeather,'露天',openSamples,'遮蔽',coveredSamples)
  }
  assert.deepEqual(errors,[])
  const rendered=await page.evaluate(readBridgeFrames)
  console.log('实景绘制',JSON.stringify(rendered))
  console.log('高架采样',JSON.stringify({snapshots,maxStep,runs:bridgeRuns}))
  if(rendered.snapshots){
    assert.equal(rendered.hidden,0,'存在高架画面被隐藏的帧')
    assert.equal(rendered.disconnected,0,'存在缺少轨道、路网或支撑的帧')
  }
  console.log('全程通过',key,'到站',boards,'隧道进出',entered,'次，耗时',Math.round((performance.now()-start)/1000),'秒')
} finally {
  await browser.close()
}
