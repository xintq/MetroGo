#!/usr/bin/env bun
/** 从驾驶指南进入重庆单轨练习，使用 Bun 回传的实际列车位置确认穿楼、停稳及开门。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { Fleet,SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip } from '../src/game/network.ts'
import { practiceFleet } from '../src/game/practice.ts'
import { Track,LIZIBA_SPAN } from '../src/world/track.ts'
import type { UpdatePacket } from '../src/game/protocol.ts'

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const client=await chromium.launch({channel:'chrome',headless:true})

/** 牛角沱出站后从驾驶室看山坡，比较远处楼体的颜色与晴天天空色。只记录样本统计。 */
async function checkHillside(){
  const fleet=new Fleet()
  fleet.assign(fullTrip('cq2'))
  const train=fleet.active
  const current=train.stops.findIndex(s=>s.name==='牛角沱')
  assert(current>=0)
  Object.assign(train.state,{current,phase:'driving',position:4595,speed:14,auto:true,held:true})
  fleet.setWeather('summer','clear')
  Object.assign(fleet.options,{motion:false,sound:false,mapFolded:true,camera:'cab',quality:'high',day:'sun'})
  const page=await client.newPage({viewport:{width:1440,height:922}})
  const errors:string[]=[]
  page.on('pageerror',err=>errors.push(err.message))
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
  page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
  try{
    await page.addInitScript(([key,data])=>localStorage.setItem(key,data),[SAVE_KEY,fleet.serialize()])
    await page.goto(endpoint,{waitUntil:'networkidle',timeout:45000})
    await page.waitForSelector('#game[data-rendered][data-view="cab"]')
    await page.waitForTimeout(3000)
    const result=await page.evaluate(async()=>{
      const canvas=document.querySelector<HTMLCanvasElement>('#world')!
      const gl=canvas.getContext('webgl2')!
      const size=canvas.getBoundingClientRect()
      await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()))
      const sx=gl.drawingBufferWidth/size.width,sy=gl.drawingBufferHeight/size.height
      const width=Math.ceil(111*sx),height=Math.ceil(71*sy)
      const pixels=new Uint8Array(width*height*4)
      gl.readPixels(Math.floor(909*sx),gl.drawingBufferHeight-Math.ceil(315*sy),
        width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      let sky=0,total=0
      for(let i=0;i<pixels.length;i+=4){
        if(Math.abs(pixels[i]-201)+Math.abs(pixels[i+1]-231)+Math.abs(pixels[i+2]-250)<=6)sky++
        total+=pixels[i]+pixels[i+1]+pixels[i+2]
      }
      return {pixels:width*height,sky,brightness:Math.round(total/(3*width*height)),error:gl.getError()}
    })
    console.log('李子坝前方山坡',result)
    assert.deepEqual(errors,[])
    assert.equal(result.error,0)
    assert(result.brightness>35 && result.brightness<207,'山坡画面未加载或曝光异常')
    assert(result.sky<result.pixels*.01,'楼体或地基出现大块天空色')
  }finally{await page.context().close()}
}

