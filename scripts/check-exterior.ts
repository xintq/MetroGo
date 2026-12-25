#!/usr/bin/env bun
/** 从游戏指南进入车外观察，跨过完整桥段，逐帧跟踪真实 WebGL 实例并检查返回原行程。 */
import {strict as assert} from 'node:assert'
import type {InstancedMesh,Scene} from 'three'
import {chromium} from 'playwright-core'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {fullTrip} from '../src/game/network'
import {practiceFleet} from '../src/game/practice'
import type {UpdatePacket} from '../src/game/protocol'

interface Car {
  x:number;y:number;z:number;type:string;near:boolean;side:boolean
}
interface Evidence {
  frames:number;checked:number;lost:number;appeared:number;largestMove:number
  sideChecked:number;sideLargestMove:number
}
interface Monitor extends Window {
  __THREE_DEVTOOLS__:EventTarget
  samples:Evidence
  intervals:number[]
}

function install([key,save]:string[]){
  if(!localStorage.getItem(key))localStorage.setItem(key,save)
  const host=window as unknown as Monitor
  const events=new EventTarget()
  host.__THREE_DEVTOOLS__=events
  host.intervals=[]
  const result=host.samples={
    frames:0,checked:0,lost:0,appeared:0,largestMove:0,sideChecked:0,sideLargestMove:0,
  }
  // 同一车道可能有几辆同色车。一次匹配只能使用目标车一次，避免相邻汽车掩盖消失。
  function compare(from:Car[],to:Car[]){
    const matched=new Set<Car>()
    let gaps=0
    for(const car of from){
      if(!car.near)continue
      if(car.side)result.sideChecked++
      else result.checked++
      let closest:Car|undefined
      let distance=5
      for(const other of to){
        if(other.type!==car.type || matched.has(other))continue
        const gap=Math.hypot(other.x-car.x,other.y-car.y,other.z-car.z)
        if(gap<distance){
          closest=other
          distance=gap
        }
      }
      if(!closest){
        gaps++
        continue
      }
      matched.add(closest)
      if(car.side)result.sideLargestMove=Math.max(result.sideLargestMove,distance)
      else result.largestMove=Math.max(result.largestMove,distance)
    }
    return gaps
  }
  events.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const original=scene.onAfterRender
    let previous:Car[]=[]
    let last=0
    scene.onAfterRender=function(renderer,scene,camera,...args){
      original.call(this,renderer,scene,camera,...args)
      if(renderer.domElement.id!=='world' || renderer.getRenderTarget())return
      const current:Car[]=[]
      const now=performance.now()
      scene.traverseVisible(o=>{
        const side=o.name.startsWith('交通 · ')
        if(!side && !o.name.startsWith('电车街道 · '))return
        const mesh=o as InstancedMesh
        const positions=mesh.instanceMatrix.array
        const weight=mesh.geometry.getAttribute('visibility')
        if(!weight)return
        for(let i=0;i<mesh.count;i++){
          const index=i*16
          const x=positions[index+12],y=positions[index+13],z=positions[index+14]
          const squared=(x-camera.position.x)**2+(z-camera.position.z)**2
          const presence=weight.getX(i)
          if(squared>160**2 || presence<=.35)continue
          const color=mesh.instanceColor!
          const type=o.name+color.getX(i)+','+color.getY(i)+','+color.getZ(i)
          // 支路在尽头有渐隐。对照离线检查，追踪已显现九成的支路车辆。
          const threshold=side ? .9 : 1
          current.push({x,y,z,type,side,near:squared<115**2 && presence>=threshold})
        }
      })
      if(last)host.intervals.push(now-last)
      if(last){
        result.frames++
        result.lost+=compare(previous,current)
        result.appeared+=compare(current,previous)
      }
      last=now
      previous=current
    }
  })
}

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  for(const [mode,width,height] of [
    ['tram202',1366,856],['tram201',390,844],['sy9',1280,800],
    ['xinghai',1280,800],['shengli',390,844],
  ] as const){
    if(process.argv.length>2 && !process.argv.includes(mode))continue
    const original=new Fleet()
    original.options.sound=false
    original.assign(fullTrip('qd3'))
    const demo=practiceFleet(mode,original.options)
    const train=demo.active
    let position=0,stopped=false
    const errors:string[]=[]
    const touch=width<480
    const page=await browser.newPage({viewport:{width,height},hasTouch:touch,isMobile:touch})
    try{
      page.on('pageerror',err=>errors.push(err.message))
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
      page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
      page.on('websocket',socket=>{
        if(!socket.url().endsWith('/simulation'))return
        socket.on('framereceived',payload=>{
          const update=JSON.parse(String(payload.payload)) as UpdatePacket
          if(update.activeId!==demo.activeId)return
          const current=update.trains.find(item=>item.id===demo.activeId)!
          position=current.position
          if(!current.auto || update.trains.length!==1)errors.push('练习车队状态异常')
          if(current.door===1 && current.speed===0)stopped=true
        })
      })
      await page.addInitScript(install,[SAVE_KEY,original.serialize()])
      await page.goto(endpoint,{waitUntil:'domcontentloaded'})
      await page.waitForSelector('#game[data-rendered]')
      const pause=page.locator('[data-action="pause"]')
      if(touch){
        await pause.tap()
        await page.locator('#panel .pause-links [data-nav="help"]').tap()
      }else await page.keyboard.press('Shift+Slash')
      const curve=mode==='xinghai' || mode==='shengli'
      const row=page.locator(curve?'.curve-views':'.street-views')
      await row.waitFor()
      const sizes=touch?[[320,568],[360,800],[390,844],[844,390],[390,844]]:[[1024,680],[width,height]]
      for(const [w,h] of sizes){
        await page.setViewportSize({width:w,height:h})
        await row.scrollIntoViewIfNeeded()
        const good=await row.evaluate((el,total)=>{
          const links=[...el.querySelectorAll('a')]
          const root=el.closest('.practice-links')!
          return root.scrollWidth<=root.clientWidth+1 && links.length===total && links.every(link=>{
            const box=link.getBoundingClientRect()
            return box.width>=64 && box.height>=36 && link.scrollWidth<=link.clientWidth+1
          })
        },curve?2:3)
        assert(good,mode+' 观察入口超出窗口 '+w+'×'+h)
      }
      const entry=row.locator('a[href="/?practice='+mode+'"]')
      if(touch)await entry.tap()
      else await entry.click()
      const camera=curve?'front':'outside'
      await page.waitForSelector('#game[data-rendered][data-practice="'+mode+'"][data-view="'+camera+'"]')
      const readSave=()=>page.evaluate(k=>localStorage.getItem(k),SAVE_KEY)
      const saved=await readSave()
      assert(saved && Fleet.restore(saved).activeId===original.activeId)
      assert((await page.locator('#next-name').textContent())?.includes(train.next.name))
      const deadline=Date.now()+50000
      const arrival=mode==='tram201' || mode==='shengli'
      const through=arrival?train.next.distance:mode==='tram202'?1492:mode==='xinghai'?3564:651
      while((position<through || arrival && !stopped) && Date.now()<deadline)await page.waitForTimeout(100)
      const result=await page.evaluate(()=>{
        const {samples,intervals}=window as unknown as Monitor
        intervals.sort((a,b)=>a-b)
        const elapsed=intervals.reduce((sum,n)=>sum+n,0)
        return {...samples,skipped:intervals.length-samples.frames,longFrames:intervals.filter(ms=>ms>=170).length,
          fps:Math.round(1000*intervals.length/elapsed),
          p95:Math.round(intervals[Math.floor(intervals.length*.95)]),
          longest:Math.round(intervals.at(-1)??0)}
      })
      console.log(mode,JSON.stringify({position,stopped,...result}))
      assert(position>=through)
      if(arrival)assert(stopped)
      if(mode!=='sy9'){
        assert(result.frames>120 && result.checked>500)
        assert(result.appeared===0 && result.lost===0 && result.skipped===0)
        if(mode==='tram201' || mode==='tram202')assert(result.sideChecked>0,mode+' 未在支路中找到可跟踪的车辆')
      }
      assert.equal(await readSave(),saved)
      if(touch)await pause.tap()
      else await page.keyboard.press('p')
      const back=page.locator('#panel a[href="/"]')
      if(touch)await back.tap()
      else await back.click()
      await page.waitForSelector('#game[data-rendered]:not([data-practice])')
      assert.equal(await page.locator('#train-id').textContent(),original.activeId)
      assert.deepEqual(errors,[])
    } finally {await page.context().close()}
  }
} finally {await browser.close()}
