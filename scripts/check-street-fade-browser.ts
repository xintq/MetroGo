#!/usr/bin/env bun
/** 用黑底和白底实绘同一根桥墩。两帧的背景透过率与对应桥面比较，不依赖灯光和混凝土颜色。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import type {Color,InstancedMesh,PerspectiveCamera,Scene,ShaderMaterial} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {fullTrip} from '../src/game/network'
import {Track} from '../src/world/track'
import {streetSection} from '../src/world/roads'
import {smooth} from '../src/world/primitives'
import {streetScene} from './geo/road_surface/rendered'

interface Target {x:number;y:number;z:number;alpha:number;road:string;post:number}
interface Sample {index:number;far:boolean;visibility:number;black:number;white:number;error:number}
interface Inspector extends Window {
  __THREE_DEVTOOLS__:EventTarget
  samples:Sample[]
  pending:string
}

function watch({line,key,save,targets}:{line:string;key:string;save:string;targets:Target[]}){
  localStorage.setItem(key,save)
  const host=window as unknown as Inspector
  const hook=host.__THREE_DEVTOOLS__=new EventTarget()
  host.samples=[]
  host.pending='等待地块'
  hook.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const before=scene.onBeforeRender,after=scene.onAfterRender
    let active=false,frames=0,far=false,visibility=1
    let black:number|undefined
    scene.onBeforeRender=function(renderer,stage,camera,...args){
      before.call(this,renderer,stage,camera,...args)
      active=false
      if(renderer.getRenderTarget() || !stage.children.some(o=>o.userData.line===line))return
      if(++frames<35 || host.samples.length>=targets.length)return
      const {x,y,z,road,post}=targets[host.samples.length]
      host.pending=road+' / '+post
      let found=0
      stage.traverseVisible(node=>{
        const mesh=node as InstancedMesh
        if(!mesh.isInstancedMesh)return
        mesh.layers.disable(30)
        const data=mesh.instanceMatrix.array
        for(let i=0;i<mesh.count*16;i+=16){
          if(Math.abs(data[i+12]-x)>.004 || Math.abs(data[i+13]-y)>.004 || Math.abs(data[i+14]-z)>.004)continue
          const material=mesh.material as ShaderMaterial
          const uniforms=material.uniforms
          far=!!uniforms?.whole
          visibility=1
          if(far && !uniforms.whole.value){
            // 远景另受与近景地块公共边的距离影响。测点在直径 1.38 米的柱身朝东一侧。
            const dx=x+.69-uniforms.origin.value.x,dz=z-uniforms.origin.value.y
            const axes=uniforms.axes.value
            const a=dx*axes.x+dz*axes.y,b=dx*axes.z+dz*axes.w
            const d=[a,uniforms.span.value.x-a,b,uniforms.span.value.y-b].map(v=>Math.max(v,0))
            let distance=Infinity
            for(let edge=0;edge<4;edge++){
              const side=d[edge]+uniforms.sides.value.getComponent(edge)
              const corner=Math.hypot(d[edge&1],d[2+(edge>>1)])+uniforms.corners.value.getComponent(edge)
              distance=Math.min(distance,side,corner)
            }
            const t=Math.max(0,Math.min(1,(distance-102)/354))
            visibility=1-t*t*(3-2*t)
          }
          mesh.layers.enable(30)
          found++
        }
      })
      if(!found)return
      if(found!==1)throw new Error('同一柱脚重复装入 '+host.pending)
      const view=camera as PerspectiveCamera
      view.layers.set(30)
      view.position.set(x+1.6,y,z)
      view.lookAt(x,y,z)
      view.near=.04
      view.far=1.35
      view.fov=22
      view.updateProjectionMatrix()
      view.updateMatrixWorld(true)
      const tone=black===undefined?0:1
      const background=stage.background as Color
      background.setRGB(tone,tone,tone)
      active=true
    }
    scene.onAfterRender=function(renderer,stage,camera,...args){
      after.call(this,renderer,stage,camera,...args)
      if(!active || renderer.getRenderTarget())return
      const gl=renderer.getContext()
      const size=9
      const pixels=new Uint8Array(size*size*4)
      gl.readPixels(Math.floor((gl.drawingBufferWidth-size)/2),Math.floor((gl.drawingBufferHeight-size)/2),
        size,size,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      let sum=0
      for(let i=0;i<pixels.length;i+=4)sum+=pixels[i]+pixels[i+1]+pixels[i+2]
      const light=sum/(3*size*size)
      if(black===undefined)black=light
      else{
        host.samples.push({index:host.samples.length,far,visibility,black,white:light,error:gl.getError()})
        black=undefined
      }
    }
  })
}

const sites=[
  {line:'dl3',at:6400,row:2544,posts:[6,11,31,36,41,46]},
  {line:'sy3',at:8286,row:304,posts:[5]},
  {line:'qd8',at:10360,row:228,posts:[131,136,141]},
  {line:'cq2',at:10198,row:367,posts:[76,81,86]},
]
const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const api=process.env.METRO_DIR??'public/api'
const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const report=process.argv.includes('--report')
assert(!report || !selected.length)
const browser=await chromium.launch({channel:'chrome',headless:true})
const records=[]
const builds=new Set<string>()
try{
  for(const {line,at,row,posts} of sites){
    if(selected.length && !selected.includes(line))continue
    const {roads}=await streetScene(line,join(api,'scenes'),process.env.METRO_PAVING??join(api,'paving'))
    const road=roads[row]
    const targets=posts.map(post=>{
      const [x,z,bottom,top]=road.street!.posts!.get(post)!
      const alpha=smooth(streetSection(road,post).coverage??1)
      return {road:road.name,post,x,y:(bottom+top)*.5,z,alpha}
    })
    const fleet=new Fleet()
    assert(fleet.assign(fullTrip(line)))
    fleet.trains=[fleet.active]
    fleet.setWeather('summer','clear')
    const track=new Track(fleet.active)
    const position=track.distanceAt(at)
    const current=fleet.active.stops.findIndex(stop=>stop.distance>position)-1
    assert(current>=0 && track.daylight(position)>0)
    Object.assign(fleet.active.state,{current,position,phase:'driving',speed:0,auto:false,power:0,door:0})
    for(const quality of ['high','low']){
      const page=await browser.newPage({viewport:{width:980,height:680}})
      const errors:string[]=[]
      page.on('pageerror',err=>errors.push(err.message))
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
      page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
      Object.assign(fleet.options,{quality,sound:false,motion:false,rate:1,camera:'front',mapFolded:true})
      try{
        await page.addInitScript(watch,{line,key:SAVE_KEY,save:fleet.serialize(),targets})
        await page.goto(endpoint,{waitUntil:'domcontentloaded'})
        await page.waitForFunction(count=>(window as unknown as Inspector).samples.length===count,targets.length,{timeout:25000})
        const file=await page.locator('script[type="module"][src]').first().getAttribute('src')
        assert(file)
        builds.add(file)
        const samples=await page.evaluate(()=>(window as unknown as Inspector).samples)
        assert.deepEqual(errors,[])
        for(const sample of samples){
          const target=targets[sample.index]
          const measured=1-(sample.white-sample.black)/255
          const expected=target.alpha*sample.visibility
          const deviation=Math.abs(expected-measured)
          console.log(line,quality,target.post,sample.far?'远景':'近景',expected.toFixed(4),measured.toFixed(4))
          assert.equal(sample.error,0)
          records.push({line,quality,at,...target,...sample,measured,expected,deviation})
        }
      }catch(error){
        const pending=await page.evaluate(()=>(window as unknown as Inspector).pending)
        console.error(line,quality,pending,errors.slice(0,3))
        throw error
      }finally{await page.close()}
    }
  }
}finally{await browser.close()}
assert.equal(builds.size,1)
const far=records.filter(row=>row.far).length
const maximum=Math.max(...records.map(row=>row.deviation))
console.log('共检查',records.length,'个柱脚，远景',far,'最大偏差',maximum)
assert(maximum<.02,'桥墩与公路的实绘透明度不一致')
if(report){
  assert(far>0 && far<records.length)
  await Bun.write('docs/road-network/fade-browser.json',
    JSON.stringify({build:[...builds][0],count:records.length,far,maximum,records},null,2)+'\n')
}