try{
  for(const mode of ['liziba','liziba-return'] as const){
    const touch=mode==='liziba-return'
    const viewport=touch?{width:390,height:844}:{width:1366,height:840}
    const page=await client.newPage({viewport,hasTouch:touch})
    const original=new Fleet()
    original.assign(fullTrip('sy2'))
    original.options.sound=false
    original.options.motion=false
    original.setWeather('summer','rain')
    const demo=practiceFleet(mode,original.options)
    const station=demo.active.next
    const building=new Track(demo.active).coveredStation!
    const entry=building.distance-LIZIBA_SPAN.length*.5
    const exit=building.distance+LIZIBA_SPAN.length*.5
    const errors:string[]=[]
    let first=0,position=0,inside=false,arrived=false,opened=false,boarded=false,departed=false
    page.on('pageerror',err=>errors.push(err.message))
    page.on('console',message=>{
      if(message.type()==='error'|| /WebGL: INVALID|Shader Error|CONTEXT_LOST/.test(message.text()))errors.push(message.text())
    })
    page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
    page.on('websocket',socket=>{
      if(!socket.url().endsWith('/simulation'))return
      socket.on('framereceived',frame=>{
        const packet=JSON.parse(String(frame.payload)) as UpdatePacket
        const current=packet.trains.find(t=>t.id===packet.activeId)!
        if(current.id!==demo.activeId)return
        position=current.position
        if(!first)first=position
        if(position>entry && position<exit)inside=true
        if(current.speed>.01 && (current.door>.01 || current.opening))errors.push('运行时开门')
        if(packet.forecast.from!=='clear' || packet.forecast.to!=='clear')errors.push('练习天气异常')
        if(current.phase==='arrived' && Math.abs(position-station.distance)<1.5 && current.speed<.01){
          arrived=true
          opened ||= current.door>.96
          boarded ||= current.boarded
        }
        if(arrived && position>station.distance+3 && current.speed>1)departed=true
      })
    })
    await page.addInitScript(([key,value])=>{
      if(!localStorage.getItem(key))localStorage.setItem(key,value)
    },[SAVE_KEY,original.serialize()])
    const readSave=()=>page.evaluate(k=>localStorage.getItem(k),SAVE_KEY)
    const pause=page.locator('[data-action="pause"]')
    try{
      await page.goto(endpoint,{waitUntil:'domcontentloaded'})
      await page.waitForSelector('#game[data-rendered]')
      if(touch){
        await pause.tap()
        await page.locator('#panel .pause-links [data-nav="help"]').tap()
      }else await page.keyboard.press('Shift+Slash')
      const option=page.locator(`#panel a[href="/?practice=${mode}"]`)
      await option.scrollIntoViewIfNeeded()
      assert(await option.evaluate(node=>{
        const box=node.getBoundingClientRect()
        const surface=node.closest('.practice-links')!
        return box.width>70 && box.height>=36 && surface.scrollWidth<=surface.clientWidth+1 &&
          node.contains(document.elementFromPoint(box.x+box.width*.5,box.y+box.height*.5))
      }),'练习入口被遮挡或溢出屏幕')
      if(touch)await option.tap()
      else await option.click()
      await page.waitForSelector(`#game[data-rendered][data-practice="${mode}"][data-view="outside"]`)
      const saved=await readSave()
      assert(saved && Fleet.restore(saved).activeId===original.activeId)
      assert.equal(await page.locator('#train-id').textContent(),demo.activeId)
      assert((await page.locator('#next-name').textContent())?.includes('李子坝'))
      if(touch)await page.setViewportSize({width:844,height:390})
      await page.keyboard.press('Digit1')
      await page.waitForSelector('#game[data-view="cab"]')
      await page.keyboard.press('t')
      await page.keyboard.press('t')
      const deadline=Date.now()+49000
      while(position<entry-135 && Date.now()<deadline)await page.waitForTimeout(100)
      await page.keyboard.press('Digit3')
      await page.waitForSelector('#game[data-view="outside"]')
      while(!departed && Date.now()<deadline && !errors.length)await page.waitForTimeout(100)
      console.log(mode,{first,position,inside,arrived,opened,boarded,departed})
      assert.deepEqual(errors,[])
      assert.equal(first,demo.active.state.position)
      assert(inside && arrived && opened && boarded && departed)
      assert.equal(await readSave(),saved)
      if(touch)await pause.tap()
      else await page.keyboard.press('p')
      const back=page.locator('#panel a[href="/"]')
      if(touch)await back.tap()
      else await back.click()
      await page.waitForSelector('#game[data-rendered]:not([data-practice])')
      assert.equal(await page.locator('#train-id').textContent(),original.activeId)
      assert.deepEqual(errors,[])
    }finally{
      await page.context().close()
    }
  }
  await checkHillside()
}finally{await client.close()}
console.log('李子坝双向穿楼、到站、开关门、出站以及存档恢复通过')
