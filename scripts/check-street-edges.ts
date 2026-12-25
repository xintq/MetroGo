#!/usr/bin/env bun
/** 在游戏的实际道路网格上取小块像素。隔离沥青或支座，树木和土坡不能替缺失的构件通过检查。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {chromium} from 'playwright-core'
import type {Mesh,PerspectiveCamera,Scene,WebGLRenderer} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {fullTrip} from '../src/game/network'
import {Track} from '../src/world/track'
import {applyStreetPlan} from '../src/world/road-plan'
import {roadPose} from '../src/world/road-flow'

interface Probe {
  x:number
  y:number
  z:number
}

interface Site extends Probe {
  id:string
  road:string
  at:number
  kerb?:boolean
  access?:boolean
  trace?:Probe[]
  median?:Probe[]
  support?:[number,number] // 从支座中心指向抽查面，X/Z 单位向量
}

// 测量位置独立于参与绘制的铺装数据，删掉相应模型时抽查点仍要保留。
function crossSection(a:Probe,b:Probe,steps:number){
  return Array.from({length:steps+1},(_,i)=>({
    x:a.x+(b.x-a.x)*i/steps,
    y:a.y+(b.y-a.y)*i/steps,
    z:a.z+(b.z-a.z)*i/steps,
  }))
}

// 末端 52 厘米向车道边收尖。沿渐窄的石材取中线，最后一点距尖端 6 厘米。
const restoredKerb=[
  ...crossSection({x:-15791.50,y:7.81,z:1757.205},{x:-15789.03,y:7.81,z:1758.284},14),
  {x:-15788.867,y:7.81,z:1758.356},
  {x:-15788.721,y:7.81,z:1758.449},
  {x:-15788.636,y:7.81,z:1758.504},
  {x:-15788.602,y:7.81,z:1758.526},
]

// 包括服务路、降缘、步道和停车场相接的两个断面，沿步道每 25 厘米左右测一次。
const parkingAccess=crossSection(
  {x:-3984.30,y:33.82,z:4620.266},
  {x:-3972.72,y:34.69,z:4612.645},56,
)

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'

/** 支路只在右侧接入新城大街。沿左路缘内收 20.7 厘米，每半米查一次实绘黄线。 */
async function divider(){
  const load=async (layer:string)=>{
    const response=await fetch(new URL('/api/'+layer+'/dl12.gz',endpoint))
    assert(response.ok)
    return JSON.parse(gunzipSync(await response.bytes()).toString())
  }
  const [{roads,tiles},plan]=await Promise.all([load('scenes'),load('paving')])
  applyStreetPlan(roads,tiles,plan)
  const road=roads[279]
  assert(road.name==='新城大街' && road.one && road.lanes===2)
  const median=Array.from({length:43},(_,i)=>{
    const {x,y,z}=roadPose(road,628+i*.5,.207-road.width*.5)
    return {x,y:y+.72,z}
  })
  return {id:'dl12',road:'新城大街中央隔离带',at:19672,...median[0],median}
}

