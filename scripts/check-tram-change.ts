#!/usr/bin/env bun
/** 从首页选线，再从调度页接管一辆行驶中的电车。延迟地形响应，核对首次可见场景和模拟时钟。 */
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'
import type {InstancedMesh,MeshPhongMaterial,Scene,ShaderMaterial} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {fullTrip} from '../src/game/network'
import type {UpdatePacket} from '../src/game/protocol'

interface FirstDraw {
  id:string
  begin:number
  delay:number
  cars:number
  streets:number
  paint:number
}
interface Observer extends Window {
  __THREE_DEVTOOLS__:EventTarget
  draws:FirstDraw[]
}

function install([key,save]:string[]){
  localStorage.setItem(key,save)
  const host=window as unknown as Observer
  host.draws=[]
  const events=new EventTarget()
  host.__THREE_DEVTOOLS__=events
  events.addEventListener('observe',event=>{
    const world=(event as CustomEvent<Scene>).detail
    if(!world.isScene)return
    const previous=world.onAfterRender
    world.onAfterRender=function(renderer,scene,camera,...args){
      previous.call(this,renderer,scene,camera,...args)
      const current=host.draws.at(-1)
      if(!current || current.delay || renderer.getRenderTarget() || renderer.domElement.id!=='world')return
      if(document.getElementById('train-id')?.textContent!==current.id)return
      current.delay=Math.round(performance.now()-current.begin)
      world.traverseVisible(node=>{
        const mesh=node as InstancedMesh
        if(mesh.name.startsWith('电车街道 · '))current.cars+=mesh.count
        // 近景沥青与外缘渐隐共用一个网格。数组也有 map 方法，需逐个检查材质的贴图。
        type Finish=ShaderMaterial|MeshPhongMaterial
        const material=mesh.material as Finish|Finish[]|undefined
        if(!material)return
        for(const part of Array.isArray(material)?material:[material]){
          if('uniforms' in part && part.uniforms.groundShade?.value)current.streets++
          if('map' in part && part.name.startsWith('列车实拍 ') && part.map?.image)current.paint++
        }
      })
    }
  })
}

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const browser=await chromium.launch({channel:'chrome',headless:true})
const delay=450
try{
  for(const quality of ['auto','low'] as const){
    const fleet=new Fleet()
    const first=fleet.activeId
    fleet.assign(fullTrip('dl201'),true)
    const train=fleet.active
    const current=train.stops.reduce((index,stop,i)=>stop.distance<=4630?i:index,0)
    train.crowdSeed=20261219
    Object.assign(train.state,{current,position:4630,speed:8.6,phase:'driving',auto:true})
    fleet.activeId=first
    fleet.setWeather('summer','clear')
    Object.assign(fleet.options,{quality,sound:false,motion:false,camera:'outside'})
    const page=await browser.newPage({viewport:{width:1280,height:800}})
    const errors:string[]=[]
    const positions:number[]=[]
    page.on('pageerror',error=>errors.push(error.message))
    page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
    page.on('response',response=>{if(response.status()>=400)errors.push(response.url())})
    page.on('websocket',socket=>{
      if(!socket.url().endsWith('/simulation'))return
      socket.on('framereceived',payload=>{
        const packet=JSON.parse(String(payload.payload)) as UpdatePacket
        if(packet.activeId!==train.state.id)return
        const active=packet.trains.find(item=>item.id===packet.activeId)!
        positions.push(active.position)
      })
    })
    try{
      page.setDefaultTimeout(16000)
      await page.addInitScript(install,[SAVE_KEY,fleet.serialize()])
      await page.route(/\/api\/scenes\/dl20[12]\.gz/,async route=>{
        await new Promise(resolve=>setTimeout(resolve,delay))
        await route.continue()
      })
      await page.goto(endpoint,{waitUntil:'domcontentloaded'})
      await page.waitForSelector('#game[data-rendered]')
      async function change(id:string,button:string){
        await page.evaluate(id=>{
          const host=window as unknown as Observer
          host.draws.push({id,begin:performance.now(),delay:0,cars:0,streets:0,paint:0})
        },id)
        await page.click(button)
        await page.waitForFunction(()=>!!(window as unknown as Observer).draws.at(-1)?.delay)
        const draw=await page.evaluate(()=>(window as unknown as Observer).draws.at(-1)!)
        assert(draw.delay>=delay && draw.cars>10 && draw.streets>0 && draw.paint>0,JSON.stringify(draw))
        return draw
      }
      await page.keyboard.press('m')
      await page.click('button[data-city="dl"]')
      await page.click('button[data-line="dl202"]')
      const selected=await change('DL20201','[data-plan="apply"]')
      await page.keyboard.press('g')
      const takeover=await change(train.state.id,'[data-train="DL20101"] [data-fleet="drive"]')
      const until=Date.now()+5000
      while(positions.length<6 && Date.now()<until)await page.waitForTimeout(45)
      assert(positions.length>=6,'接管后未收到服务端的行程更新')
      assert.equal(positions[1],positions[0],'驾驶员看到新画面前，接管列车已经移动')
      assert(positions.at(-1)!>positions[0],'画面就绪后未恢复运行')
      for(const [key,mode] of ['cab','front','outside','carriage','platform','street','outside'].entries()){
        await page.keyboard.press('Digit'+(key===6?3:key+1))
        await page.waitForSelector('#game[data-rendered][data-view="'+mode+'"]')
        assert.equal(await page.getAttribute('#camera-fan [aria-pressed=true]','data-camera'),mode)
        await page.waitForTimeout(mode==='street'?650:110)
      }
      assert.deepEqual(errors,[])
      console.log(JSON.stringify({quality,delay,selected,takeover,metersDuringSetup:positions[1]-positions[0],views:6}))
    }finally{await page.context().close()}
  }
}finally{await browser.close()}
