#!/usr/bin/env bun
/** 在游戏原始的车外镜头取样。只保留车漆和标识的统计值，不读玩家存档或生成截图。 */
import {strict as assert} from 'node:assert'
import type {InstancedMesh,Scene} from 'three'
import {chromium} from 'playwright-core'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {fullTrip} from '../src/game/network'

interface Region {
  total:number;white:number;blue:number;red:number;low:number;high:number;edge:number
}
interface PaintWindow extends Window {
  __THREE_DEVTOOLS__:EventTarget
  readPaint?:boolean
  tones?:Record<string,Region>
}

function install([key,save]:string[]){
  localStorage.setItem(key,save)
  const host=window as unknown as PaintWindow
  const events=new EventTarget()
  host.__THREE_DEVTOOLS__=events
  events.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const previous=scene.onAfterRender
    scene.onAfterRender=function(renderer,scene,camera,...args){
      previous.call(this,renderer,scene,camera,...args)
      if(!host.readPaint || renderer.getRenderTarget() || renderer.domElement.id!=='world')return
      let closest=Infinity
      const gl=renderer.getContext()
      const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight
      const pixels=new Uint8Array(w*h*4)
      gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      scene.traverseVisible(node=>{
        const mesh=node as InstancedMesh
        if(!mesh.isInstancedMesh || Array.isArray(mesh.material))return
        if(!/^列车实拍 sy9-front-\d+-true$/.test(mesh.material.name))return
        const local=mesh.matrixWorld.clone()
        mesh.getMatrixAt(0,local)
        local.premultiply(mesh.matrixWorld)
        const vertex=mesh.geometry.getAttribute('position')
        const spot=mesh.position.clone()
        const distance=spot.fromBufferAttribute(vertex,0).applyMatrix4(local).distanceTo(camera.position)
        if(distance>=closest)return
        closest=distance
        // 由车头双曲面实际顶点投影，避免把站台墙面、圆肩侧墙或驾驶员计入采样。
        function region(left:number,top:number,right:number,bottom:number){
          const value={total:0,white:0,blue:0,red:0,low:255,high:0,edge:0}
          const cols=52,rows=56
          const p=spot.clone(),q=spot.clone()
          for(let j=Math.ceil(top*rows);j<bottom*rows;j++){
            let last=-1
            for(let k=0;k<=60;k++){
              const x=cols*(left+(right-left)*k/60)
              const index=j*(cols+1)+Math.floor(x)
              p.fromBufferAttribute(vertex,index).lerp(q.fromBufferAttribute(vertex,index+1),x%1)
              p.applyMatrix4(local).project(camera)
              const u=Math.floor((p.x+1)*w*.5),v=Math.floor((p.y+1)*h*.5)
              if(u<0 || v<0 || u>=w || v>=h)continue
              const n=(v*w+u)*4
              const r=pixels[n],g=pixels[n+1],b=pixels[n+2]
              const light=.21*r+.72*g+.07*b
              value.total++
              if(Math.min(r,g,b)>110)value.white++
              if(b>r+22 && b>g+13)value.blue++
              if(r>g+35 && r>b+35)value.red++
              value.low=Math.min(value.low,light)
              value.high=Math.max(value.high,light)
              if(last>=0)value.edge=Math.max(value.edge,Math.abs(last-light))
              last=light
            }
          }
          return value
        }
        host.tones={
          left:region(.053,.151,.117,.527),right:region(.883,.151,.947,.527),
          badge:region(.455,.615,.545,.714),number:region(.43,.841,.57,.886),
        }
        host.readPaint=false
      })
    }
  })
}

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const original=process.env.METRO_PREVIOUS_CLIENT
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  for(const distance of [0,540]){
    const fleet=new Fleet()
    fleet.assign(fullTrip('sy9'))
    if(distance)Object.assign(fleet.active.state,{position:distance,current:0,speed:0,phase:'driving',held:true})
    fleet.setWeather('summer','clear')
    Object.assign(fleet.options,{sound:false,camera:'outside',motion:false,quality:'high'})
    const page=await browser.newPage({viewport:{width:1472,height:1120},deviceScaleFactor:2})
    const issues:string[]=[]
    page.on('pageerror',err=>issues.push(err.message))
    page.on('response',resp=>{if(resp.status()>=400)issues.push(resp.url())})
    if(original){
      const html=await Bun.file(original+'/index.html').text()
      await page.route(endpoint,route=>route.fulfill({contentType:'text/html',body:html}))
      await page.route('**/assets/*',async route=>{
        const file=new URL(route.request().url()).pathname.split('/').at(-1)!
        const asset=Bun.file(original+'/assets/'+file)
        await route.fulfill({contentType:asset.type,body:Buffer.from(await asset.arrayBuffer())})
      })
    }
    await page.addInitScript(install,[SAVE_KEY,fleet.serialize()])
    await page.goto(endpoint,{waitUntil:'networkidle'})
    await page.waitForSelector('#game[data-rendered][data-view="outside"]')
    await page.waitForTimeout(740)
    await page.evaluate(()=>{(window as unknown as PaintWindow).readPaint=true})
    await page.waitForFunction(()=>!!(window as unknown as PaintWindow).tones)
    const result=await page.evaluate(()=>(window as unknown as PaintWindow).tones!)
    console.log(JSON.stringify({distance,...result}))
    await page.context().close()
    assert.deepEqual(issues,[])
    if(original)continue
    for(const paint of [result.left,result.right]){
      assert(paint.total>=1000)
      assert.equal(paint.white,0)
      assert(paint.blue>.96*paint.total)
    }
    assert(result.badge.red>12 && result.number.white>6)
  }
}finally{await browser.close()}
