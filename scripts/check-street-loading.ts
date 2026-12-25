#!/usr/bin/env bun
/** 选择每条线路靠近最多道路地块的露天位置，核实第一帧及机位切换期间的路面。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {chromium} from 'playwright-core'
import type {Scene} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {lines,type Line} from '../src/game/network'
import type {GeoTile} from '../src/world/street-projection'
import {Track} from '../src/world/track'
import {bridgeNeighbors} from '../src/world/street-stream'
import {applyStreetPlan,type StreetPlan} from '../src/world/road-plan'
import type {Road} from '../src/world/roads'
import {roadBlocks,roadSignatures} from './geo/road_surface/browser'
import {approachChecks} from './geo/road_surface/approaches'

type Snapshot={elapsed:number;missing:string[];view:string;error:number}
interface WatchWindow extends Window {
  __THREE_DEVTOOLS__:EventTarget
  streetFrames:Snapshot[]
}
function observe({key,save,wanted}:{key:string;save:string;wanted:string[]}){
  const host=window as unknown as WatchWindow
  localStorage.setItem(key,save)
  const hook=host.__THREE_DEVTOOLS__=new EventTarget()
  const records:Snapshot[]=host.streetFrames=[]
  const pending=new Set(wanted)
  hook.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const render=scene.onAfterRender
    scene.onAfterRender=function(renderer,scene,camera,...args){
      render.call(this,renderer,scene,camera,...args)
      if(renderer.getRenderTarget() || renderer.domElement.id!=='world')return
      if(!scene.children.some(o=>o.userData.line))return
      for(const name of wanted)pending.add(name)
      const inspect=(node:Scene['children'][number])=>{
        if(!node.visible)return
        if(node.name.startsWith('地形 ')){
          if(node.parent?.children.some(o=>o.name==='沿线实景路网' && o.visible))pending.delete(node.name.slice(3))
          return
        }
        // 路面与地形都是地块的直接子项，不扫描模型内部的顶点和贴图。
        if(!node.name || node.userData.line || node.name==='沿线场景'){
          for(const child of node.children)if(child.children.length || child.name.startsWith('地形 '))inspect(child)
        }
      }
      for(const child of scene.children)if(child.userData.line)inspect(child)
      records.push({elapsed:Math.round(performance.now()),missing:[...pending],view:document.getElementById('game')!.dataset.view??'',error:renderer.getContext().getError()})
    }
  })
}

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const report=process.argv.includes('--report')
const source=await (await fetch(endpoint)).text()
const build=source.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
assert(build)
async function load<T>(name:string){
  const res=await fetch(new URL('/api/'+name+'.gz',endpoint))
  assert(res.ok,name)
  return JSON.parse(gunzipSync(await res.bytes()).toString()) as T
}

async function corner(line:Line){
  const data=await load<{tiles:Record<string,GeoTile>;roads:Road[]}>('scenes/'+line.id)
  const plan=await load<StreetPlan>('paving/'+line.id)
  applyStreetPlan(data.roads,data.tiles,plan)
  const mesh=roadSignatures(data.tiles,data.roads)
  const blocks=roadBlocks(data.tiles,mesh)
  let best=-Infinity
  let chosen:{from:number;to:number;position:number;at:number;wanted:string[]}|undefined
  const fleet=new Fleet()
  for(let from=0;from+1<line.stations.length;from++){
    const to=from+1
    assert(fleet.assign({lineId:line.id,from,to,skip:[]}))
    const track=new Track(fleet.active)
    for(let d=20;d<track.length-8;d+=25){
      if(track.environment(d)==='tunnel' || track.daylight(d)<.91)continue
      const {x,z}=track.frame(d)
      let total=0
      const wanted=[]
      for(const b of blocks){
        const dist=Math.hypot(Math.max(0,b.left-x,x-b.right),Math.max(0,b.top-z,z-b.bottom))
        if(dist>661)continue
        wanted.push(b.name)
        total+=dist
      }
      const score=wanted.length*10000-total
      if(!wanted.length || score<=best)continue
      best=score
      chosen={from,to,position:d,at:Math.round(track.chainage(d)*10)/10,wanted}
    }
  }
  assert(chosen,line.id+' 未找到露天道路')
  const bridges=bridgeNeighbors(data.tiles,data.roads)
  const approaches=[14,28,42].map(step=>approachChecks(line,data.tiles,mesh,bridges,step))
  return {sample:chosen,approaches}
}

const checks=[]
const simulations=[]
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  for(const line of lines){
    if(selected.length && !selected.includes(line.id))continue
    if(line.stations.every(s=>s.type==='tunnel'))continue
    const {sample,approaches}=await corner(line)
    simulations.push(...approaches)
    for(const quality of ['low','high'] as const){
      const fleet=new Fleet()
      const {from,to,position,wanted}=sample
      assert(fleet.assign({lineId:line.id,from,to,skip:[]}))
      fleet.trains=[fleet.active]
      fleet.setWeather('summer','clear')
      Object.assign(fleet.options,{quality,sound:false,motion:false,camera:'front',mapFolded:true})
      Object.assign(fleet.active.state,{position,phase:'driving',speed:0,auto:false,power:0,door:0})
      const page=await browser.newPage({viewport:{width:1080,height:698}})
      const errors:string[]=[]
      page.on('pageerror',e=>errors.push(e.message))
      page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
      page.on('console',m=>{if(m.type()==='error' || /未能载入|图层未载入|Shader Error|CONTEXT_LOST/.test(m.text()))errors.push(m.text())})
      await page.addInitScript(observe,{key:SAVE_KEY,save:fleet.serialize(),wanted})
      await page.goto(endpoint,{waitUntil:'domcontentloaded'})
      await page.waitForSelector('#game[data-rendered]',{timeout:35000})
      assert.equal(await page.locator('script[type="module"][src]').first().getAttribute('src'),build)
      await page.waitForFunction(()=>(window as unknown as WatchWindow).streetFrames.length>=14)
      for(const [key,view] of [['1','cab'],['3','outside'],['2','front']]){
        await page.keyboard.press(key)
        await page.waitForSelector('#game[data-view="'+view+'"]')
        await page.waitForFunction(name=>(window as unknown as WatchWindow).streetFrames.slice(-2).every(r=>r.view===name),view)
      }
      const frames=await page.evaluate(()=>(window as unknown as WatchWindow).streetFrames)
      const first=frames.findIndex(f=>!f.missing.length)
      const late=frames.slice(Math.max(first,0)).filter(f=>f.missing.length).length
      console.log(line.id,quality,sample.at,'地块',wanted.length,'首个完整帧',first+1,'再次缺失',late)
      assert.deepEqual(errors,[])
      assert(!frames.some(f=>f.error))
      assert(first>=0 && late===0,line.id+' 机位切换期间地块消失')
      checks.push({line:line.id,quality,...sample,frames:frames.length,firstComplete:first+1,missingAgain:late,
        firstWaitMs:frames[first].elapsed-frames[0].elapsed})
      await page.context().close()
    }
  }
}finally{await browser.close()}
const results={build,radius:661,views:checks.length,frames:checks.reduce((n,r)=>n+r.frames,0),
  initialMisses:checks.filter(r=>r.firstComplete>1).length,recurrentMisses:checks.reduce((n,r)=>n+r.missingAgain,0)}
console.log(results)
assert.equal(results.initialMisses,0,'首个驾驶画面存在尚未载入的近景路面地块')
if(report){
  assert(!selected.length && checks.length===52)
  await Bun.write('docs/road-network/loading.json',JSON.stringify({...results,checks,simulations},null,2)+'\n')
}
