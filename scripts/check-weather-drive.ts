#!/usr/bin/env bun
/** 以固定天气连续驶过蔡大岭与黄泥川之间的隧道。前挡和客室先后进洞，车次和天气不重置。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { Fleet, SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip } from '../src/game/network.ts'
import type { UpdatePacket } from '../src/game/protocol.ts'
import { Track } from '../src/world/track.ts'

declare global {
  interface Window { glassCopies:number }
}

const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const client=await chromium.launch({channel:'chrome',headless:true})
try {
  for(const weather of ['rain','snow'] as const){
    const fleet=new Fleet()
    fleet.assign(fullTrip('dl12'))
    const train=fleet.active
    const track=new Track(train)
    assert.equal(train.stops[1].name,'蔡大岭')
    assert.equal(train.stops[2].name,'黄泥川')
    let entrance=train.stops[1].distance
    const destination=train.stops[2].distance
    while(entrance<destination && !track.sheltered(entrance))entrance++
    let exit=entrance
    while(exit<destination && track.sheltered(exit))exit++
    assert(exit-entrance>1200 && exit<destination-360)
    const start=entrance-560
    Object.assign(train.state,{current:1,phase:'driving',position:start,speed:18,held:true,auto:true})
    fleet.setWeather(weather==='rain'?'summer':'winter',weather)
    fleet.options.day=weather==='rain'?'sun':'night'
    fleet.options.rate=4
    fleet.options.sound=false
    const page=await client.newPage({viewport:{width:1280,height:800}})
    const errors:string[]=[]
    page.on('pageerror',err=>errors.push(err.message))
    page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
    page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
    let distance=0
    page.on('websocket',socket=>{
      if(!socket.url().endsWith('/simulation'))return
      socket.on('framereceived',frame=>{
        const packet=JSON.parse(String(frame.payload)) as UpdatePacket
        const active=packet.trains.find(t=>t.id===packet.activeId)!
        distance=active.position
        if(packet.forecast.from!==weather || packet.forecast.to!==weather)errors.push('指定的天气意外切换')
        if(active.speed>0 && (active.opening || active.door>0))errors.push('列车移动时车门未锁闭')
      })
    })
    await page.addInitScript(([key,data])=>{
      localStorage.setItem(key,data)
      window.glassCopies=0
      const prototype=WebGL2RenderingContext.prototype
      const transfer=prototype.copyTexSubImage2D
      prototype.copyTexSubImage2D=function(...args:Parameters<typeof transfer>){
        if(args[6]===this.drawingBufferWidth && args[7]===this.drawingBufferHeight)window.glassCopies++
        return transfer.apply(this,args)
      }
    },[SAVE_KEY,fleet.serialize()])
    async function reach(target:number){
      const limit=Date.now()+32000
      while(distance<target && Date.now()<limit)await page.waitForTimeout(70)
      assert(distance>=target,'未能到达检查点 '+target+'，实际里程 '+distance)
      assert.deepEqual(errors,[])
    }
    const copies=()=>page.evaluate(()=>window.glassCopies)
    const empty=()=>page.evaluate(()=>{
      const glass=document.querySelector<HTMLCanvasElement>('#rain-glass')!
      const ctx=glass.getContext('2d')!
      return ctx.getImageData(0,0,glass.width,glass.height).data.every(value=>value===0)
    })
    const notice=page.locator('#glass-notice')
    await page.goto(site,{waitUntil:'networkidle',timeout:45000})
    await page.waitForSelector('#game[data-rendered]')
    await page.waitForSelector('html.wiping')
    await page.waitForFunction(()=>window.glassCopies>2)
    assert(!(await empty()))
    assert(await notice.isHidden())
    await page.click('[data-action="coach"]')
    await reach(entrance+560)
    await page.waitForFunction(()=>!document.documentElement.classList.contains('wiping'),undefined,{timeout:4200})
    assert(await empty(),'隧道内水迹没有消退')
    assert(await notice.isHidden())
    const dry=await copies()
    await page.waitForTimeout(420)
    assert.equal(await copies(),dry,'前挡干燥后还在拷贝画面')
    await page.keyboard.press('Digit4')
    await page.waitForSelector('#game[data-view="carriage"]')
    await page.waitForTimeout(460)
    assert.equal(await copies(),dry,'地下客窗不应出现新雨雪')
    await reach(exit+225)
    await page.waitForFunction(n=>window.glassCopies>n+2,dry,{timeout:3500})
    assert(await notice.isHidden())
    await page.keyboard.press('Digit1')
    await page.waitForSelector('#game[data-view="cab"]')
    await page.waitForSelector('html.wiping')
    await page.waitForTimeout(370)
    assert(!(await empty()),'出洞后前挡没有重新附着雨雪')
    assert(await notice.isHidden())
    await page.keyboard.press('r')
    await page.keyboard.press('r')
    await notice.waitFor({state:'visible',timeout:8500})
    assert((await notice.innerText()).includes(weather==='rain'?'积水':'积雪'))
    await notice.locator('button').click()
    await page.waitForSelector('html.wiping')
    assert.equal(await page.locator('#wiper-mode').innerText(),'常开')
    assert.deepEqual(errors,[])
    console.log(weather,entrance,'米进洞',exit,'米出洞，雨刮回位、前挡干燥、客窗重新附着、提示恢复和手动开启通过')
    await page.context().close()
  }
} finally {
  await client.close()
}
