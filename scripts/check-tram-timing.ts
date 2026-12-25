#!/usr/bin/env bun
/** 固定客流、天气和机位，在单独的 Chrome 页面测量电车首屏与第一次会车。 */
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'
import type {Scene} from 'three'
import {Fleet,SAVE_KEY,type Options} from '../src/game/fleet'
import {practiceFleet,type PracticeMode} from '../src/game/practice'

interface Timing {
  first:number
  last:number
  intervals:number[]
  reflections:number
  firstReflection?:number
}
interface SamplingWindow extends Window {
  __THREE_DEVTOOLS__:EventTarget
  tramTiming:Timing
}

function install([key,save]:string[]){
  localStorage.setItem(key,save)
  performance.setResourceTimingBufferSize(2200)
  const host=window as unknown as SamplingWindow
  const events=new EventTarget()
  host.__THREE_DEVTOOLS__=events
  const data:Timing={first:0,last:0,intervals:[],reflections:0}
  host.tramTiming=data
  events.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const after=scene.onAfterRender
    scene.onAfterRender=function(renderer,...args){
      after.call(this,renderer,...args)
      if(renderer.domElement.id!=='world')return
      const target=renderer.getRenderTarget()
      const now=performance.now()
      // 反射使用同一个 WebGL 上下文。只将绘制到屏幕的场景计作游戏帧。
      if(target){
        if(target.texture.name==='车头实时倒影'){
          data.reflections++
          data.firstReflection??=now
        }
        return
      }
      if(data.last)data.intervals.push(now-data.last)
      else data.first=now
      data.last=now
    }
  })
}

interface Sample {
  mode:PracticeMode
  quality:Options['quality']
  camera:Options['camera']
  day?:Options['day']
  weather?:Options['weather']
  touch?:boolean
  meeting?:boolean
}
const cases:Sample[]=[
  {mode:'tram202',quality:'auto',camera:'outside'},
  {mode:'tram201',quality:'auto',camera:'outside',touch:true},
  {mode:'tram202',quality:'low',camera:'front'},
  {mode:'tram201',quality:'high',camera:'outside',day:'night',weather:'rain'},
  {mode:'tram202',quality:'high',camera:'cab',day:'dusk',weather:'rain'},
  {mode:'tram201',quality:'low',camera:'front',touch:true,weather:'snow'},
  {mode:'shengli',quality:'auto',camera:'front',touch:true,meeting:true},
  {mode:'tram202',quality:'low',camera:'front',meeting:true},
]
const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  for(const sample of cases){
    const {mode,quality,camera,day='sun',weather='clear',touch=false,meeting=false}=sample
    if(!meeting && process.argv.includes('--meeting'))continue
    const fleet=practiceFleet(mode,new Fleet().options)
    Object.assign(fleet.options,{sound:false,quality,camera,day})
    fleet.setWeather(weather==='snow'?'winter':'summer',weather)
    fleet.active.crowdSeed=20261219
    fleet.weatherSeed=492812
    const viewport=touch?{width:390,height:844}:{width:1366,height:856}
    const scale=touch && !meeting ? 3 : 1
    const page=await browser.newPage({viewport,isMobile:touch,hasTouch:touch,deviceScaleFactor:scale})
    const errors:string[]=[]
    try{
      page.on('pageerror',err=>errors.push(err.message))
      page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.status()+' '+resp.url())})
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
      await page.addInitScript(install,[SAVE_KEY,fleet.serialize()])
      await page.goto(site,{waitUntil:'domcontentloaded'})
      await page.waitForSelector('#game[data-rendered][data-view="'+camera+'"]')
      await page.waitForTimeout(meeting?9250:4000)
      const timing=await page.evaluate(()=>{
        const {first,last,intervals,reflections,firstReflection}=(window as unknown as SamplingWindow).tramTiming
        const start=performance.getEntriesByType('resource').find(item=>item.name.includes('/assets/index-') && item.name.endsWith('.js'))
        intervals.sort((a,b)=>a-b)
        const ms=(t:number)=>Math.round(t*10)/10
        const percentile=(fraction:number)=>ms(intervals[Math.floor(intervals.length*fraction)])
        return {
          ready:Math.round(first),loaded:start?Math.round(first-start.startTime):undefined,
          measured:Math.round(last-first),frames:intervals.length,p50:percentile(.5),p95:percentile(.95),
          p99:percentile(.99),peak:ms(intervals.at(-1)??0),over50:intervals.filter(t=>t>50).length,
          // 车外跟随视角在首帧就可能有倒影，等待时间记为零。
          reflections,firstReflection:firstReflection===undefined?undefined:ms(Math.max(0,firstReflection-first)),
        }
      })
      console.log(mode,JSON.stringify({quality,camera,day,weather,viewport,scale,meeting,...timing}))
      assert(timing.frames>10 && timing.measured>3500,'未取得完整的主画面帧')
      if(meeting)assert(timing.reflections>2,'会车时未绘制动态倒影')
      assert.deepEqual(errors,[])
    }finally{await page.context().close()}
  }
}finally{await browser.close()}
