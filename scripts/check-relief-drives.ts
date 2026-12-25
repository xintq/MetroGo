#!/usr/bin/env bun
/** 从正式页面连续行驶，逐帧检查近景路网，并核实地面、楼基、挡墙与道路实际提交到主画面。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {chromium,type Browser} from 'playwright-core'
import type {Mesh,Scene,ShaderMaterial} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {byId,fullTrip,lines} from '../src/game/network'
import {Train} from '../src/game/train'
import type {UpdatePacket,CarState} from '../src/game/protocol'
import {applyStreetPlan,type StreetPlan} from '../src/world/road-plan'
import type {GeoTile} from '../src/world/street-projection'
import type {Road} from '../src/world/roads'
import {riverBanks} from '../src/world/river-city'
import {bridgeNeighbors} from '../src/world/street-stream'
import {Track} from '../src/world/track'
import {roadDecks} from '../src/world/road-overpasses'
import {roadBlocks,roadSignatures} from './geo/road_surface/browser'
import {expectedFootings} from './geo/station_relief/browser'

interface ViewSamples {
  frames:number
  drawTimes?:number[]
  walls:number
  footings:number
  terrain:number
  streets:number
  outdoorFrames:number
  nearChecks:number
  buildingBlocks:number
  distantBlocks:number
  distantFootings:number
  backdropErrors:number
  slopeFaces:number
  slopeErrors:number
  footingChecks:number
  footingErrors:number
  bridgeChecks:number
  incompleteBridges:number
  duplicates:number
  firstBridgeGap?:{frame:number;from:string;to:string}
  missing:number
  firstMissing?:{frame:number;tile:string;x:number;z:number}
  webgl:number
}

interface TestPage extends Window {
  renderedGround:ViewSamples
  __THREE_DEVTOOLS__:EventTarget
}

interface Blocks {
  roads:ReturnType<typeof roadBlocks>
  bases:Record<string,number>
  slopes:Record<string,number>
  links:Record<string,string[]>
}
function observe({key,value,id,blocks}:{key:string;value:string;id:string;blocks?:Blocks}){
  const host=window as unknown as TestPage
  localStorage.setItem(key,value)
  const inspector=new EventTarget()
  host.__THREE_DEVTOOLS__=inspector
  const samples:ViewSamples={frames:0,walls:0,footings:0,terrain:0,streets:0,outdoorFrames:0,nearChecks:0,
    buildingBlocks:0,footingChecks:0,footingErrors:0,bridgeChecks:0,incompleteBridges:0,duplicates:0,
    distantBlocks:0,distantFootings:0,backdropErrors:0,slopeFaces:0,slopeErrors:0,
    missing:0,webgl:0}
  host.renderedGround=samples
  if(!blocks)samples.drawTimes=[]
  const visible=new Set<string>()
  const whole=new Set<string>()
  const near=new Set<string>()
  const distant=new Set<string>()
  const backdrops=new Set<string>()
  const inspected=new WeakSet<object>()
  inspector.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const render=scene.onAfterRender
    const seen=new WeakSet<Mesh>()
    scene.onAfterRender=function(renderer,scene,camera,...args){
      render.call(this,renderer,scene,camera,...args)
      if(renderer.getRenderTarget() || renderer.domElement.id!=='world')return
      const route=scene.children.find(o=>o.userData.line===id)
      if(!route)return
      samples.frames++
      // 单窗口计时只记录主画面完成时间。几何核对另跑，避免逐帧遍历影响结果。
      if(!blocks){
        samples.drawTimes!.push(performance.now())
        return
      }
      // 每块的第一个子项是地形。查路面时只访问地块的直接子项，不扫描树木或楼内物件。
      const horizon=route.children.find(o=>o.visible && o.children.some(block=>block.children[0]?.name.startsWith('地形 ')))
      if(horizon){
        samples.outdoorFrames++
        visible.clear()
        whole.clear()
        near.clear()
        distant.clear()
        backdrops.clear()
        for(const block of horizon.children){
          const ground=block.children[0]
          if(!block.visible || !ground?.visible)continue
          if(ground.name==='远景接续道路'){
            const layer=(ground as Mesh).material as ShaderMaterial
            distant.add(ground.userData.tile)
            if(layer.uniforms.whole.value===1)whole.add(ground.userData.tile)
            continue
          }
          if(!ground.name.startsWith('地形 '))continue
          const label=ground.name.slice(3)
          const background=!!ground.userData.roadBackdrop
          const active=background?backdrops:near
          if(active.has(label))samples.duplicates++
          active.add(label)
          if(!inspected.has(ground)){
            inspected.add(ground)
            const base=block.children.find(o=>o.visible && o.name==='坡地建筑基础') as Mesh|undefined
            const count=base?base.geometry.getAttribute('position').count/4:0
            if(background){
              samples.distantBlocks++
              samples.distantFootings+=count
            }else{
              samples.buildingBlocks++
              samples.footingChecks+=count
            }
            if(count!==blocks.bases[label])samples.footingErrors++
            const slope=block.children.find(o=>o.visible && o.name==='洞口沿街覆土') as Mesh|undefined
            const faces=slope?slope.geometry.index!.count/3:0
            samples.slopeFaces+=faces
            if(faces!==blocks.slopes[label])samples.slopeErrors++
          }
          if(background)continue
          const paved=block.children.some(o=>o.visible && o.name==='沿线实景路网' && (o as Mesh).geometry.index?.count)
          if(paved)visible.add(label)
        }
        for(const name of whole)if(!backdrops.has(name))samples.backdropErrors++
        for(const name of backdrops)if(!whole.has(name)||near.has(name))samples.backdropErrors++
        for(const from of near){
          if(distant.has(from))samples.duplicates++
          for(const to of blocks.links[from]??[]){
            samples.bridgeChecks++
            if(near.has(to)||whole.has(to))continue
            samples.incompleteBridges++
            samples.firstBridgeGap??={frame:samples.frames,from,to}
          }
        }
        const {x,z}=camera.position
        for(const b of blocks.roads){
          const dx=Math.max(0,b.left-x,x-b.right)
          const dz=Math.max(0,b.top-z,z-b.bottom)
          if(dx*dx+dz*dz>400*400)continue
          samples.nearChecks++
          if(!visible.has(b.name)){
            samples.missing++
            samples.firstMissing??={frame:samples.frames,tile:b.name,x,z}
          }
        }
      }
      if(samples.frames%12!==1)return
      samples.webgl ||= renderer.getContext().getError()
      scene.traverseVisible(item=>{
        const mesh=item as Mesh
        if(!mesh.isMesh || seen.has(mesh))return
        const part=mesh.name==='坡地建筑基础'?'footings':mesh.name==='坡脚石砌挡墙'?'walls':
          mesh.name==='沿线实景路网'?'streets':mesh.name.startsWith('地形 ')?'terrain':undefined
        if(!part)return
        seen.add(mesh)
        const draw=mesh.onAfterRender
        mesh.onAfterRender=function(renderer,scene,camera,...args){
          draw.call(this,renderer,scene,camera,...args)
          if(!renderer.getRenderTarget() && renderer.domElement.id==='world')samples[part]++
        }
      })
    }
  })
}

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const short=[
  'dl202/11/12/front/high','dl202/12/11/outside/low','dl202/10/11/cab/high',
  'dl12/2/1/front/low','sy3/7/8/front/high','qd11/4/5/cab/high',
  'cq2/5/6/outside/low','cq2/6/7/front/high',
  'cq2/3/4/front/high','cq2/4/5/outside/high','cq4/15/16/outside/high','cq9/4/5/outside/high',
  'dl12/4/5/front/high','dl202/1/2/front/high',
  'dl201/16/15/front/high','dl201/15/16/outside/high',
  'dl201/1/2/front/high','dl202/15/14/outside/high',
  'cq3/18/19/front/high','cq3/19/18/outside/high',
  'cq6/5/6/front/high','cq6/6/5/outside/high',
  'dl201/2/1/outside/high','dl201/2/3/front/high',
  'dl201/0/1/front/high','dl201/7/8/outside/high',
  'dl202/0/1/outside/high','dl202/12/13/front/high','dl202/13/12/outside/high',
]
const entire=['dl202/0/18/front/high','dl202/18/0/cab/high']
// 每条露天线路选一段有道路接缝、立交或坡道的区间。两个方向分别检查高低画质。
const routes:Record<string,number>={
  dl3:9,dl3b:2,dl12:4,dl13:10,dl201:2,dl202:11,
  sy3:6,qd8:2,qd11:8,qd13:20,
  cq1:19,cq2:5,cq3:18,cq3b:0,cq4:15,cq5:1,cq6:5,cq6b:0,
  cq9:6,cq10:5,cq15:16,cq18:5,cqgb:2,cqloop:22,cqjt:0,cqbt:6,
}
const allRoads=process.argv.includes('--outdoor')
const timing=process.argv.includes('--timing')
const timedServices=[
  'dl202/11/12/front/high','dl202/12/11/cab/high',
  'dl201/1/2/front/high','dl201/16/15/front/high',
  'sy3/7/8/front/high','qd11/4/5/cab/high','cq2/5/6/front/high',
  'dl12/4/5/front/high','qd13/20/21/outside/high',
  'sy3/6/7/outside/high','cqloop/23/24/front/high','cq6/2/3/front/high',
]
if(timing)assert(!allRoads && !process.argv.includes('--full'),'请单独运行主画面计时')
const pairs=Object.entries(routes).flatMap(([id,i])=>[
  [id,i,i+1,'front','high'].join('/'),
  [id,i+1,i,'outside','low'].join('/'),
])
if(allRoads){
  const exposed=lines.filter(line=>line.stations.some(stop=>stop.type!=='tunnel'))
  assert.deepEqual(Object.keys(routes).sort(),exposed.map(line=>line.id).sort())
  assert(!process.argv.includes('--full'),'两组复测请分别执行')
}
const requested=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const runs=requested.length?requested:timing?timedServices:allRoads?pairs:process.argv.includes('--full')?[...short,...entire]:short
const report=process.argv.includes('--report')
const source=await (await fetch(endpoint)).text()
const build=source.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
assert(build)

const byLine=new Map<string,Blocks>()
async function expectedBlocks(id:string){
  const saved=byLine.get(id)
  if(saved)return saved
  async function load<T>(name:string){
    const url=new URL('/api/'+name+'/'+id+'.gz',endpoint)
    const response=await fetch(url)
    assert(response.ok,url.href)
    return JSON.parse(gunzipSync(await response.bytes()).toString()) as T
  }
  const {tiles,roads}=await load<{tiles:Record<string,GeoTile>;roads:Road[]}>('scenes')
  applyStreetPlan(roads,tiles,await load<StreetPlan>('paving'))
  for(const [index,deck] of Object.entries(roadDecks[id]??{}))roads[Number(index)].overpass=deck
  const water=riverBanks(new Track(new Train('T01',fullTrip(id))).rivers)
  const bases=Object.fromEntries(Object.entries(tiles).map(([name,tile])=>[name,expectedFootings(tile,water).length/2]))
  const slopes=Object.fromEntries(Object.entries(tiles).map(([name,tile])=>{
    const bank=tile.streetSites?.portalGround
    const verges=bank?.verges?.reduce((sum,rows)=>sum+(rows.length/10-1)*8,0)??0
    return [name,(bank?.soil.length??0)/3+verges]
  }))
  const links=Object.fromEntries([...bridgeNeighbors(tiles,roads)].map(([name,peers])=>[name,[...peers]]))
  const blocks={roads:roadBlocks(tiles,roadSignatures(tiles,roads)),bases,links,slopes}
  byLine.set(id,blocks)
  return blocks
}

async function drive(browser:Browser,service:string){
  const [id,start,end,view,quality]=service.split('/')
  const line=byId[id]
  const from=Number(start),to=Number(end)
  assert(line?.stations[from] && line.stations[to] && from!==to,service)
  assert(['front','outside','cab'].includes(view))
  assert(quality==='low'||quality==='high')
  const completeLine=Math.abs(from-to)===line.stations.length-1
  assert(completeLine || Math.abs(from-to)===1)
  const fleet=new Fleet()
  fleet.setWeather('summer','clear')
  Object.assign(fleet.options,{sound:false,quality,motion:false,rate:1})
  if(completeLine){
    assert(fleet.assign({lineId:id,from,to,skip:[]}))
    Object.assign(fleet.options,{camera:view,rate:8})
  }
  const save=fleet.serialize()
  const blocks=timing?undefined:await expectedBlocks(id)
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  const errors:string[]=[],events:string[]=[],stops:string[]=[]
  const trajectory:{time:number;position:number;speed:number}[]=[]
  let latest:CarState|undefined
  let packets=0,moving=0,lastPosition=0,maxStopError=0
  let changed=Date.now(),finished=false
  page.on('pageerror',err=>errors.push(err.message))
  page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
  page.on('console',message=>{
    if(message.type()==='error' || /未能载入|图层未载入|Shader Error|CONTEXT_LOST/.test(message.text()))errors.push(message.text())
  })
  page.on('websocket',socket=>{
    if(!socket.url().endsWith('/simulation'))return
    socket.on('framereceived',frame=>{
      if(finished)return
      const packet=JSON.parse(String(frame.payload)) as UpdatePacket
      const model=packet.trains.find(t=>t.id===packet.activeId)
      if(!model)return
      packets++
      latest=model
      if(timing)trajectory.push({time:Date.now(),position:model.position,speed:model.speed})
      if(model.speed>0){
        moving++
        if(model.door>0 || model.opening)errors.push('车门未关妥就发车')
      }
      if(model.position>lastPosition+3){
        changed=Date.now()
        lastPosition=model.position
      }
      for(const [train,event] of packet.events){
        if(train!==model.id)continue
        if(['depart','arrive','open','board','close','shut','finish','miss'].includes(event))events.push(event)
        if(event==='arrive'){
          const index=from+Math.sign(to-from)*model.current
          stops.push(line.stations[index]?.name)
          maxStopError=Math.max(maxStopError,Math.abs(model.error))
        }
        if(event==='finish')finished=true
      }
    })
  })
  try{
    await page.addInitScript(observe,{key:SAVE_KEY,value:save,id,blocks})
    const href=completeLine?'/':'/?practice=section&line='+id+'&from='+from+'&to='+to
    await page.goto(new URL(href,endpoint).href,{waitUntil:'domcontentloaded'})
    await page.waitForSelector('#game[data-rendered]',{timeout:40000})
    assert.equal(await page.locator('script[type="module"][src]').first().getAttribute('src'),build)
    if(completeLine)await page.keyboard.press('a')
    else{
      if(view!=='front')await page.keyboard.press(view==='cab'?'1':'3')
      for(let rate=1;rate<8;rate*=2)await page.keyboard.press('t')
    }
    await page.waitForSelector('#game[data-view="'+view+'"]')
    await page.waitForFunction(()=>document.getElementById('rate')?.innerText==='8×')
    while(!finished && !errors.length && Date.now()-changed<55000)await page.waitForTimeout(140)
    assert.deepEqual(errors.slice(0,5),[])
    assert(finished && moving>0 && latest && latest.phase==='complete',service+' 未到达终点')
    assert.equal(latest.speed,0)
    assert.equal(latest.door,0)
    assert(maxStopError<1.5)
    const expected=Array.from({length:Math.abs(to-from)},(_,i)=>line.stations[from+Math.sign(to-from)*(i+1)].name)
    assert.deepEqual(stops,expected)
    assert.deepEqual(events,[...expected.flatMap(()=>['depart','arrive','open','board','close','shut']),'finish'])
    if(!completeLine)assert.equal(await page.evaluate(k=>localStorage.getItem(k),SAVE_KEY),save)
    const geometry=await page.evaluate(()=>(window as unknown as TestPage).renderedGround)
    if(timing){
      const {end,origin}=await page.evaluate(()=>({end:performance.now(),origin:performance.timeOrigin}))
      const times=geometry.drawTimes!
      assert(times.length>120 && times.at(-1)!>times[0]+3000 && end-times.at(-1)!<1500,
        service+' 未记录到完整行程的主画面')
      const duration=times.at(-1)!-times[0]
      const intervals=times.slice(1).map((t,i)=>t-times[i])
      // 区分开场准备、运行和停车期间的长帧。位置取该间隔开始时最近的服务器快照。
      const recent=trajectory.slice().reverse()
      const slow=intervals.flatMap((ms,i)=>{
        if(ms<=70)return []
        const point=recent.find(row=>row.time<=origin+times[i])
        return [{ms:+ms.toFixed(1),sinceFirst:Math.round(times[i]-times[0]),
          meters:point?Math.round(point.position):null,kmh:point?+(point.speed*3.6).toFixed(1):null}]
      })
      intervals.sort((a,b)=>a-b)
      const metrics={
        service,build,version:browser.version(),viewport:[1280,800],
        season:'summer',weather:'clear',sound:false,rate:8,packets,moving,events,
        arrivalError:maxStopError,duration:Math.round(duration),webglFirst:Math.round(times[0]),
        webglFrames:times.length,webglFps:+(1000*intervals.length/duration).toFixed(1),
        webglP95:+intervals[Math.ceil(intervals.length*.95)-1].toFixed(1),
        webglMax:+intervals.at(-1)!.toFixed(1),slow,
      }
      delete geometry.drawTimes
      return {service,from:line.stations[from].name,stops,maxStopError,packets,moving,geometry,metrics}
    }
    assert.equal(geometry.webgl,0)
    assert(geometry.nearChecks>0 && geometry.streets>0,service+' 未实际绘制近景路面')
    assert.equal(geometry.missing,0,service+' 道路在行进中缺失 '+JSON.stringify(geometry.firstMissing))
    assert.equal(geometry.incompleteBridges,0,service+' 远景桥面不完整 '+JSON.stringify(geometry.firstBridgeGap))
    assert.equal(geometry.duplicates,0,service+' 重复显示远近景路面')
    assert.equal(geometry.footingErrors,0,service+' 地块实际楼基与当前地图不符')
    assert.equal(geometry.backdropErrors,0,service+' 远景道路与沿街地形未同步')
    assert.equal(geometry.slopeErrors,0,service+' 道路边坡缺面')
    assert(geometry.buildingBlocks>0 && geometry.footingChecks>0,service+' 近景没有建筑数据')
    assert(geometry.terrain>0 && geometry.footings>0,service+' 未绘制地面或楼基')
    if(id==='dl202' && Math.min(from,to)<=11 && Math.max(from,to)>=11){
      assert(geometry.walls>0,service+' 未绘制学苑广场挡墙')
    }
    return {service,from:line.stations[from].name,stops,maxStopError,packets,moving,geometry}
  }finally{await page.context().close()}
}

const client=await chromium.launch({channel:'chrome',headless:true})
const results=[]
try{
  for(const service of runs){
    const row=await drive(client,service)
    results.push(row)
    if(row.metrics)console.log(service,'主画面计时',JSON.stringify(row.metrics))
    else console.log(service,'完成',row.stops.length,'站，绘制次数',JSON.stringify(row.geometry))
  }
}finally{await client.close()}
if(report && timing){
  assert.deepEqual(runs,timedServices,'主画面计时报告需要全部指定区间')
  const measures=results.map(r=>r.metrics)
  assert(measures.every(Boolean))
  await Bun.write('docs/station-relief/performance.json',JSON.stringify(measures,null,2)+'\n')
}else if(report && allRoads){
  assert.deepEqual(runs,pairs,'露天道路报告需要完整双向试跑')
  const summary={lines:Object.keys(routes).length,directions:results.length,
    frames:results.reduce((n,r)=>n+r.geometry.frames,0),
    outdoorFrames:results.reduce((n,r)=>n+r.geometry.outdoorFrames,0),
    nearChecks:results.reduce((n,r)=>n+r.geometry.nearChecks,0),
    bridgeChecks:results.reduce((n,r)=>n+r.geometry.bridgeChecks,0),
    incompleteBridges:results.reduce((n,r)=>n+r.geometry.incompleteBridges,0),
    duplicates:results.reduce((n,r)=>n+r.geometry.duplicates,0),
    buildingBlocks:results.reduce((n,r)=>n+r.geometry.buildingBlocks,0),
    distantBlocks:results.reduce((n,r)=>n+r.geometry.distantBlocks,0),
    distantFootings:results.reduce((n,r)=>n+r.geometry.distantFootings,0),
    backdropErrors:results.reduce((n,r)=>n+r.geometry.backdropErrors,0),
    slopeFaces:results.reduce((n,r)=>n+r.geometry.slopeFaces,0),
    slopeErrors:results.reduce((n,r)=>n+r.geometry.slopeErrors,0),
    footingChecks:results.reduce((n,r)=>n+r.geometry.footingChecks,0),
    footingErrors:results.reduce((n,r)=>n+r.geometry.footingErrors,0),
    missing:results.reduce((n,r)=>n+r.geometry.missing,0),
    maxStopError:Math.max(...results.map(row=>row.maxStopError))}
  console.log('四城露天区间行车通过',summary)
  await Bun.write('docs/road-network/drives.json',JSON.stringify({build,...summary,results},null,2)+'\n')
}else if(report){
  assert.deepEqual(runs,[...short,...entire],'请用 --full 生成完整报告')
  await Bun.write('docs/station-relief/drives.json',JSON.stringify({build,results},null,2)+'\n')
}
