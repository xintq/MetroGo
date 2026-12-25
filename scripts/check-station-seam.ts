#!/usr/bin/env bun
/** 取果园物流枢纽的默认鸟瞰。直接在 WebGL 画布上测量跨卫星网格和地类网格的接缝。 */
import * as T from 'three'
import {chromium} from 'playwright-core'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {strict as assert} from 'node:assert'
import {Fleet,SAVE_KEY} from '../src/game/fleet.ts'
import {fullTrip} from '../src/game/network.ts'
import {areaOf} from '../src/world/street-data.ts'
import {stationViaduct,type SurfaceRail} from '../src/world/overground.ts'
import {terrainHeight,type GeoTile} from '../src/world/street-projection.ts'
import {gridElevation} from '../src/world/terrain-grid.ts'
import {stationRoads,type RoadSurface} from '../src/world/station-roads.ts'
import {cityCrowns,cityTreeType} from '../src/world/chongqing-trees.ts'

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const fleet=new Fleet()
fleet.assign(fullTrip('cq4'))
const train=fleet.active
const station=train.stops.find(s=>s.name==='果园物流枢纽')!
Object.assign(train.state,{current:station.index,phase:'arrived',position:station.distance,speed:0,held:true})
fleet.setWeather('summer','clear')
Object.assign(fleet.options,{motion:false,sound:false,mapFolded:true,camera:'street',quality:'high',day:'sun'})
const place=areaOf(train.line,station).point
const data=JSON.parse(gunzipSync(readFileSync('public/api/places/'+place+'.gz')).toString()) as {
  tiles:Record<string,GeoTile>; elevation:number; rail:SurfaceRail
}
const plants=JSON.parse(gunzipSync(readFileSync('public/api/parks/'+place+'.gz')).toString()) as Record<string,Pick<GeoTile,'cnExclude'>>
const rows=stationViaduct(data.rail,data.tiles)
const index=rows.findIndex(t=>t[3]===0)
const yaw=Math.atan2(rows[index-1][0]-rows[index+1][0],rows[index-1][2]-rows[index+1][2])
const [x,y,z]=rows[index]
const platform=station.right?-2.25:-6.1
const altitude=Math.max(y,terrainHeight(data.tiles,x,z)+8)
function camera(w:number,h:number){
  const cam=new T.PerspectiveCamera(53,w/h,.05,12000)
  const radius=228,pitch=.906
  cam.position.set(radius*Math.cos(pitch)*Math.sin(.19),data.elevation+radius*Math.sin(pitch),radius*Math.cos(pitch)*Math.cos(.19))
  cam.lookAt(new T.Vector3(x+Math.cos(yaw)*platform,altitude+9.6,z-Math.sin(yaw)*platform))
  cam.updateMatrixWorld(true)
  return cam
}

