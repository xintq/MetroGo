#!/usr/bin/env bun
/** 用桌面、平板、手机两种方向检查驾驶台、扇形视角、线路图与站外浏览。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { Fleet, SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip } from '../src/game/network.ts'

const browser=await chromium.launch({channel:'chrome',headless:true})
const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const sizes=[
  [1440,900],[1280,720],[1024,768],[920,734],[768,1024],
  [430,932],[390,844],[375,667],[360,800],[320,685],[320,568],
  [896,414],[844,390],[740,360],[667,375],[568,320],
]
const problems:string[]=[]
let checks=0
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}})
  page.setDefaultTimeout(5800)
  page.on('pageerror',err=>problems.push(err.message))
  const fleet=new Fleet()
  fleet.assign(fullTrip('dl12'))
  await page.addInitScript(([key,data])=>localStorage.setItem(key,data),[SAVE_KEY,fleet.serialize()])
  await page.goto(site,{waitUntil:'networkidle',timeout:45000})
  const verify=async(tag:string)=>{
    const result=await page.evaluate(()=>{
      const keys=Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-action],button[data-camera]'))
        .filter(el=>el.getBoundingClientRect().width>0)
      const failures:string[]=[]
      const id=(node:HTMLElement|null)=>node?.dataset.action??node?.dataset.camera??node?.id??'其他区域'
      for(const node of keys){
        const r=node.getBoundingClientRect()
        const actual=document.elementFromPoint(r.x+r.width*.5,r.y+r.height*.5)?.closest('button')??null
        if(actual!==node)failures.push(id(node)+' 中心被 '+id(actual)+' 遮住')
        if(r.left<-.51 || r.top<-.51 || r.right>innerWidth+.51 || r.bottom>innerHeight+.51){
          failures.push(id(node)+' 超出视口')
        }
      }
      const guide=document.getElementById('guide')!.getBoundingClientRect()
      const inputs=document.querySelectorAll<HTMLElement>('[data-camera]:not([hidden]),.time-controls')
      for(const node of inputs){
        const r=node.getBoundingClientRect()
        const x=Math.min(r.right,guide.right)-Math.max(r.left,guide.left)
        const y=Math.min(r.bottom,guide.bottom)-Math.max(r.top,guide.top)
        if(x>4 && y>5)failures.push(id(node)+' 与提示重叠 '+Math.round(x)+'×'+Math.round(y))
      }
      if(document.getElementById('game')?.dataset.view==='cab'){
        const card=document.querySelector<HTMLElement>('#departure')!
        const box=card.getBoundingClientRect()
        if(!box.width || box.top<0 || box.right>innerWidth+.5)failures.push('始发介绍不可见')
        const controls=document.querySelectorAll<HTMLElement>('[data-camera]:not([hidden]),#guide,.topbar button')
        for(const control of controls){
          const rect=control.getBoundingClientRect()
          const x=Math.min(rect.right,box.right)-Math.max(rect.left,box.left)
          const y=Math.min(rect.bottom,box.bottom)-Math.max(rect.top,box.top)
          if(x>4 && y>3)failures.push('介绍与 '+id(control)+' 重叠 '+Math.round(x)+'×'+Math.round(y))
        }
      }
      const required=['doors','announce','horn','auto','brake','coast','accelerate','emergency','fleet','settings','routes','pause']
      for(const name of required)if(!keys.some(k=>k.dataset.action===name))failures.push('操作不可见 '+name)
      const modes=keys.filter(k=>k.dataset.camera)
      if(modes.length!==7)failures.push('视角按钮数为 '+modes.length)
      if(document.getElementById('game')?.dataset.view==='street'){
        const title=document.getElementById('street-station')!.getBoundingClientRect()
        if(title.width<32)failures.push('站名显示宽度不足 '+Math.round(title.width))
      }
      return {total:keys.length,failures}
    })
    checks+=result.total
    for(const error of result.failures)problems.push(tag+' '+error)
  }
  for(const mode of ['cab','street']){
    await page.click(`[data-camera="${mode}"]`)
    if(mode==='street'){
      await page.click('[data-action="street-next"]')
      await page.waitForSelector('#street-follow')
    }
    for(const [width,height] of sizes){
      await page.setViewportSize({width,height})
      await page.waitForTimeout(170)
      await verify(`${mode} ${width}×${height}`)
    }
  }
  await page.setViewportSize({width:390,height:844})
  await page.waitForTimeout(300)
  for(const mode of ['front','outside','carriage','platform','film','cab']){
    await page.click(`[data-camera="${mode}"]`)
    await page.waitForSelector(`#game[data-view="${mode}"]`)
  }
  await page.locator('[data-action="routes"]').first().click()
  await page.click('[data-line="dl12"]')
  await page.click('[data-find="4"]')
  await page.click('[data-explore="4"]')
  await page.waitForFunction(()=>document.querySelector('#street-station')?.textContent?.includes('塔河湾'))
  await page.click('#street-along')
  await page.waitForSelector('#neighborhood[data-mode="along"]')
  await page.waitForSelector('#street-status',{state:'hidden'})
  await verify('手机端塔河湾沿线')
  await page.click('#street-along')
  await page.click('#street-follow')
  await page.waitForFunction(()=>document.querySelector('#street-station')?.textContent?.includes('河口'))
  await page.click('[data-camera="cab"]')
  await page.locator('[data-action="settings"]').first().click()
  await page.click('[data-option="season"][data-value="winter"]')
  await page.click('[data-option="weather"][data-value="snow"]')
  await page.click('[data-option="season"][data-value="summer"]')
  assert.equal(await page.locator('[data-value="snow"]').count(),0)
  await page.click('#panel [data-close]')
  console.log('检查屏幕尺寸',sizes.length,'组，操作中心',checks,'次')
  if(problems.length)console.log(problems.join('\n'))
  assert.equal(problems.length,0)
  console.log('驾驶台与手机线路图、站外切换、季节设置通过')
}finally{
  await browser.close()
}
