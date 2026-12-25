#!/usr/bin/env bun
/** 用真实鼠标和键盘走完手柄九个卡位，核对双臂联动、自动停车、路线小图与浏览器存档。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { Fleet,SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip } from '../src/game/network.ts'
import type { RequestPacket,UpdatePacket } from '../src/game/protocol.ts'

const browser=await chromium.launch({channel:'chrome',headless:true})
const url=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const failures:string[]=[]
try{
  const fleet=new Fleet()
  fleet.assign(fullTrip('dl12'))
  fleet.setWeather('summer','rain')
  Object.assign(fleet.active.state,{phase:'driving',position:21150,current:4,power:0,speed:14,auto:false})
  const page=await browser.newPage({viewport:{width:1440,height:900}})
  page.setDefaultTimeout(7500)
  page.on('pageerror',err=>failures.push(err.message))
  page.on('console',m=>{if(m.type()==='error'||/失败|未能载入/.test(m.text()))failures.push(m.text())})
  page.on('response',resp=>{if(resp.status()>=400)failures.push(resp.url())})
  let saved=fleet.active.state
  const replies:number[]=[]
  page.on('websocket',ws=>{
    if(!ws.url().endsWith('/simulation'))return
    const sent=new Map<number,number>()
    ws.on('framesent',frame=>{
      const request=JSON.parse(String(frame.payload)) as RequestPacket
      if(request.type==='control')sent.set(request.seq,performance.now())
    })
    ws.on('framereceived',frame=>{
      const packet=JSON.parse(String(frame.payload)) as UpdatePacket
      saved=packet.trains.find(t=>t.id===packet.activeId)!
      const start=sent.get(packet.seq)
      if(start!==undefined){
        replies.push(performance.now()-start)
        sent.delete(packet.seq)
      }
    })
  })
  const received=async(level:number,emergency=false)=>{
    const deadline=performance.now()+1500
    while((saved.power!==level || saved.emergency!==emergency) && performance.now()<deadline){
      await page.waitForTimeout(12)
    }
    assert.equal(saved.power,level,'服务端没有确认手柄档位')
    assert.equal(saved.emergency,emergency,'紧急制动状态不符')
  }
  await page.addInitScript(([k,save])=>{
    if(!sessionStorage.getItem('prepared')){
      localStorage.setItem(k,save)
      sessionStorage.setItem('prepared','1')
    }
  },[SAVE_KEY,fleet.serialize()])
  const key=(id:string)=>page.locator(`[data-action="${id}"]`).first()
  await page.goto(url,{waitUntil:'networkidle',timeout:45000})
  const fan=page.locator('.desk #camera-fan')
  assert.equal(await fan.locator('button:visible').count(),7)
  assert.equal(await page.locator('.view :is(.time-controls,#guide,#camera-fan,.topbar)').count(),0)
  assert.equal(await page.locator('.topbar .time-controls button:visible').count(),3)
  assert.equal(await page.locator('.topbar #guide:visible').count(),1)
  assert.equal(await page.locator('.wiper:visible').count(),2)
  await page.waitForSelector('html.wiping')
  const blade=()=>page.evaluate(()=>parseFloat(document.querySelector<HTMLElement>('.trim')!.style.getPropertyValue('--sweep'))||0)
  const movement=[]
  for(let i=0;i<20;i++){movement.push(await blade());await page.waitForTimeout(100)}
  assert.ok(Math.max(...movement)>59 && Math.min(...movement)<5,'自动雨刮未完成有效扫动')
  assert.equal(await page.locator('#wiper-mode').innerText(),'自动')
  await key('wipers').click()
  assert.equal(await page.locator('#wiper-mode').innerText(),'常开')
  await page.keyboard.press('r')
  assert.equal(await page.locator('#wiper-mode').innerText(),'关闭')
  await page.waitForFunction(()=>!document.documentElement.classList.contains('wiping'))
  assert.equal(await blade(),0)
  const map=page.locator('#map-drawing')
  assert.equal(await map.locator('circle.stop').count(),8)
  const marker=map.locator('.marker')
  const first=await marker.getAttribute('transform')
  await page.waitForTimeout(450)
  assert.notEqual(await marker.getAttribute('transform'),first)
  await key('fold-map').click()
  await map.waitFor({state:'hidden'})
  await page.reload({waitUntil:'networkidle',timeout:45000})
  assert.equal(await page.locator('#wiper-mode').innerText(),'关闭')
  assert.ok(await map.isHidden())
  await page.keyboard.press('l')
  await map.waitFor({state:'visible'})
  await page.keyboard.press('r')
  await page.waitForSelector('html.wiping')
  await page.locator('[data-camera="outside"]').click()
  assert.equal(await page.locator('.wiper:visible').count(),0)
  await page.locator('[data-camera="cab"]').click()
  console.log('前窗无固定驾驶按钮，双雨刮、自动/常开/关闭、回位、路线全图、折叠与读档通过')
  for(const [width,height] of [[1440,900],[1280,720],[915,430],[390,844],[320,568],[568,320]]){
    await page.setViewportSize({width,height})
    await page.waitForTimeout(160)
    const input=await page.locator('#power').boundingBox()
    assert(input)
    const tick=async(value:number)=>{
      const box=await page.locator(`.tick[data-level="${value}"]`).boundingBox()
      assert(box)
      const x=input.x+input.width*.63
      return {x,y:box.y+box.height*.5}
    }
    const positions:number[]=[]
    for(const level of [0,1,2,3,4,0,-1,-2,-3,-4,0]){
      const {x,y}=await tick(level)
      await page.mouse.click(x,y)
      await received(level)
      const actual=Number(await page.locator('#power').inputValue())
      positions.push(actual)
      if(actual!==level || saved.power!==level)failures.push(`${width}×${height} 点击档位 ${level} 实际 ${actual} 服务 ${saved.power}`)
    }
    const from=await tick(0),to=await tick(4)
    await page.mouse.move(from.x,from.y)
    await page.mouse.down()
    await page.mouse.move(to.x,to.y,{steps:10})
    await page.mouse.up()
    await received(4)
    await key('coast').click()
    await received(0)
    console.log(width+'×'+height,positions.join(' '),'拖动 P4、回中 N')
  }
  await key('emergency').click()
  await received(-4,true)
  replies.sort((a,b)=>a-b)
  assert(replies.length>=60)
  console.log('主控指令回执',replies.length,'次，中位',Math.round(replies[Math.floor(replies.length*.5)]),'毫秒，P95',Math.round(replies[Math.floor(replies.length*.95)]),'毫秒')
  assert.deepEqual(failures,[])
  console.log('主控手柄与服务端卡位、紧急制动联锁通过')
}finally{
  await browser.close()
}