// 交叠区内侧的路面落点。at 为外景可见的停车里程，y 为路面附近的验收相机高度。
const sites:Site[]=[
  {id:'dl3',road:'数字三路折返口',at:37934,x:22477.82,y:6.94,z:-16358.59},
  {id:'dl12',road:'塔河湾服务路',at:19030,x:-15036.22,y:12.34,z:1786.52},
  {id:'dl12',road:'新城大街与乡道交界',at:19672,x:-15710.327,y:7.961,z:1781.459},
  {id:'dl12',road:'新城大街主路路缘',at:19672,x:-15705.14,y:8.05,z:1781.39,kerb:true},
  {id:'dl12',road:'新城大街支路口对侧低路缘',at:19750,...restoredKerb[0],kerb:true,trace:restoredKerb},
  {id:'dl201',road:'沁园南院入口斜坡',at:942,x:917.54,y:35.23,z:-151.39},
  {id:'dl201',road:'沁园北院入口斜坡',at:934,x:892.68,y:37.21,z:-342.43},
  {id:'dl202',road:'学苑广场坡地支路',at:7565,x:-3987.21,y:34.293,z:4615.21},
  {id:'dl202',road:'学苑广场停车区接道',at:7600,...parkingAccess[0],access:true,trace:parkingAccess},
  {id:'dl202',road:'河口球场支路',at:12261,x:-6924.31,y:11.193,z:8128.02},
  {id:'sy3',road:'细河路一侧',at:14562,x:10900.18,y:29.67,z:-7809.2},
  {id:'sy3',road:'细河路另一侧',at:14554,x:10891.89,y:29.396,z:-7823.13},
  {id:'qd11',road:'滨海公路桥头',at:29238,x:15642.8,y:5.582,z:-23258.99},
  {id:'qd11',road:'松岭路',at:12414,x:5235.92,y:108.294,z:-10417.6},
  {id:'qd13',road:'贡北路',at:63329,x:-36945.87,y:7.83,z:30778.14},
  {id:'cq2',road:'长江二路',at:8218,x:-5556.1353,y:330.74,z:1942.3403},
  {id:'cq3',road:'南坪南路',at:20762,x:6112.2324,y:309.82,z:-16603.2562},
  {id:'cq3',road:'菜园坝长江大桥',at:23233,x:4224.1522,y:246.69,z:-17763.3108},
  {id:'cq3',road:'新溉大道',at:32289,x:2314.2552,y:298.94,z:-24888.2308},
  {id:'cq5',road:'余松路',at:25464,x:-7030.258,y:240.48,z:21012.4381},
  {id:'cq5',road:'秋成大道与花石沟大桥接缝',at:1642,x:96.37,y:286.495,z:1706.35},
  {id:'cq18',road:'巴同路西侧车位',at:10274,x:7909.892,y:192.106,z:-4297.51},
  {id:'cq18',road:'巴同路东侧车位',at:10282,x:7921.808,y:192.106,z:-4298.93},
  {id:'cq5',road:'洞顶支路',at:26742,x:-6978.759,y:209.25,z:22467.7689},
  {id:'cqgb',road:'云生大道',at:2952,x:-555.579,y:298.96,z:2600.0656},
  {id:'cq3',road:'菜园坝桥头匝道柱身',at:23258,x:4236.576,y:242.66,z:-17769.482,support:[-.924,.383]},
  {id:'cq3',road:'菜园坝桥头门架',at:23258,x:4238.306,y:244.58,z:-17732.673,support:[1,0]},
  {id:'cq18',road:'跨洞偏心墩',at:10490,x:8120.397,y:205.51,z:-4575.059,support:[.924,.383]},
  {id:'cq4',road:'两江大道跨洞支座',at:5890,x:-3475.85,y:244.32,z:4691.014,support:[-.707,-.707]},
]

interface EdgeResult {painted:number;expected:number;error:number;tiles:number}
interface EdgeWindow extends Window {
  __THREE_DEVTOOLS__:EventTarget
  edgeChecks:EdgeResult[]
}

function watch({site,key,save}:{site:Site;key:string;save:string}){
  localStorage.setItem(key,save)
  const host=window as unknown as EdgeWindow
  const hook=host.__THREE_DEVTOOLS__=new EventTarget()
  host.edgeChecks=[]
  const span=9
  function pixels(renderer:WebGLRenderer){
    const gl=renderer.getContext()
    const block=new Uint8Array(span*span*4)
    gl.readPixels(Math.floor((gl.drawingBufferWidth-span)/2),Math.floor((gl.drawingBufferHeight-span)/2),
      span,span,gl.RGBA,gl.UNSIGNED_BYTE,block)
    return block
  }
  hook.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const before=scene.onBeforeRender,after=scene.onAfterRender
    let frames=0,tiles=0
    let background:Uint8Array|undefined
    scene.onBeforeRender=function(renderer,stage,camera,...args){
      before.call(this,renderer,stage,camera,...args)
      if(renderer.getRenderTarget() || !stage.children.some(o=>o.userData.line===site.id))return
      if(++frames<16)return
      tiles=0
      stage.traverseVisible(node=>{
        if(site.support || site.kerb){
          const material=(node as Mesh).material
          const part=site.kerb?'wall':'support'
          if(!material)return
          const layers=Array.isArray(material)?material:[material]
          if(!layers.every(layer=>layer.userData.surveyedStreet===part))return
        }else if(node.name!=='沿线实景路网'){
          if(!site.access || (node.name!=='路端用地 walk' && node.name!=='路端用地 parking'))return
        }
        node.layers.enable(30)
        tiles++
      })
      const view=camera as PerspectiveCamera
      // 29 为空白对照层，30 只显示已经载入的实铺路面。两帧共用相同的洞口高度场。
      view.layers.set(background?30:29)
      const [dx,dz]=site.support??[0,0]
      const {x,y,z}=(site.median??site.trace)?.[host.edgeChecks.length]??site
      view.position.set(x+dx*1.72,y,z+dz*1.72)
      view.near=.02
      view.far=1.6
      view.fov=34
      view.updateProjectionMatrix()
      if(site.support)view.lookAt(x,y,z)
      else view.lookAt(x,y-1,z-.001)
      view.updateMatrixWorld(true)
    }
    scene.onAfterRender=function(renderer,stage,camera,...args){
      after.call(this,renderer,stage,camera,...args)
      if(renderer.getRenderTarget() || frames<16 || !stage.children.some(o=>o.userData.line===site.id))return
      const colors=pixels(renderer)
      if(!background){
        background=colors
        return
      }
      let painted=0
      for(let i=0;i<colors.length;i+=4){
        const change=Math.abs(colors[i]-background[i])+Math.abs(colors[i+1]-background[i+1])+
          Math.abs(colors[i+2]-background[i+2])
        const yellow=colors[i]>colors[i+1]+18 && colors[i+1]>colors[i+2]+32
        if(change>12 && (!site.median || yellow))painted++
      }
      host.edgeChecks.push({painted,expected:span*span,error:renderer.getContext().getError(),tiles})
      background=undefined
    }
  })
}

