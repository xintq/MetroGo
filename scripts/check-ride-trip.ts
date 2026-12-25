#!/usr/bin/env bun
/** 直接读取正式页面视频时钟，逐站核对实拍停靠画面和模拟到站事件。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { Fleet, SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip } from '../src/game/network.ts'
import { rideFor } from '../src/game/recordings.ts'
import type { UpdatePacket } from '../src/game/protocol.ts'

const key=process.argv[2]??'sy3+'
const trip=fullTrip(key.slice(0,-1))
if(key.endsWith('-'))[trip.from,trip.to]=[trip.to,trip.from]
const fleet=new Fleet()
fleet.assign(trip)
fleet.setWeather('summer','clear')
fleet.options.camera='film'
fleet.options.rate=process.argv.includes('--fourfold')?4:8
fleet.options.sound=false
const travel=fleet.active
const video=rideFor(travel,fleet.options.season)
assert(video,key+' 没有实拍')
const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const client=await chromium.launch({channel:'chrome',headless:true})
const page=await client.newPage({viewport:{width:1140,height:720}})
const failures:string[]=[]
page.on('pageerror',err=>failures.push(err.message))
page.on('response',resp=>{if(resp.status()>=400)failures.push(resp.url())})
page.on('console',message=>{if(message.type()==='error')failures.push(message.text())})
let arrived=0
let finished=false
let lastPosition=0
let lastChange=Date.now()
const stops=new Map<number,number>()
page.on('websocket',socket=>{
  if(!socket.url().endsWith('/simulation'))return
  socket.on('framereceived',frame=>{
    if(finished)return
    const packet=JSON.parse(String(frame.payload)) as UpdatePacket
    const current=packet.trains.find(t=>t.id===packet.activeId)!
    if(current.position>lastPosition+5){
      lastPosition=current.position
      lastChange=Date.now()
    }
    for(const [id,event] of packet.events){
      if(id!==current.id)continue
      if(event==='arrive'){
        if(current.current!==arrived+1)failures.push('站序异常 '+current.current)
        arrived=current.current
      }
      if(event==='finish')finished=true
    }
  })
})
try{
  await page.addInitScript(([k,save])=>localStorage.setItem(k,save),[SAVE_KEY,fleet.serialize()])
  await page.goto(endpoint,{waitUntil:'networkidle',timeout:45000})
  await page.waitForSelector('#game[data-rendered][data-view="film"] video.visible',{timeout:30000})
  await page.keyboard.press('a')
  let running=0
  while(!finished){
    await page.waitForTimeout(115)
    const station=arrived
    const state=await page.evaluate(()=>{
      const view=document.querySelector('video')!
      return {time:view.currentTime,seeking:view.seeking,paused:view.paused,visible:view.classList.contains('visible'),error:view.error?.message}
    })
    assert(state.visible && !state.error,'画面意外中断 '+JSON.stringify(state))
    if(!state.paused && !state.seeking)running++
    if(station && !stops.has(station) && state.paused && !state.seeking){
      const target=video.clips[station-1][1]-video.offset
      const delta=Math.abs(state.time-target)
      if(delta<.15){
        stops.set(station,delta)
        console.log(station,travel.stops[station].name,state.time.toFixed(2),'秒，误差',delta.toFixed(3),'秒')
      }
    }
    assert(Date.now()-lastChange<65000,'长期没有行驶进度')
    assert.deepEqual(failures,[])
  }
  const missed=travel.stops.slice(1).filter((_,i)=>!stops.has(i+1)).map(s=>s.name)
  assert.deepEqual(missed,[],'以下停车点未捕捉到匹配的实拍画面')
  assert(running>video.clips.length)
  console.log('实拍全程通过',key,'到站',stops.size,'最大时钟偏差',Math.max(...stops.values()).toFixed(3),'秒')
} finally {
  await client.close()
}
