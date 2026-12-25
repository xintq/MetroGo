#!/usr/bin/env bun
/** 从真实的练习网址进入游戏，验证雨雪提示、正常存档隔离和返回入口。 */
import { strict as assert } from 'node:assert'
import { chromium, type Page } from 'playwright-core'
import { Fleet, SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip } from '../src/game/network.ts'
import type { UpdatePacket } from '../src/game/protocol.ts'

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'

async function checkTouchTargets(page:Page){
  const sizes=[
    [320,568],[360,800],[375,667],[430,932],[568,320],[667,375],[740,360],
    [844,390],[896,414],[768,1024],[1024,768],[1280,720],[1440,900],[390,844],
  ]
  for(const [width,height] of sizes){
    await page.setViewportSize({width,height})
    await page.waitForFunction(w=>document.querySelector<HTMLCanvasElement>('#rain-glass')?.width===w,width)
    const result=await page.evaluate(()=>{
      const notice=document.querySelector<HTMLButtonElement>('#glass-notice button')!
      const box=notice.getBoundingClientRect()
      const line=document.querySelector('.line-screen')!.getBoundingClientRect()
      const name=document.querySelector('.screen-top')!.getBoundingClientRect()
      const stops=document.querySelector('#stop-chain')!.getBoundingClientRect()
      const points=[[.5,.5],[.12,.2],[.88,.8],[.12,.8],[.88,.2]]
      const hits=points.filter(([u,v])=>{
        const el=document.elementFromPoint(box.x+box.width*u,box.y+box.height*v)
        return el?.closest('button')===notice
      })
      return {
        height:box.height,font:parseFloat(getComputedStyle(notice).fontSize),
        withinScreen:box.left>=line.left && box.right<=line.right && box.top>=name.bottom-.5 && box.bottom<=stops.top+.5,
        clickable:hits.length===points.length,
      }
    })
    const label=width+'×'+height+' '+JSON.stringify(result)
    assert(result.height>=28 && result.font>=13,label)
    assert(result.withinScreen && result.clickable,label)
  }
  console.log('触屏雨刮提示',sizes.length,'组尺寸，文字、可点区域及站名边界通过')
}

const client=await chromium.launch({channel:'chrome',headless:true})
const failures:string[]=[]
try{
  for(const [weather,season,sky,message] of [['rain','夏季','下雨','积水'],['snow','冬季','下雪','积雪']] as const){
    const touch=weather==='snow'
    const viewport=touch?{width:390,height:844}:{width:1440,height:900}
    const page=await client.newPage({viewport,hasTouch:touch,isMobile:touch,deviceScaleFactor:touch?3:1})
    const original=new Fleet()
    original.assign(fullTrip('sy1'))
    original.options.sound=false
    original.options.wipers='on'
    const save=original.serialize()
    const history:number[]=[]
    page.on('pageerror',err=>failures.push(err.message))
    page.on('response',resp=>{if(resp.status()>=400)failures.push(resp.url())})
    page.on('console',message=>{if(message.type()==='error')failures.push(message.text())})
    page.on('websocket',socket=>{
      if(!socket.url().endsWith('/simulation'))return
      socket.on('framereceived',frame=>{
        const packet=JSON.parse(String(frame.payload)) as UpdatePacket
        if(!packet.activeId.startsWith('DL12'))return
        const current=packet.trains.find(t=>t.id===packet.activeId)!
        history.push(current.position)
        if(!current.auto || packet.trains.length!==1)failures.push('练习应为单车自动驾驶')
      })
    })
    await page.addInitScript(([key,data])=>{
      if(!localStorage.getItem(key))localStorage.setItem(key,data)
    },[SAVE_KEY,save])
    const readSave=()=>page.evaluate(k=>localStorage.getItem(k),SAVE_KEY)
    const pause=page.locator('[data-action="pause"]')
    const practiceURL=new URL('?practice='+weather,endpoint).href
    let checkpoint=save
    if(touch){
      await page.goto(endpoint,{waitUntil:'domcontentloaded',timeout:45000})
      await page.waitForSelector('#game[data-rendered]')
      await pause.tap()
      await page.locator('#panel .pause-links [data-nav="help"]').tap()
      await page.locator('#panel a[href="/?practice=snow"]').tap()
      await page.waitForURL(practiceURL)
      // 从普通游戏进入练习时，原页面会先保存刚刚走过的行程。
      const resumed=await readSave()
      assert(resumed && Fleet.restore(resumed).activeId===original.activeId)
      checkpoint=resumed
    }else{
      await page.goto(practiceURL,{waitUntil:'domcontentloaded',timeout:45000})
    }
    await page.waitForSelector('#game[data-rendered][data-practice="'+weather+'"]')
    const text=(id:string)=>page.locator('#'+id).textContent()
    assert.equal(await text('season-name'),season)
    assert.equal(await text('weather-name'),sky)
    assert.equal(await text('wiper-mode'),'关闭')
    assert((await text('next-name'))?.includes('旅顺'))
    const alert=page.locator('#glass-notice')
    await alert.waitFor({state:'visible'})
    assert((await alert.innerText()).includes(message))
    if(touch){
      await checkTouchTargets(page)
      await alert.locator('button').tap()
    }else await page.keyboard.press('r')
    await page.waitForSelector('html.wiping')
    await page.waitForSelector('#glass-notice',{state:'hidden'})
    await page.waitForTimeout(3300)
    assert(history.length>2 && history[0]===21440 && history.at(-1)!>21450,'未从塔河湾之后的露天段开始行驶')
    assert.equal(await readSave(),checkpoint)
    if(touch)await pause.tap()
    else await page.keyboard.press('p')
    await page.waitForSelector('dialog[open]')
    assert.equal(await readSave(),checkpoint,'暂停练习时覆盖了原存档')
    const back=page.locator('#panel a[href="/"]')
    if(touch)await back.tap()
    else await back.click()
    await page.waitForURL(endpoint)
    await page.waitForSelector('#game[data-rendered]:not([data-practice])')
    assert.equal(await text('train-id'),original.activeId)
    assert.equal(await text('wiper-mode'),'常开')
    if(touch){
      await page.locator('.weather-switch').tap()
      await page.locator('#panel [data-nav="help"]').tap()
    }else await page.keyboard.press('Shift+Slash')
    await page.waitForSelector('#panel .practice-links')
    for(const mode of ['rain','snow','liziba','liziba-return']){
      assert.equal(await page.locator(`#panel a[href="/?practice=${mode}"]`).count(),1)
    }
    assert.deepEqual(failures,[])
    console.log(weather,viewport.width+'×'+viewport.height,'练习提示、清扫、Bun 回执、存档隔离、返回原车及指南入口通过')
    await page.context().close()
  }
}finally{
  await client.close()
}
