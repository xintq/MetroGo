#!/usr/bin/env bun
/** 从试驾说明的实际链接开始。核对 Bun 服务器的起始位置、列车经过观察点时的路面和存档。 */
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'
import type {Mesh,Scene} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {selectedSection} from '../src/game/practice'
import type {UpdatePacket} from '../src/game/protocol'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'

interface Draws {frames:number;streets:number;error:number}
interface DriverWindow extends Window {
  __THREE_DEVTOOLS__:EventTarget
  roadViews:Draws
}

function watch([key,save]:[string,string]){
  localStorage.setItem(key,save)
  const host=window as unknown as DriverWindow
  const hook=host.__THREE_DEVTOOLS__=new EventTarget()
  const draws=host.roadViews={frames:0,streets:0,error:0}
  const attached=new WeakSet<Mesh>()
  hook.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const before=scene.onBeforeRender
    scene.onBeforeRender=function(renderer,stage,camera,...args){
      before.call(this,renderer,stage,camera,...args)
      if(renderer.getRenderTarget() || !stage.children.some(o=>o.userData.line))return
      draws.frames++
      if(draws.frames%8!==1)return
      draws.error ||= renderer.getContext().getError()
      stage.traverseVisible(node=>{
        const mesh=node as Mesh
        if(!mesh.isMesh || mesh.name!=='沿线实景路网' || attached.has(mesh))return
        attached.add(mesh)
        const after=mesh.onAfterRender
        mesh.onAfterRender=function(graphics,...rest){
          after.call(this,graphics,...rest)
          if(!graphics.getRenderTarget())draws.streets++
        }
      })
    }
  })
}

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const guide=await Bun.file('docs/road-network/README.md').text()
const links=[...guide.matchAll(/\[([^\]]+)\]\(http:\/\/127\.0\.0\.1:5188\/(\?practice=section&[^)]*&inspect=\d+)\)/g)]
assert(links.length>=8)
const browser=await chromium.launch({channel:'chrome',headless:true})
const builds=new Set<string>()
const checks=[]
try{
  for(const [,title,query] of links){
    const url=new URL(query,endpoint)
    const trip=selectedSection(url.searchParams)
    assert(trip,title)
    const train=new Train('T01',trip)
    const track=new Track(train)
    const at=Number(url.searchParams.get('inspect'))
    const target=track.distanceAt(at+.5)
    const expected=target-(train.line.kind==='tram'?62:137)
    assert(expected>20 && target<track.length,title+' 起点或观察点不在试驾区间')
    const fleet=new Fleet()
    Object.assign(fleet.options,{sound:false,motion:false,quality:'high'})
    fleet.setWeather('summer','clear')
    const save=fleet.serialize()
    const page=await browser.newPage({viewport:{width:1280,height:800}})
    const errors:string[]=[]
    let first:number|undefined
    let position=0
    const resources=new Set<string>()
    page.on('pageerror',error=>errors.push(error.message))
    page.on('response',response=>{
      if(response.status()>=400)errors.push(response.url())
      else resources.add(new URL(response.url()).pathname)
    })
    page.on('console',message=>{
      if(message.type()==='error' || /未能载入|图层未载入|Shader Error|CONTEXT_LOST/.test(message.text()))errors.push(message.text())
    })
    page.on('websocket',socket=>{
      if(!socket.url().endsWith('/simulation'))return
      socket.on('framereceived',frame=>{
        const packet=JSON.parse(String(frame.payload)) as UpdatePacket
        const active=packet.trains.find(row=>row.id===packet.activeId)
        if(!active)return
        if(active.trip.lineId!==trip.lineId || active.trip.from!==trip.from || active.trip.to!==trip.to){
          errors.push(title+' 车次不符')
        }
        first??=active.position
        position=active.position
      })
    })
    try{
      await page.addInitScript(watch,[SAVE_KEY,save] as [string,string])
      await page.goto(url.href,{waitUntil:'domcontentloaded'})
      await page.waitForSelector('#game[data-rendered][data-view=front]',{timeout:40000})
      const build=await page.locator('script[type="module"][src]').first().getAttribute('src')
      assert(build)
      builds.add(build)
      assert(first!==undefined && Math.abs(first-expected)<.5,title+' 未在指定路口前起步')
      await page.keyboard.press('3')
      await page.waitForSelector('#game[data-view=outside]')
      await page.keyboard.press('t')
      await page.keyboard.press('t')
      const deadline=Date.now()+25000
      while(position<target && !errors.length && Date.now()<deadline)await page.waitForTimeout(100)
      assert.deepEqual(errors,[])
      assert(position>=target,title+' 没有经过观察点')
      assert(resources.has('/api/paving/'+trip.lineId+'.gz') && resources.has('/api/scenes/'+trip.lineId+'.gz'))
      const draws=await page.evaluate(()=>(window as unknown as DriverWindow).roadViews)
      assert(draws.frames>0 && draws.streets>0 && draws.error===0,title+' 未实际绘制道路')
      assert.equal(await page.evaluate(k=>localStorage.getItem(k),SAVE_KEY),save)
      const result={title,query,at,start:+track.chainage(first).toFixed(1),...draws}
      console.log(JSON.stringify(result))
      checks.push(result)
    }finally{
      await page.context().close()
    }
  }
}finally{
  await browser.close()
}
assert.equal(builds.size,1)
if(process.argv.includes('--report')){
  await Bun.write('docs/road-network/links.json',JSON.stringify({build:[...builds][0],checks},null,2)+'\n')
}
