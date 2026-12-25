#!/usr/bin/env bun
/** 直接读取地面着色器在航片交界两边的颜色。用同一镜头交替启用和禁用邻图过渡。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {chromium} from 'playwright-core'
import type {Mesh,PerspectiveCamera,Scene,ShaderMaterial,Vector4} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {fullTrip,lines} from '../src/game/network'
import type {GeoTile} from '../src/world/street-projection'
import {groundAt} from '../src/world/street-projection'
import {Track} from '../src/world/track'

type Seam={
  tiles:[string,string]
  slots:[number,number]
  x:number
  z:number
  y:number
  dx:number
  dz:number
  distance:number
}
type Result={median:number;p90:number;count:number;error:number}
interface Monitor extends Window {
  __THREE_DEVTOOLS__:EventTarget
  soil:Result[]
}

function sharedEdge(id:string,tiles:Record<string,GeoTile>,track:Track){
  let best:Seam|undefined
  let score=Infinity
  const samples=[]
  for(let distance=30;distance<track.length-30;distance+=60){
    if(track.daylight(distance)>.9)samples.push({distance,...track.frame(distance)})
  }
  for(const [name,tile] of Object.entries(tiles)){
    const [col,row]=name.split('-').map(Number)
    const {c}=tile
    for(const east of [false,true]){
      const other=east?(col+1)+'-'+row:col+'-'+(row+1)
      if(!tiles[other])continue
      const a=east?2:4
      const w=c[6]-c[a],h=c[7]-c[a+1],length=Math.hypot(w,h)
      const dx=w/length,dz=h/length
      for(const sample of samples){
        const u=Math.max(.08,Math.min(.92,((sample.x-c[a])*dx+(sample.z-c[a+1])*dz)/length))
        const x=c[a]+w*u,z=c[a+1]+h*u
        const reach=Math.hypot(x-sample.x,z-sample.z)
        if(reach>565||reach>score)continue
        const side=east?1:-1
        const before=groundAt(tile,x-dz*side,z+dx*side)
        const after=groundAt(tiles[other],x+dz*side,z-dx*side)
        if(before===undefined||after===undefined)continue
        const cost=reach+Math.abs(after-before)*180+(before<1.5?150:0)
        if(cost>=score)continue
        score=cost
        best={tiles:[name,other],slots:east?[1,0]:[3,2],x,z,y:(before+after)*.5,dx,dz,distance:sample.distance}
      }
    }
  }
  if(id==='dl202'){
    const {c}=tiles['27446-12538']
    const length=Math.hypot(c[2]-c[0],c[3]-c[1])
    const dx=(c[2]-c[0])/length,dz=(c[3]-c[1])/length
    best={tiles:['27446-12537','27446-12538'],slots:[3,2],x:c[0]+.707*dx*length,z:c[1]+.707*dz*length,
      y:34,dx,dz,distance:track.distanceAt(7600)}
  }
  assert(best,id+' 未找到轨旁共享地形边')
  return best
}

function watch({key,save,edge}:{key:string;save:string;edge:Seam}){
  const host=window as unknown as Monitor
  localStorage.setItem(key,save)
  const hook=host.__THREE_DEVTOOLS__=new EventTarget()
  host.soil=[]
  hook.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const before=scene.onBeforeRender,after=scene.onAfterRender
    let frames=0,rendering=false
    const masks:{mask:Vector4;original:Vector4}[]=[]
    scene.onBeforeRender=function(renderer,sc,camera,...args){
      before.call(this,renderer,sc,camera,...args)
      if(renderer.getRenderTarget()||renderer.domElement.id!=='world')return
      if(++frames<42||host.soil.length>=2)return
      if(!masks.length){
        const found:Vector4[]=[]
        sc.traverseVisible(object=>{
          if(!object.name.startsWith('地形 '))return
          const index=edge.tiles.indexOf(object.name.slice(3))
          if(index<0)return
          const u=((object as Mesh).material as ShaderMaterial).uniforms
          if(u.sharedEdges?.value.getComponent(edge.slots[index])===1)found[index]=u.sharedEdges.value
        })
        if(!found[0]||!found[1])return
        for(const mask of found)masks.push({mask,original:mask.clone()})
      }
      // 隔离两片地面。停车车辆或大楼遮挡不能让地面接缝误判为平滑。
      sc.traverseVisible(object=>{
        if((object as Mesh).isMesh&&!edge.tiles.some(name=>object.name==='地形 '+name))object.visible=false
      })
      for(const {mask,original} of masks){
        if(!host.soil.length)mask.setScalar(0)
        else mask.copy(original)
      }
      const c=camera as PerspectiveCamera
      c.position.set(edge.x,edge.y+42,edge.z)
      c.up.set(edge.dz,0,-edge.dx)
      c.lookAt(edge.x,edge.y,edge.z)
      c.fov=22
      c.updateProjectionMatrix()
      c.updateMatrixWorld(true)
      rendering=true
    }
    scene.onAfterRender=function(renderer,sc,camera,...args){
      after.call(this,renderer,sc,camera,...args)
      if(renderer.getRenderTarget()||!rendering||renderer.domElement.id!=='world')return
      rendering=false
      const gl=renderer.getContext()
      const differences=[]
      const pixel=new Uint8Array(4)
      const point=camera.position.clone()
      for(let i=-120;i<=120;i++){
        let delta=0
        const color:number[]=[]
        for(const t of [-.08,.08]){
          const along=i*.125
          point.set(edge.x+along*edge.dx-t*edge.dz,edge.y,edge.z+along*edge.dz+t*edge.dx).project(camera)
          const x=Math.floor((point.x*.5+.5)*gl.drawingBufferWidth),y=Math.floor((point.y*.5+.5)*gl.drawingBufferHeight)
          gl.readPixels(x,y,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
          for(let j=0;j<3;j++){
            if(t<0)color.push(pixel[j])
            else delta+=Math.abs(pixel[j]-color[j])
          }
        }
        differences.push(delta/3)
      }
      differences.sort((a,b)=>a-b)
      host.soil.push({median:+differences[120].toFixed(3),p90:+differences[216].toFixed(3),
        count:differences.length,error:gl.getError()})
    }
  })
}

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const report=process.argv.includes('--report')
assert(!report||!selected.length)
const browser=await chromium.launch({channel:'chrome',headless:true})
const records=[]
const builds=new Set<string>()
try{
  for(const {id,stations} of lines){
    if(stations.every(t=>t.type==='tunnel')||selected.length&&!selected.includes(id))continue
    const map=await fetch(new URL('/api/scenes/'+id+'.gz',endpoint))
    assert(map.ok)
    const {tiles}=JSON.parse(gunzipSync(await map.bytes()).toString()) as {tiles:Record<string,GeoTile>}
    const fleet=new Fleet()
    assert(fleet.assign(fullTrip(id)))
    fleet.trains=[fleet.active]
    fleet.setWeather('summer','clear')
    const track=new Track(fleet.active)
    const edge=sharedEdge(id,tiles,track)
    const current=fleet.active.stops.findIndex(stop=>stop.distance>edge.distance)-1
    assert(current>=0)
    Object.assign(fleet.active.state,{current,position:edge.distance,phase:'driving',speed:0,auto:false,power:0,door:0})
    for(const quality of ['high','low']){
      Object.assign(fleet.options,{quality,sound:false,motion:false,rate:1,camera:'front',mapFolded:true})
      const page=await browser.newPage({viewport:{width:1280,height:800}})
      const errors:string[]=[]
      page.on('pageerror',err=>errors.push(err.message))
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
      page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
      try{
        await page.addInitScript(watch,{key:SAVE_KEY,save:fleet.serialize(),edge})
        await page.goto(endpoint,{waitUntil:'domcontentloaded'})
        await page.waitForFunction(()=>(window as unknown as Monitor).soil.length===2,null,{timeout:35000})
        const [raw,joined]=await page.evaluate(()=>(window as unknown as Monitor).soil)
        const build=await page.locator('script[type="module"][src]').first().getAttribute('src')
        assert(build)
        builds.add(build)
        assert.deepEqual(errors,[])
        assert.equal(joined.error+raw.error,0)
        assert.equal(joined.count,241)
        console.log(id,quality,edge.tiles.join(' / '),raw.median,joined.median,joined.p90)
        if(id==='dl202')assert(joined.median<3&&joined.median<raw.median/2,'学苑广场两侧地面色差过大')
        records.push({id,quality,edge,raw,joined})
      }finally{await page.close()}
    }
  }
}finally{await browser.close()}
assert.equal(builds.size,1)
if(report){
  const summary={build:[...builds][0],views:records.length,pairs:records.reduce((n,r)=>n+r.joined.count,0),records}
  await Bun.write('docs/road-network/soil.json',JSON.stringify(summary,null,2)+'\n')
}
