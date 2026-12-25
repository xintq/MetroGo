#!/usr/bin/env bun
/** 5 号线悦港大道跨溪桥，两端隧道与桥顶相接。逐帧看驾驶室，确认雨雪不会漏到车窗。 */
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import type {UpdatePacket} from '../src/game/protocol'
import {Track} from '../src/world/track'
import {observeBridges,readBridgeFrames} from './observe-bridges'

const origin=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const actual=await (await fetch(origin)).text()
const build=actual.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
assert(build)
const rows=[]
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  for(const back of [false,true])for(const weather of ['rain','snow'] as const){
    const from=back?2:1,to=back?1:2
    const fleet=new Fleet()
    assert(fleet.assign({lineId:'cq5',from,to,skip:[]}))
    const track=new Track(fleet.active)
    const start=track.distanceAt(back?1644.5:1529)
    const end=track.distanceAt(back?1529:1644.5)
    Object.assign(fleet.active.state,{current:0,position:start-102,phase:'driving',speed:13,auto:true})
    Object.assign(fleet.options,{quality:'high',sound:false,camera:'cab',wipers:'auto',rate:2})
    fleet.setWeather(weather==='rain'?'summer':'winter',weather)
    const page=await browser.newPage({viewport:{width:1180,height:768}})
    const errors:string[]=[]
    const states:string[]=[]
    let frames=0,packets=0
    page.on('pageerror',err=>errors.push(err.message))
    page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
    page.on('response',response=>{if(response.status()>=400)errors.push(response.url())})
    page.on('websocket',socket=>{
      if(!socket.url().endsWith('/simulation'))return
      socket.on('framereceived',frame=>{
        const packet=JSON.parse(String(frame.payload)) as UpdatePacket
        const train=packet.trains.find(item=>item.id===packet.activeId)!
        if(packet.forecast.from!==weather || packet.forecast.to!==weather)errors.push('天气变化')
        if(train.trip.lineId!=='cq5' || train.trip.from!==from || train.trip.to!==to)errors.push('区间变化')
        const kind=track.environment(train.position)
        if(states.at(-1)!==kind)states.push(kind)
        if(!track.sheltered(train.position))errors.push('桥面或洞口没有遮挡雨雪')
        packets++
      })
    })
    try{
      await page.addInitScript(observeBridges,'cq5')
      await page.addInitScript(([key,value])=>localStorage.setItem(key,value),[SAVE_KEY,fleet.serialize()])
      await page.goto(origin,{waitUntil:'domcontentloaded'})
      await page.waitForSelector('#game[data-rendered][data-view="cab"]')
      assert.equal(await page.locator('script[type="module"][src]').first().getAttribute('src'),build)
      assert.equal(await page.locator('#wiper-mode').innerText(),'自动')
      const screen=await page.evaluate(async ({start,end})=>{
        const glass=document.querySelector<HTMLCanvasElement>('#rain-glass')!
        const ctx=glass.getContext('2d')!
        const until=performance.now()+36000
        let wet=0,wiping=0,notices=0,seen=0,tests=0
        while(performance.now()<until){
          await new Promise(resolve=>requestAnimationFrame(resolve))
          const gpu=Reflect.get(window,'bridgeFrames')
          if(gpu.farthest>end+55)break
          if(document.documentElement.classList.contains('wiping'))wiping++
          if(!document.getElementById('glass-notice')!.hidden)notices++
          if(gpu.farthest>=start && gpu.farthest<end){
            seen++
            if(seen%9===1){
              tests++
              if(ctx.getImageData(0,0,glass.width,glass.height).data.some(value=>value!==0))wet++
            }
          }
        }
        return {tests,wet,wiping,notices,seen}
      },{start,end})
      const gpu=await page.evaluate(readBridgeFrames)
      const roof=gpu.decks['roof:cq5']
      assert(gpu.farthest>end+55 && packets>0 && screen.tests>0)
      assert.deepEqual(errors.slice(0,5),[])
      assert.deepEqual([gpu.disconnected,gpu.hidden,screen.wet,screen.wiping,screen.notices],[0,0,0,0,0])
      assert.deepEqual(states,['tunnel','elevated','tunnel'])
      assert.deepEqual(gpu.states.map(s=>s.kind),states)
      assert.equal(gpu.runs.length,1)
      assert(roof && roof.draws>0 && roof.first<start+5 && roof.last>=end-25,'跨溪桥顶板未连续显示')
      frames=gpu.runs[0].samples
      assert(frames>0 && screen.seen>0)
      rows.push({from,to,weather,frames,packets,states,roof,screen})
      console.log(from,to,weather,'桥上',frames,'帧，顶板提交',roof.draws,'次，前挡抽查',screen.tests,'次')
    }finally{await page.context().close()}
  }
}finally{await browser.close()}
assert.equal(rows.length,4)
if(process.argv.includes('--report')){
  await Bun.write('docs/map-update/covered-browser.json',JSON.stringify({build,rows},null,2)+'\n')
}
console.log('重庆 5 号线双向有顶高架雨雪试驶通过')
