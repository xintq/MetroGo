#!/usr/bin/env bun
/** 用隔离存档模拟首帧尚未就绪的浏览器。确认服务器仍接受指令，列车不会在看见画面前驶过制动点。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { Fleet, SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip } from '../src/game/network.ts'
import type { UpdatePacket } from '../src/game/protocol.ts'

declare global {
  interface Window { holdFrames:boolean }
}

const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const client=await chromium.launch({channel:'chrome',headless:true})
try{
  const fleet=new Fleet()
  fleet.assign(fullTrip('dl12'))
  const start=1780
  Object.assign(fleet.active.state,{current:0,phase:'driving',position:start,speed:14,auto:true})
  fleet.setWeather('summer','rain')
  fleet.options.sound=false
  fleet.options.rate=8
  const page=await client.newPage({viewport:{width:1280,height:800}})
  const errors:string[]=[]
  const positions:number[]=[]
  let arrived=false
  page.on('pageerror',err=>errors.push(err.message))
  page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
  page.on('websocket',socket=>{
    if(!socket.url().endsWith('/simulation'))return
    socket.on('framereceived',frame=>{
      const packet=JSON.parse(String(frame.payload)) as UpdatePacket
      const active=packet.trains.find(t=>t.id===packet.activeId)!
      positions.push(active.position)
      if(active.current===1 && active.phase==='arrived')arrived=true
    })
  })
  await page.addInitScript(([key,data])=>{
    localStorage.setItem(key,data)
    // 仅推迟网页第一次绘图。网络、键盘、计时器和物理运算仍按真实时间运行。
    window.holdFrames=true
    const next=window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame=callback=>next(function wait(time){
      if(window.holdFrames)next(wait)
      else callback(time)
    })
  },[SAVE_KEY,fleet.serialize()])
  await page.goto(site,{waitUntil:'networkidle',timeout:45000})
  const waitFor=async(condition:()=>boolean,message:string)=>{
    const limit=Date.now()+15000
    while(!condition() && Date.now()<limit)await page.waitForTimeout(30)
    assert(condition(),message)
  }
  await waitFor(()=>positions.length>0,'首帧前未收到服务器状态')
  assert(await page.locator('#scene-setup').isVisible())
  assert.equal(await page.locator('#game[data-rendered]').count(),0)
  await page.keyboard.press('r')
  assert.equal(await page.locator('#wiper-mode').innerText(),'常开')
  // 直接发出服务器要处理的控制指令，再切回自动驾驶。
  await page.keyboard.press('a')
  await page.keyboard.press('a')
  await waitFor(()=>positions.length>=3,'首帧前服务端未能确认控制指令')
  await page.waitForTimeout(1350)
  assert(positions.every(d=>Math.abs(d-start)<.01),'场景准备时存档中的列车自行移动')
  console.log('首帧前收到',positions.length,'次服务端状态，列车停留在',start,'米')
  await page.evaluate(()=>{window.holdFrames=false})
  await page.waitForSelector('#game[data-rendered]',{timeout:30000})
  assert(await page.locator('#scene-setup').isHidden())
  await waitFor(()=>positions.at(-1)!>start+10,'场景准备好后列车没有继续运行')
  await waitFor(()=>arrived,'蔡大岭停车失败')
  assert.equal(await page.locator('#wiper-mode').innerText(),'常开')
  assert.deepEqual(errors,[])
  console.log('恢复行驶并按站序停靠蔡大岭，雨刮模式保留，浏览器无报错')
}finally{
  await client.close()
}
