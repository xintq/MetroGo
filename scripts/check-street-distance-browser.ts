#!/usr/bin/env bun
/** 先检查驾驶画面的首帧和随后的地块切换，再让相机转向桥头，从实际绘制的单精度路面取断面。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import type {Mesh,PerspectiveCamera,Scene,ShaderMaterial} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {fullTrip} from '../src/game/network'
import {roadPose} from '../src/world/road-flow'
import {bridgeNeighbors} from '../src/world/street-stream'
import {Track} from '../src/world/track'
import {streetScene} from './geo/road_surface/rendered'

interface Probe {
  line:string
  name:string
  road:number
  joint:number
  at:number
  reverse:boolean
  quality:'high'|'low'
  distant:boolean
  compareWall?:boolean
}
interface Target {x:number;y:number;z:number;side:number}
interface WallSample {x:number;y:number;z:number;shade:number}
interface Input {key:string;save:string;line:string;tiles:string[];points:Target[];walls:Target[][]}
interface Sample {
  frames:number
  firstTogether:number
  incomplete:number
  duplicates:number
  floorMissing:number
  layers:string[]
  draws:number[]
  deviations:number[]
  wallSamples?:WallSample[][]
  error:number
}
interface SurveyPage extends Window {
  __THREE_DEVTOOLS__:EventTarget
  bridgeSample:Sample
}

// 前六处的桥面横跨远近景，中间五处复测原先易漏掉的首帧，最后三处检查局部架空和码头引道。
const sites:Probe[]=[
  {line:'cq2',name:'鱼洞长江大桥',road:1651,joint:223,at:26049,reverse:false,quality:'high',distant:true},
  {line:'cq2',name:'渝澳大桥',road:867,joint:23,at:5812,reverse:true,quality:'high',distant:true},
  {line:'cq6',name:'蔡家嘉陵江大桥',road:3102,joint:134,at:38013.6,reverse:true,quality:'low',distant:true},
  {line:'dl3',name:'振兴路',road:1579,joint:2,at:19110.4,reverse:true,quality:'low',distant:true},
  {line:'qd8',name:'青岛新机场高速',road:174,joint:185,at:13952.6,reverse:true,quality:'low',distant:true},
  {line:'cqloop',name:'辅仁路高架',road:3246,joint:35,at:29986.6,reverse:true,quality:'high',distant:true},
  {line:'dl12',name:'河口湾大桥',road:618,joint:250,at:1180,reverse:false,quality:'high',distant:false},
  {line:'sy3',name:'浑河十八街',road:330,joint:5,at:8108,reverse:false,quality:'high',distant:false},
  {line:'qd11',name:'松岭路',road:25,joint:8,at:10734,reverse:false,quality:'high',distant:false},
  {line:'cq3b',name:'双龙湖四号桥',road:183,joint:21,at:324,reverse:false,quality:'high',distant:false},
  {line:'qd8',name:'航平路',road:205,joint:153,at:10344,reverse:false,quality:'high',distant:false},
  {line:'dl12',name:'新城大街',road:478,joint:266,at:27090,reverse:false,quality:'low',distant:true},
  {line:'cq9',name:'悦港北路',road:2616,joint:208,at:38434,reverse:false,quality:'low',distant:true},
  {line:'cq4',name:'寸滩港引道',road:838,joint:134,at:40298,reverse:false,quality:'low',distant:true},
  // 同一桥位另取侧视方向。桥侧背光，两块都应响应同一帧的光源。
  {line:'cq6',name:'蔡家嘉陵江大桥',road:3102,joint:134,at:38393.6,reverse:true,quality:'high',distant:true,compareWall:true},
]

function observe({key,save,line,tiles,points,walls}:Input){
  localStorage.setItem(key,save)
  const host=window as unknown as SurveyPage
  const events=host.__THREE_DEVTOOLS__=new EventTarget()
  const sample:Sample=host.bridgeSample={frames:0,firstTogether:0,incomplete:0,duplicates:0,
    floorMissing:0,layers:[],draws:[0,0],deviations:points.map(()=>1000),error:0}

  // 限于真正送入主画面的路面。桥底、护栏和同一平面位置上的下层道路不能填补上层缺口。
  function measure(mesh:Mesh,side:number){
    const geometry=mesh.geometry
    const index=geometry.index!.array
    const xyz=geometry.getAttribute('position').array
    const count=geometry.userData.surfaceIndices??index.length
    const coverage=geometry.getAttribute('coverage')
    const finish=geometry.getAttribute('finish')
    for(let i=0;i<count;i+=3){
      const a=3*index[i],b=3*index[i+1],c=3*index[i+2]
      const x=xyz[a],z=xyz[a+2]
      const u=xyz[b]-x,v=xyz[b+2]-z,s=xyz[c]-x,t=xyz[c+2]-z
      const det=u*t-v*s
      if(Math.abs(det)<1e-8)continue
      const minX=Math.min(x,xyz[b],xyz[c]),maxX=Math.max(x,xyz[b],xyz[c])
      const minZ=Math.min(z,xyz[b+2],xyz[c+2]),maxZ=Math.max(z,xyz[b+2],xyz[c+2])
      for(let j=0;j<points.length;j++){
        const point=points[j]
        if(point.side!==side || point.x<minX || point.x>maxX || point.z<minZ || point.z>maxZ)continue
        const dx=point.x-x,dz=point.z-z
        const m=(dx*t-dz*s)/det,n=(u*dz-v*dx)/det
        if(m<0 || n<0 || m+n>1)continue
        const opacity=(k:number)=>finish?finish.getY(k):coverage?coverage.getX(k):1
        const alpha=opacity(index[i])*(1-m-n)+opacity(index[i+1])*m+opacity(index[i+2])*n
        if(alpha<.99)continue
        const height=xyz[a+1]*(1-m-n)+xyz[b+1]*m+xyz[c+1]*n
        sample.deviations[j]=Math.min(sample.deviations[j],Math.abs(point.y-height))
      }
    }
  }

  events.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const before=scene.onBeforeRender,after=scene.onAfterRender
    const known=new WeakSet<Mesh>()
    let measuring=false
    scene.onBeforeRender=function(renderer,stage,camera,...args){
      before.call(this,renderer,stage,camera,...args)
      if(renderer.getRenderTarget() || !stage.children.some(o=>o.userData.line===line))return
      measuring=false
      if(sample.frames>=30)return
      sample.frames++
      const layers=['','']
      const ground=new Set<string>()
      if(sample.frames>=26){
        measuring=true
        const center=points[0]
        const eye=camera as PerspectiveCamera
        eye.lookAt(center.x,center.y,center.z)
        eye.fov=8
        eye.updateProjectionMatrix()
        eye.updateMatrixWorld(true)
      }
      stage.traverseVisible(node=>{
        if(node.name.startsWith('地形 '))ground.add(node.name.slice(3))
        const far=node.name==='远景接续道路'
        if(!far && node.name!=='沿线实景路网')return
        const mesh=node as Mesh
        if(!mesh.geometry.index?.count)return
        const bed=far?undefined:node.parent?.children.find(o=>o.name.startsWith('地形 ') && !o.userData.roadBackdrop)
        const id=far?node.userData.tile:bed?.name.slice(3)
        const side=tiles.indexOf(id)
        if(side<0)return
        if(layers[side] && layers[side]!== (far?'far':'near'))sample.duplicates++
        if(far){
          const material=mesh.material as ShaderMaterial
          layers[side]=material.uniforms.whole.value===1?'far':'edge'
        }else layers[side]='near'
        if(known.has(mesh))return
        known.add(mesh)
        const draw=mesh.onAfterRender
        mesh.onAfterRender=function(graphics,...rest){
          draw.call(this,graphics,...rest)
          if(graphics.getRenderTarget() || !measuring)return
          if(sample.draws[side]++===0)measure(mesh,side)
        }
      })
      if(layers.includes('near')){
        if(layers.some(layer=>layer!=='near' && layer!=='far'))sample.incomplete++
        else{
          if(!sample.firstTogether)sample.firstTogether=sample.frames
          if(tiles.some(tile=>!ground.has(tile)))sample.floorMissing++
        }
      }
      sample.layers=layers
    }
    scene.onAfterRender=function(renderer,stage,camera,...args){
      after.call(this,renderer,stage,camera,...args)
      if(renderer.getRenderTarget())return
      const gl=renderer.getContext()
      if(sample.frames===30 && measuring && walls.length && !sample.wallSamples){
        const colors:WallSample[][]=[[],[]]
        const p=camera.position.clone()
        const pixel=new Uint8Array(4)
        // 每个断面取离实际机位较近的一侧，采样点在桥面下方 45 厘米，避开护栏和顶面。
        for(const cross of walls){
          const [near]=cross.slice().sort((a,b)=>{
            const eye=camera.position
            return Math.hypot(a.x-eye.x,a.z-eye.z)-Math.hypot(b.x-eye.x,b.z-eye.z)
          })
          p.set(near.x,near.y,near.z).project(camera)
          const u=Math.floor((p.x*.5+.5)*gl.drawingBufferWidth)
          const v=Math.floor((p.y*.5+.5)*gl.drawingBufferHeight)
          if(u<0 || v<0 || u>=gl.drawingBufferWidth || v>=gl.drawingBufferHeight)continue
          gl.readPixels(u,v,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
          const shade=Math.round((pixel[0]+pixel[1]+pixel[2])/3)
          colors[near.side].push({x:near.x,y:near.y,z:near.z,shade})
        }
        sample.wallSamples=colors
      }
      sample.error ||= gl.getError()
    }
  })
}

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const api=process.env.METRO_DIR??'public/api'
const build=(await (await fetch(endpoint)).text()).match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
assert(build)
const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const checks=[]
const client=await chromium.launch({channel:'chrome',headless:true})
try{
  for(const site of sites){
    const {line,road,joint,at,reverse,quality,name}=site
    if(selected.length && !selected.includes(line))continue
    const scene=await streetScene(line,join(api,'scenes'),join(api,'paving'))
    const route=scene.roads[road]
    if(route.street?.quayStart!==undefined)assert.equal(route.street.quayStart,137)
    else assert.equal(route.name,name)
    assert(!route.retired)
    const tiles=[-1,1].map(side=>Object.keys(scene.tiles).find(key=>scene.tiles[key].ways?.some(
      ([id,a,b])=>id===road && (side<0?b===joint:a===joint)))!)
    assert(tiles.every(Boolean) && tiles[0]!==tiles[1],name+' 未找到同一里程的跨区接缝')
    assert(bridgeNeighbors(scene.tiles,scene.roads).get(tiles[0])?.has(tiles[1]),name+' 缺少桥面和引道的分块关联')
    const seam=route.points[5*joint+3]*.01
    const points:Target[]=[]
    const walls:Target[][]=[]
    if(site.compareWall){
      for(const side of [0,1])for(let n=0;n<21;n++){
        const d=seam+(side?1:-1)*(2.5+n*.93)
        walls.push([-1,1].map(sign=>{
          const {x,y,z}=roadPose(route,d,sign*route.width*.5)
          return {x,y:y-.45,z,side}
        }))
      }
    }
    for(const delta of [.25,.5,1,1.5,2,2.5,3]){
      for(const side of [0,1]){
        const d=seam+(side?delta:-delta)
        if(d<=0 || d>=route.points.at(-2)!*.01)continue
        const {x,y,z}=roadPose(route,d,0)
        points.push({x,y,z,side})
      }
    }
    assert(points.some(p=>p.side===0) && points.some(p=>p.side===1))
    const trip=fullTrip(line)
    if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
    const fleet=new Fleet()
    assert(fleet.assign(trip))
    fleet.trains=[fleet.active]
    fleet.setWeather('summer','clear')
    Object.assign(fleet.options,{quality,sound:false,motion:false,rate:1,camera:'front',mapFolded:true})
    const track=new Track(fleet.active),position=track.distanceAt(at)
    const current=fleet.active.stops.reduce((last,stop,i)=>stop.distance<=position?i:last,0)
    assert.notEqual(track.environment(position),'tunnel',name+' 观察点在隧道内')
    Object.assign(fleet.active.state,{current,position,phase:'driving',speed:0,auto:false,power:0,door:0})
    const page=await client.newPage({viewport:{width:1180,height:770},deviceScaleFactor:1})
    const errors:string[]=[]
    const resources=new Set<string>()
    page.on('pageerror',err=>errors.push(err.message))
    page.on('response',resp=>{
      if(resp.status()>=400)errors.push(resp.url())
      else resources.add(new URL(resp.url()).pathname)
    })
    page.on('console',message=>{
      if(message.type()==='error'|| /地表数据未能载入|图层未载入|Shader Error|CONTEXT_LOST/.test(message.text()))errors.push(message.text())
    })
    try{
      await page.addInitScript(observe,{key:SAVE_KEY,save:fleet.serialize(),line,tiles,points,walls})
      await page.goto(endpoint,{waitUntil:'domcontentloaded'})
      await page.waitForSelector('#game[data-rendered][data-view=front]',{timeout:32000})
      await page.waitForFunction(()=>(window as unknown as SurveyPage).bridgeSample.frames>=30)
      assert.equal(await page.locator('script[type="module"][src]').first().getAttribute('src'),build)
      assert(resources.has('/api/paving/'+line+'.gz') && resources.has('/api/scenes/'+line+'.gz'))
      assert.deepEqual(errors,[])
      const data=await page.evaluate(()=>(window as unknown as SurveyPage).bridgeSample)
      const maximum=Math.max(...data.deviations)
      console.log(line,name,tiles.join(' / '),data.layers.join(' / '),data.firstTogether,'帧',data.draws,maximum)
      assert.equal(data.error,0)
      assert.equal(data.duplicates+data.incomplete+data.floorMissing,0,name+' 桥面或地基未同步')
      assert(data.firstTogether===1 && data.draws.every(n=>n>=5),name+' 实绘接缝不完整')
      assert.equal(data.layers.includes('far'),site.distant,name+' 远近景切换未覆盖指定情况')
      assert(maximum<.03,name+' 接缝两侧未命中对应桥面 '+JSON.stringify(data.deviations))
      const {wallSamples,...metrics}=data
      const wallShades=wallSamples?.map(row=>row.map(p=>p.shade))
      if(site.compareWall){
        assert(wallShades?.length===2 && wallShades.every(row=>row.length===21))
        const [a,b]=wallShades.map(values=>values.slice().sort((x,y)=>x-y)[10])
        console.log('桥侧两段的亮度中位数',a,b)
        assert(a>35 && b>35 && a<209 && b<209 && Math.abs(a-b)<16,
          name+' 交界处的桥壁亮度明显变化 '+JSON.stringify(wallShades))
      }
      checks.push({...site,tiles,...metrics,maximum,wallShades})
    }finally{
      await page.context().close()
    }
  }
}finally{await client.close()}
const results={build,views:checks.length,frames:checks.reduce((n,r)=>n+r.frames,0),
  samples:checks.reduce((n,r)=>n+r.deviations.length,0),maximum:Math.max(...checks.map(r=>r.maximum))}
console.log('浏览器桥面分块',JSON.stringify(results))
if(process.argv.includes('--report')){
  assert(!selected.length && checks.length===sites.length)
  await Bun.write('docs/road-network/distance-browser.json',JSON.stringify({...results,checks},null,2)+'\n')
}