// 默认镜头从树冠上方看向道路，只有冠心和路面的屏幕投影相交。根部到实际三角网的距离单独判断。
function inspectTrees(cam:T.PerspectiveCamera){
  const road:RoadSurface={xyz:[],uv:[],lanes:[],indices:[]}
  stationRoads(data.tiles,road)
  const point=(k:number)=>new T.Vector3().fromArray(road.xyz,k*3)
  const vertex=new T.Vector3()
  for(const [east,south] of [[141,-159],[217,-77]]){
    const block=Object.keys(data.tiles).find(key=>data.tiles[key].t.some(t=>t[0]===east && t[2]===south))!
    const tile=data.tiles[block]
    const slot=tile.t.findIndex(t=>t[0]===east && t[2]===south)
    assert(!plants[block]?.cnExclude?.street?.includes(slot))
    const [a,b,c,h]=tile.t[slot]
    const form=cityTreeType(a,c,b,h,true)
    const radius=cityCrowns[form].radius*1.07*h
    const base=new T.Vector3(a,0,c)
    const tip=new T.Vector3(a,b+h*cityCrowns[form].top,c)
    const ray=new T.Ray(cam.position,tip.clone().sub(cam.position).normalize())
    let gap=Infinity,occludes=false
    for(let i=0;i<road.indices.length;i+=3){
      const p=point(road.indices[i]),q=point(road.indices[i+1]),r=point(road.indices[i+2])
      const hit=ray.intersectTriangle(p,q,r,false,vertex)
      if(hit && cam.position.distanceTo(hit)>cam.position.distanceTo(tip))occludes=true
      const tri=new T.Triangle(p.setY(0),q.setY(0),r.setY(0))
      gap=Math.min(gap,tri.closestPointToPoint(base,vertex).distanceTo(base))
    }
    console.log('树根坐标',east,south,'距路缘',+gap.toFixed(2),'米，冠幅半径上限',+radius.toFixed(2),'米，冠心投影与路面相交',occludes)
    assert(gap>radius+.5 && occludes)
  }
}
const client=await chromium.launch({channel:'chrome',headless:true})
try{
  const page=await client.newPage({viewport:{width:1366,height:840}})
  const errors:string[]=[]
  page.on('pageerror',err=>errors.push(err.message))
  page.on('console',message=>{
    if(message.type()==='error' || /拼合失败|Shader Error|未能载入/.test(message.text()))errors.push(message.text())
  })
  page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
  await page.addInitScript(([k,save])=>localStorage.setItem(k,save),[SAVE_KEY,fleet.serialize()])
  await page.goto(endpoint,{waitUntil:'domcontentloaded'})
  await page.waitForSelector('#game[data-rendered]')
  await page.locator('#street-mode').click()
  await page.waitForSelector('#neighborhood[data-mode="aerial"]')
  await page.waitForSelector('#street-status',{state:'hidden',timeout:15000})
  await page.waitForTimeout(2110)
  const [w,h]=await page.evaluate(()=>{
    const gl=document.querySelector<HTMLCanvasElement>('#world')!.getContext('webgl2')!
    return [gl.drawingBufferWidth,gl.drawingBufferHeight]
  })
  const cam=camera(w,h)
  inspectTrees(cam)
  const tile=data.tiles['14-13049-6779']
  const stride=Math.round(Math.sqrt(tile.e.length)),c=tile.c
  const samples:[number,number][]=[]
  for(let i=0;i<stride-1;i++)for(let j=0;j<175;j++){
    const fraction=j/175,u=(i+fraction)/(stride-1)
    const x=c[4]+(c[6]-c[4])*u,z=c[5]+(c[7]-c[5])*u
    const location=new T.Vector3(x,gridElevation(tile,u,1),z)
    const hit=location.project(cam)
    if(Math.abs(hit.x)>.995 || Math.abs(hit.y)>.94)continue
    samples.push([Math.round(w*(1+hit.x)/2),Math.floor(h*(1+hit.y)/2)])
  }
  assert(samples.length>900)
  const result=await page.evaluate(async({w,h,samples})=>{
    const gl=document.querySelector<HTMLCanvasElement>('#world')!.getContext('webgl2')!
    const pixels=new Uint8Array(w*h*4)
    await new Promise(resolve=>requestAnimationFrame(resolve))
    gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
    const difference=(a:number,b:number)=>[0,1,2].reduce((n,c)=>n+Math.abs(pixels[a+c]-pixels[b+c]),0)/3
    const steps=samples.map(([x,y])=>{
      const i=4*(y*w+x)
      return Math.max(difference(i-4*w,i),difference(i,i+4*w))
    }).sort((a,b)=>a-b)
    const q=(p:number)=>+(steps[Math.floor(p*steps.length)]).toFixed(2)
    return {samples:samples.length,median:q(.5),p75:q(.75),p95:q(.95),gl:gl.getError()}
  },{w,h,samples})
  console.log('果园物流枢纽的地块接缝',JSON.stringify(result))
  assert.equal(result.gl,0)
  assert(result.median>0 && result.median<=2 && result.p75<=4)
  assert.deepEqual(errors,[])
}finally{
  await client.close()
}
