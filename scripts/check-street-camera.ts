#!/usr/bin/env bun
/** 金通大道的斜视回归。切换临时检查机位，比较天空刚画完与地景画完的同一批像素。 */
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'
import type {Mesh,PerspectiveCamera,Scene,WebGLRenderer} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {fullTrip} from '../src/game/network'
import {Track} from '../src/world/track'

interface Capture {changed:number;probes:number;error:number}
interface CameraCheck extends Window {
  __THREE_DEVTOOLS__:EventTarget
  samples:Capture[]
  inspectStreets:boolean
  drivingFrames:number
}

function inspect({key,save}:{key:string;save:string}){
  localStorage.setItem(key,save)
  const host=window as unknown as CameraCheck
  host.samples=[]
  host.drivingFrames=0
  const hook=host.__THREE_DEVTOOLS__=new EventTarget()
  // 道路、汽车和路旁绿地上的八处已知落点。原先用前窗的射线裁掉了侧方六处地面。
  const positions=[[945,215],[1000,190],[1029,239],[1080,225],[1115,200],[1118,266],[1150,265],[1058,272]]
  function pixels(renderer:WebGLRenderer){
    const gl=renderer.getContext()
    const result=new Uint8Array(4*positions.length)
    for(const [index,[x,y]] of positions.entries()){
      const u=Math.floor((x+.5)*gl.drawingBufferWidth/1280)
      const v=gl.drawingBufferHeight-1-Math.floor((y+.5)*gl.drawingBufferHeight/546)
      gl.readPixels(u,v,1,1,gl.RGBA,gl.UNSIGNED_BYTE,result.subarray(index*4,index*4+4))
    }
    return result
  }
  hook.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const before=scene.onBeforeRender,after=scene.onAfterRender
    let active=false,sky:Uint8Array|undefined
    scene.onBeforeRender=function(renderer,stage,camera,...args){
      before.call(this,renderer,stage,camera,...args)
      if(renderer.getRenderTarget() || !stage.children.some(o=>o.userData.line==='cq6'))return
      active=host.inspectStreets && host.drivingFrames%2===0 && host.samples.length<5
      if(!active)return
      const view=camera as PerspectiveCamera
      view.position.set(-15778.9,262,-17981.4)
      view.fov=52
      view.updateProjectionMatrix()
      view.lookAt(-15784.9,245,-17991.4)
      view.updateMatrixWorld(true)
      const dome=stage.children.find(node=>node.renderOrder===-10) as Mesh
      const drawn=dome.onAfterRender
      dome.onAfterRender=function(driver,...rest){
        drawn.call(this,driver,...rest)
        if(driver.getRenderTarget())return
        sky=pixels(driver)
        dome.onAfterRender=drawn
      }
    }
    scene.onAfterRender=function(renderer,stage,camera,...args){
      after.call(this,renderer,stage,camera,...args)
      if(renderer.getRenderTarget() || !stage.children.some(o=>o.userData.line==='cq6'))return
      host.drivingFrames++
      if(!active || !sky)return
      const paint=pixels(renderer)
      let changed=0
      for(let k=0;k<paint.length;k+=4){
        const delta=Math.abs(sky[k]-paint[k])+Math.abs(sky[k+1]-paint[k+1])+Math.abs(sky[k+2]-paint[k+2])
        if(delta>24)changed++
      }
      host.samples.push({changed,probes:positions.length,error:renderer.getContext().getError()})
      sky=undefined
    }
  })
}

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const fleet=new Fleet()
assert(fleet.assign(fullTrip('cq6')))
fleet.trains=[fleet.active]
fleet.setWeather('summer','clear')
const track=new Track(fleet.active)
const position=track.distanceAt(32414.6)
const current=fleet.active.stops.findIndex(stop=>stop.distance>position)-1
assert(current>=0)
Object.assign(fleet.active.state,{current,position,phase:'driving',speed:0,auto:false,power:0,door:0})
Object.assign(fleet.options,{quality:'high',sound:false,motion:false,rate:1,camera:'front',mapFolded:true})
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  const page=await browser.newPage({viewport:{width:1280,height:800},deviceScaleFactor:1})
  const errors:string[]=[]
  page.on('pageerror',err=>errors.push(err.message))
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
  page.on('response',response=>{
    if(response.status()>=400 || response.url().includes('tram-terminals-'))errors.push(response.url())
  })
  await page.addInitScript(inspect,{key:SAVE_KEY,save:fleet.serialize()})
  await page.goto(endpoint,{waitUntil:'domcontentloaded'})
  await page.waitForSelector('#game[data-rendered][data-view=front]',{timeout:40000})
  await page.waitForFunction(()=>(window as unknown as CameraCheck).drivingFrames>30)
  await page.evaluate(()=>{(window as unknown as CameraCheck).inspectStreets=true})
  await page.waitForFunction(()=>(window as unknown as CameraCheck).samples.length===5)
  const samples=await page.evaluate(()=>(window as unknown as CameraCheck).samples)
  const build=await page.locator('script[type="module"][src]').first().getAttribute('src')
  assert.deepEqual(errors,[])
  for(const entry of samples){
    assert.equal(entry.error,0)
    assert.equal(entry.changed,entry.probes,'金通大道斜视时地面被错误裁切 '+JSON.stringify(samples))
  }
  console.log('金通大道前窗和斜视交替绘制通过',samples)
  if(process.argv.includes('--report')){
    await Bun.write('docs/road-network/camera.json',JSON.stringify({build,line:'cq6',at:32414.6,samples},null,2)+'\n')
  }
}finally{
  await browser.close()
}
