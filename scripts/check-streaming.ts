#!/usr/bin/env bun
/** 从正式入口测试出洞、街面行车、雨刮练习和李子坝跟车的帧间隔。用 WebSocket 快照定位。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { Fleet, SAVE_KEY } from '../src/game/fleet.ts'
import { fullTrip } from '../src/game/network.ts'
import type { UpdatePacket } from '../src/game/protocol.ts'
import { Track } from '../src/world/track.ts'

type Frames={last:number;ready:number;frames:[number,number][];slow:[number,number][]}
declare global { interface Window { benchmark:Frames } }
const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const failures:string[]=[]
const args=process.argv.slice(2)
const selected=args.filter(value=>!value.startsWith('--'))
const liziba=args.includes('--liziba')
const returnTrip=liziba && args.includes('--return')
const practice=args.includes('--practice') || liziba
const mobile=args.includes('--mobile')
const weather=args.includes('--snow')?'snow':args.includes('--rain')?'rain':'clear'
const camera=liziba?'outside':weather!=='clear' || args.includes('--cab')?'cab':'front'
const rate=practice || args.includes('--one')?1:8
if(liziba){
  assert(weather==='clear' && !selected.length && !args.includes('--cab'),'李子坝测试使用练习入口的默认晴天车外视角')
  selected.push(returnTrip?'cq2-':'cq2+')
}else if(practice){
  assert(weather!=='clear' && !selected.length,'雨刮练习请指定 --rain 或 --snow，无需指定线路')
  selected.push('dl12+')
}
const viewport=mobile?{width:390,height:844}:{width:1280,height:800}
const client=await chromium.launch({channel:'chrome',headless:true})
try {
  for(const name of selected.length?selected:['dl13+','qd8+','sy3-','dl12+','qd11+']){
    const fleet=new Fleet()
    const trip=fullTrip(name.slice(0,-1))
    if(name.endsWith('-'))[trip.from,trip.to]=[trip.to,trip.from]
    fleet.assign(trip)
    const train=fleet.active
    const track=new Track(train)
    let reference=0
    if(!practice){
      while(reference<track.length && track.environment(reference)==='tunnel')reference++
      const start=Math.max(reference-(rate===1?420:1740),0)
      const current=train.stops.reduce((prev,stop,i)=>stop.distance<=start?i:prev,0)
      Object.assign(train.state,{current,position:start,phase:'driving',speed:train.line.speed/3.6,power:4,held:true})
      train.state.auto=true
      fleet.options.rate=rate
      fleet.options.camera=camera
      fleet.setWeather(weather==='snow'?'winter':'summer',weather)
    }
    const page=await client.newPage({viewport,hasTouch:mobile,isMobile:mobile,deviceScaleFactor:mobile?3:1})
    let position=train.state.position
    let activeStop=-1
    page.on('websocket',ws=>{
      if(!ws.url().endsWith('/simulation'))return
      ws.on('framereceived',frame=>{
        const packet=JSON.parse(String(frame.payload)) as UpdatePacket
        const current=packet.trains.find(r=>r.id===packet.activeId)!
        position=current.position
        activeStop=current.current
      })
    })
    page.on('pageerror',e=>failures.push(e.message))
    page.on('console',message=>{if(message.type()==='error')failures.push(message.text())})
    page.on('response',resp=>{if(resp.status()>=400)failures.push(resp.url())})
    await page.addInitScript(([key,data])=>{
      localStorage.setItem(key,data)
      const samples:Frames={last:0,ready:0,frames:[],slow:[]}
      window.benchmark=samples
      const firstFrame=new MutationObserver(()=>{
        if(document.querySelector('#game[data-rendered]')){
          samples.ready=performance.now()
          firstFrame.disconnect()
        }
      })
      firstFrame.observe(document,{subtree:true,attributes:true,attributeFilter:['data-rendered']})
      new PerformanceObserver(accumulated=>{
        for(const entry of accumulated.getEntries())samples.slow.push([Math.round(entry.startTime),Math.round(entry.duration)])
      }).observe({type:'longtask'})
      function tick(time:number){
        if(samples.last>0)samples.frames.push([time,time-samples.last])
        samples.last=time
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    },[SAVE_KEY,fleet.serialize()])
    const mode=returnTrip?'liziba-return':liziba?'liziba':weather
    const entry=practice?new URL('?practice='+mode,site).href:site
    await page.goto(entry,{waitUntil:'domcontentloaded',timeout:45000})
    await page.waitForSelector('#game[data-rendered]')
    if(liziba)await page.waitForSelector(`#game[data-practice="${mode}"][data-view="outside"]`)
    const action=liziba?undefined:page.locator(practice?'#glass-notice button':'[data-action="coach"]')
    await action?.waitFor({state:'visible'})
    if(practice){
      // 练习已在运行。李子坝从车外首帧开始取样，雨雪练习从打开雨刮开始取样。
      const deadline=Date.now()+5000
      while(activeStop<0 && Date.now()<deadline)await page.waitForTimeout(20)
      assert.equal(train.stops[activeStop]?.name,returnTrip?'佛图关':liziba?'牛角沱':'塔河湾')
      assert(!track.sheltered(position))
      reference=Math.round(position)
    }
    const t0=await page.evaluate(()=>performance.now())
    if(mobile)await action?.tap({timeout:5000})
    else await action?.click({timeout:5000})
    const limit=Date.now()+(rate===1?125000:32000)
    while(position<reference+530 && Date.now()<limit){
      await page.waitForTimeout(100)
    }
    await page.waitForTimeout(480)
    const result=await page.evaluate(first=>{
      const all=window.benchmark.frames
      const loaded=performance.getEntriesByType('resource').filter(entry=>entry.name.includes('/world/ortho/'))
      const frames=all.filter(([t])=>t>=first).map(row=>row[1]).sort((a,b)=>a-b)
      const fps=Math.round(1000*frames.length/frames.reduce((sum,n)=>sum+n,0))
      return {ready:Math.round(window.benchmark.ready),initial:Math.round(first),frames:frames.length,fps,p95:Math.round(frames[Math.floor(frames.length*.95)]),
        max:Math.round(frames.at(-1)??0),peak:all.filter(([t,d])=>t>=first && d>70).map(row=>row.map(Math.round)).slice(-8),
        long:window.benchmark.slow.filter(([t])=>t>=first).slice(-8),
        imagery:loaded.length,firstMap:Math.round(loaded[0]?.startTime??0)}
    },t0)
    console.log(name,Math.round(position),reference,JSON.stringify({...result,camera,weather,rate,practice,viewport,mobile}))
    assert.ok(position>=reference+530 && result.imagery>0 && result.ready>0 && result.frames>10)
    if(weather!=='clear'){
      await page.waitForSelector('html.wiping',{timeout:3500})
      assert(await page.locator('#glass-notice').isHidden())
    }
    await page.context().close()
    assert.deepEqual(failures,[])
  }
} finally {
  await client.close()
}
