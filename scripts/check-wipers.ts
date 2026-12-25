#!/usr/bin/env bun
/** 用实际 DOM 变换和车头材质核对雨刮器。只在独立测试页观察，游戏不暴露调试接口。 */
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'
import type {Mesh,Scene,ShaderMaterial} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet.ts'
import {fullSweep,wiperAngles,wiperLayout,wiperRig} from '../src/world/wiper-motion.ts'

interface Blade {x:number;y:number;top:number}
interface Sample {view:string;left:number;right:number;blades?:Blade[]}
interface Scope extends Window {samples:Sample[];__THREE_DEVTOOLS__:EventTarget}
function observe({key,save}:{key:string;save:string}){
  localStorage.setItem(key,save)
  const host=window as unknown as Scope
  host.samples=[]
  const events=host.__THREE_DEVTOOLS__=new EventTarget()
  events.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const render=scene.onAfterRender
    let nose:ShaderMaterial|undefined
    scene.onAfterRender=function(renderer,...args){
      render.call(this,renderer,...args)
      if(renderer.domElement.id!=='world' || renderer.getRenderTarget())return
      const view=document.getElementById('game')!.dataset.view!
      if(view==='cab'){
        const trim=document.querySelector<HTMLElement>('.trim')!
        const angle=(name:string)=>parseFloat(trim.style.getPropertyValue(name))||0
        const blades=Array.from(trim.querySelectorAll<SVGLineElement>('.wiper-rubber'),blade=>{
          const tip=new DOMPoint(blade.x2.baseVal.value,0).matrixTransform(blade.getScreenCTM()!)
          return {x:tip.x,y:tip.y,top:blade.closest('g.wiper-arm')!.parentElement!.getBoundingClientRect().top}
        })
        host.samples.push({view,left:angle('--sweep-left'),right:angle('--sweep'),blades})
      }
      if(view==='outside'){
        if(!nose)scene.traverseVisible(obj=>{
          const material=(obj as Mesh).material as ShaderMaterial|undefined
          if(material?.name==='驾驶室前挡风玻璃' && material.uniforms.exposure.value>=0)nose=material
        })
        if(!nose || nose.uniforms.directView.value<=0)return
        const {x,y}=nose.uniforms.bladeTravel.value
        host.samples.push({view,left:y*90,right:x*90})
      }
    }
  })
}

const browser=await chromium.launch({channel:'chrome',headless:true})
const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
try{
  for(const [width,height] of [[1240,822],[390,844],[844,390],[320,568],[1920,970]]){
    const touch=width<900
    const page=await browser.newPage({viewport:{width,height},isMobile:touch,hasTouch:touch})
    const errors:string[]=[]
    page.on('pageerror',err=>errors.push(err.message))
    page.on('console',message=>{
      if(message.type()==='error' || /Shader Error|WebGL: INVALID/.test(message.text()))errors.push(message.text())
    })
    page.on('response',response=>{if(response.status()>=400)errors.push(response.url())})
    const fleet=new Fleet()
    fleet.options.sound=false
    const save=fleet.serialize()
    await page.addInitScript(observe,{key:SAVE_KEY,save})
    page.setDefaultTimeout(15500)
    await page.goto(new URL('?practice=rain',endpoint).href,{waitUntil:'domcontentloaded'})
    await page.waitForSelector('#game[data-view="cab"][data-rendered]')
    await page.waitForSelector('#glass-notice')
    const glass=(await page.locator('#rain-glass').boundingBox())!
    const pane=wiperLayout(glass.width,glass.height)
    const reset=()=>page.evaluate(()=>{(window as unknown as Scope).samples=[]})
    const samples=()=>page.evaluate(()=>(window as unknown as Scope).samples)
    const rest=async()=>{
      const record=(await samples()).at(-1)!
      assert(record.blades?.length===2 && record.left===0 && record.right===0)
      const distance=glass.y+glass.height-Math.min(...record.blades.map(b=>b.top))
      assert(distance>0 && distance<glass.height*.024+1,'停放时刮片高出下沿 '+distance)
      return +distance.toFixed(2)
    }
    const parked=await rest()
    await reset()
    if(touch)await page.locator('#glass-notice button').tap()
    else await page.keyboard.press('r')
    await page.waitForFunction(()=>((window as unknown as Scope).samples.at(-1)?.right??0)>86)
    await page.waitForFunction(()=>((window as unknown as Scope).samples.at(-1)?.right??90)<4)
    const cycle=await samples()
    let drift=0
    const {units,pivotX,pivotY,tip,rise}=wiperRig
    for(const frame of cycle){
      assert.equal(frame.blades?.length,2)
      for(const [side,measured] of frame.blades!.entries()){
        const rad=(side===0?frame.left:frame.right)*Math.PI/180
        const x=glass.x+glass.width*.5+(side===0?-1:1)*pane*(pivotX+tip*Math.cos(rad)-rise*Math.sin(rad))/units
        const y=glass.y+glass.height*(1-(pivotY+tip*Math.sin(rad)+rise*Math.cos(rad))/units)
        drift=Math.max(drift,Math.hypot(measured.x-x,measured.y-y))
      }
    }
    assert(drift<1.6,'刮片与清扫轨迹偏差 '+drift)
    await reset()
    await page.waitForFunction(()=>{
      const latest=(window as unknown as Scope).samples.at(-1)
      return latest && latest.right>18 && latest.right<58
    })
    await page.keyboard.press('Digit3')
    await page.waitForSelector('#game[data-view="outside"]')
    await page.waitForFunction(()=>(window as unknown as Scope).samples.some(s=>s.view==='outside' && s.right>80))
    await page.waitForFunction(()=>{
      const latest=(window as unknown as Scope).samples.at(-1)
      return latest?.view==='outside' && latest.right>20 && latest.right<58
    })
    await page.keyboard.press('Digit1')
    await page.waitForSelector('#game[data-view="cab"]')
    await page.waitForFunction(()=>(window as unknown as Scope).samples.at(-1)?.view==='cab')
    const sequence=await samples()
    const exterior=sequence.filter(s=>s.view==='outside')
    assert(exterior.some(s=>s.right>s.left+2),'车头左窗应跟随司机右手侧的先行刮片')
    let changes=0
    for(const [index,sample] of sequence.entries()){
      const turn=Math.asin(Math.sqrt(sample.right/fullSweep))/Math.PI
      assert(Math.abs(wiperAngles(turn).left-sample.left)<.07,JSON.stringify(sample))
      const previous=sequence[index-1]
      if(previous && sample.view!==previous.view){
        assert(Math.abs(previous.right-sample.right)<18,'切换视角时行程突变')
        changes++
      }
    }
    assert.equal(changes,2)
    // 黄色提示直接进入常开。键盘从关闭先切到自动，需要再按一次。
    if(!touch)await page.locator('.wiper-key').click()
    assert.equal(await page.locator('#wiper-mode').innerText(),'常开')
    await page.waitForFunction(()=>((window as unknown as Scope).samples.at(-1)?.right??0)>37)
    await page.keyboard.press('r')
    assert.equal(await page.locator('#wiper-mode').innerText(),'关闭')
    await page.waitForFunction(()=>!document.documentElement.classList.contains('wiping'))
    assert.equal(await rest(),parked)
    assert.equal(await page.evaluate(k=>localStorage.getItem(k),SAVE_KEY),save)
    assert.deepEqual(errors,[])
    console.log(width+'×'+height,JSON.stringify({height:glass.height,parked,drift:+drift.toFixed(3),
      samples:cycle.length,exterior:exterior.length,changes}))
    await page.context().close()
  }
}finally{await browser.close()}