const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const report=process.argv.includes('--report')
assert(!report || !selected.length,'完整报告要复查全部测试点')
if(!selected.length || selected.includes('dl12'))sites.unshift(await divider())
const browser=await chromium.launch({channel:'chrome',headless:true})
const records=[]
const builds=new Set<string>()
let missing=0,pixels=0
try{
  for(const site of sites){
    if(selected.length && !selected.includes(site.id))continue
    const fleet=new Fleet()
    assert(fleet.assign(fullTrip(site.id)))
    fleet.trains=[fleet.active]
    fleet.setWeather('summer','clear')
    const track=new Track(fleet.active)
    const position=track.distanceAt(site.at)
    const current=fleet.active.stops.findIndex(stop=>stop.distance>position)-1
    assert(current>=0 && track.daylight(position)>0)
    Object.assign(fleet.active.state,{current,position,phase:'driving',speed:0,auto:false,power:0,door:0})
    Object.assign(fleet.options,{quality:'high',sound:false,motion:false,rate:1,camera:'front',mapFolded:true})
    const page=await browser.newPage({viewport:{width:1024,height:690}})
    const errors:string[]=[]
    page.on('pageerror',err=>errors.push(err.message))
    page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
    page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
    try{
      await page.addInitScript(watch,{site,key:SAVE_KEY,save:fleet.serialize()})
      await page.goto(endpoint,{waitUntil:'domcontentloaded'})
      await page.waitForSelector('#game[data-rendered][data-view=front]',{timeout:40000})
      const count=site.median?.length??site.trace?.length??3
      await page.waitForFunction(n=>(window as unknown as EdgeWindow).edgeChecks.length>=n,count)
      const checks=await page.evaluate(n=>(window as unknown as EdgeWindow).edgeChecks.slice(0,n),count)
      const build=await page.locator('script[type="module"][src]').first().getAttribute('src')
      assert(build)
      builds.add(build)
      assert.deepEqual(errors,[])
      for(const check of checks){
        assert(check.tiles>0 && check.error===0)
        pixels+=check.expected
        missing+=check.expected-check.painted
      }
      records.push({...site,checks})
      const label=site.support?'柱身像素':site.kerb?'路缘像素':site.median?'黄线像素':site.access?'接道像素':'中心路面像素'
      console.log(site.id,site.road,label,checks.map(c=>c.painted))
    }finally{
      await page.close()
    }
  }
}finally{
  await browser.close()
}
assert.equal(builds.size,1)
assert.equal(missing,0,'洞口、路缘及桥面边缘缺少铺装或支座')
const summary={build:[...builds][0],sites:records.length,pixels,missing}
console.log(JSON.stringify(summary))
if(report){
  await Bun.write('docs/road-network/street-edges.json',JSON.stringify({...summary,records},null,2)+'\n')
}
