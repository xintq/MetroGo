#!/usr/bin/env bun
/** 在游戏 WebGL 帧上采样中央黄线、虚线及外边线。每个方向单独对准实铺宽度。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import type {PerspectiveCamera,Scene} from 'three'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {fullTrip} from '../src/game/network'
import {Track} from '../src/world/track'
import {avenueSection,detachedRails} from '../src/world/tram-avenue'
import type {Road} from '../src/world/roads'
import {pavedSection} from './geo/road_surface/fade-contacts'
import {streetScene} from './geo/road_surface/rendered'

const sites=[
  // 低画质下两幅黄海东路分属近景和远景。另取近轨的辽河东路核对两向全部标线。
  {id:'dl3',name:'黄海东路',at:34312,sections:[[2548,23],[2549,50]],lowDistant:[2548]},
  {id:'dl3',name:'辽河东路',at:41232,sections:[[2352,36],[2351,256]]},
  {id:'dl12',name:'新城大街',at:25870,sections:[[616,136],[615,291]]},
  {id:'dl202',name:'黄浦路',at:8163,sections:[[8,276],[7,50]]},
  {id:'qd13',name:'滨海大道',at:32503,sections:[[423,795],[422,294]]},
  {id:'cq1',name:'大学城东路',at:35102,sections:[[623,171],[622,138]]},
  {id:'sy3',name:'沈阳绕城高速',at:16291,sections:[[125,110],[123,55]]},
  // 同向匝道口只续画主路的两条虚线。大堤路反向主路还跨过一个编号边界。
  {id:'sy3',name:'大堤路快速路',at:13450,sections:[[218,35],[223,4]],merge:true},
  {id:'sy3',name:'大堤路快速路',at:13450,sections:[[218,45],[222,132]],merge:true,lowDistant:[218,222]},
  {id:'cq6',name:'通江大道',at:3736,sections:[[2090,8]],merge:true},
  {id:'cq6b',name:'通江大道',at:920,sections:[[8,8]],merge:true},
  {id:'cq3',name:'红锦大道',at:32289,sections:[[2896,22]],merge:true},
]
type Point=[number,number,number]
type Marking='yellow'|'dash'|'edge'
interface Stripe {kind:Marking;points:Point[]}
interface Target {road:number;center:Point;up:Point;stripes:Stripe[]}
interface PixelCount {kind:Marking|'asphalt';paint:number;total:number}
interface Result {road:number;distant:boolean;colors:PixelCount[];errors:number}
interface Host extends Window {__THREE_DEVTOOLS__:EventTarget;tests:Result[]}

function target(roads:Road[],name:string,[row,index]:number[]):Target{
  const road=roads[row]
  assert(road.one && road.lanes>=2 && road.name===name && road.rank>=3,name+' 道路编号改变')
  const middle=pavedSection(road,index)
  const stripes:Stripe[]=Array.from({length:road.lanes+1},(_,i)=>({
    kind:i===0?'yellow':i===road.lanes?'edge':'dash',points:[],
  }))
  const start=Math.max(0,index-12)
  let first=start
  for(let n=-32;n<=32;n++){
    const meter=middle.distance+n*.25
    while(road.points[5*(first+1)+3]*.01<meter)first++
    assert(first+1<road.points.length/5)
    const a=pavedSection(road,first),b=pavedSection(road,first+1)
    const t=(meter-a.distance)/(b.distance-a.distance)
    assert(t>=0 && t<=1)
    for(let i=0;i<stripes.length;i++){
      const offset=(half:number)=>i===0?.207-half:i===road.lanes?half-.207:(i*2/road.lanes-1)*half
      const from=offset(a.half),to=offset(b.half)
      stripes[i].points.push([
        (1-t)*(a.x+a.rightX*from)+t*(b.x+b.rightX*to),
        (1-t)*a.y+t*b.y,
        (1-t)*(a.z+a.rightZ*from)+t*(b.z+b.rightZ*to),
      ])
    }
  }
  return {road:row,center:[middle.x,middle.y,middle.z],up:[middle.rightZ,0,-middle.rightX],stripes}
}

/** 学苑广场外侧的黄浦路由电车街道单独铺成双向六车道，标线和地面车辆共用它的测绘轴线。 */
function avenueTarget(track:Track,position:number,reference:Target):Target{
  assert(detachedRails(track.chainage(position)))
  const axis=avenueSection(track,position)
  const [x,,z]=reference.center
  const side=Math.sign((x-axis.x)*axis.rightX+(z-axis.z)*axis.rightZ)
  const stripes=reference.stripes.map(({kind},i):Stripe=>{
    const points:Point[]=[]
    for(let n=-32;n<=32;n++){
      const current=avenueSection(track,position+n*.25)
      const width=kind==='yellow'?.104:kind==='edge'?current.half-.207:current.half*i/3
      points.push([current.x+side*width*current.rightX,current.y,current.z+side*width*current.rightZ])
    }
    return {kind,points}
  })
  return {road:reference.road,center:[axis.x,axis.y,axis.z],up:[axis.rightZ,0,-axis.rightX],stripes}
}

function watch({id,key,save,targets,remote}:{id:string;key:string;save:string;targets:Target[];remote:number[]}){
  localStorage.setItem(key,save)
  const host=window as unknown as Host
  host.tests=[]
  const hook=host.__THREE_DEVTOOLS__=new EventTarget()
  hook.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const before=scene.onBeforeRender,after=scene.onAfterRender
    let frames=0,active=false
    scene.onBeforeRender=function(renderer,stage,camera,...args){
      before.call(this,renderer,stage,camera,...args)
      if(renderer.getRenderTarget() || !stage.children.some(child=>child.userData.line===id))return
      if(++frames<38 || host.tests.length===targets.length)return
      // 只临时隔离实景路面，保留原 WebGL 材质与画质，不让经过的汽车遮住标线。
      stage.traverseVisible(obj=>{
        if(obj.name==='沿线实景路网')obj.layers.enable(30)
        if(obj.name==='远景接续道路')obj.layers.enable(28)
      })
      const {center,up,road}=targets[host.tests.length]
      const view=camera as PerspectiveCamera
      view.layers.set(remote.includes(road)?28:30)
      view.position.set(center[0],center[1]+20,center[2])
      view.near=.1
      view.far=33
      view.fov=53
      view.up.set(...up)
      view.lookAt(...center)
      view.updateProjectionMatrix()
      view.updateMatrixWorld(true)
      active=true
    }
    scene.onAfterRender=function(renderer,stage,camera,...args){
      after.call(this,renderer,stage,camera,...args)
      if(!active || renderer.getRenderTarget())return
      active=false
      const {road,stripes}=targets[host.tests.length]
      const distant=remote.includes(road)
      const gl=renderer.getContext()
      const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight
      const rgba=new Uint8Array(4*w*h)
      gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,rgba)
      const pos=camera.position.clone()
      const colors=stripes.map(({kind,points}):PixelCount=>{
        let paint=0
        for(const xyz of points){
          pos.set(...xyz).project(camera)
          const x=Math.floor((pos.x+1)*w*.5),y=Math.floor((pos.y+1)*h*.5)
          if(x<2 || x>w-3 || y<2 || y>h-3)throw Error('标线样本超出相机范围')
          let found=false
          for(let u=x-1;u<=x+1;u++)for(let v=y-1;v<=y+1;v++){
            const i=4*(u+v*w),r=rgba[i],g=rgba[i+1],b=rgba[i+2]
            const yellow=r>166 && g>126 && g-b>42 && r-b>85
            const white=Math.min(r,g,b)>170 && Math.abs(r-b)<30
            // 远景取消细线，所有对应的位置都应命中连续灰色路面，不能透出天色。
            const asphalt=r>45 && r<155 && Math.max(r,g,b)-Math.min(r,g,b)<22
            if(distant?asphalt:kind==='yellow'?yellow:white)found=true
          }
          if(found)paint++
        }
        return {kind:distant?'asphalt':kind,paint,total:points.length}
      })
      host.tests.push({road,distant,colors,errors:gl.getError()})
      camera.up.set(0,1,0)
    }
  })
}

const api=process.env.METRO_DIR??'public/api'
const plans=process.env.METRO_PAVING??join(api,'paving')
const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const report=process.argv.includes('--report')
assert(!report || !selected.length)
const browser=await chromium.launch({channel:'chrome',headless:true})
const records=[]
const builds=new Set<string>()
try{
  for(const {id,name,at,sections,lowDistant,merge} of sites){
    if(selected.length && !selected.includes(id))continue
    const {roads}=await streetScene(id,join(api,'scenes'),plans)
    const fleet=new Fleet()
    assert(fleet.assign(fullTrip(id)))
    fleet.trains=[fleet.active]
    fleet.setWeather('summer','clear')
    const track=new Track(fleet.active)
    const position=track.distanceAt(at)
    const targets=sections.map(item=>{
      const alignment=target(roads,name,item)
      if(merge)alignment.stripes=alignment.stripes.filter(mark=>mark.kind==='dash')
      return id==='dl202' && detachedRails(at)?avenueTarget(track,position,alignment):alignment
    })
    const current=fleet.active.stops.findIndex(stop=>stop.distance>position)-1
    assert(current>=0 && track.daylight(position)>0,id+' 采样点不在明线')
    Object.assign(fleet.active.state,{current,position,phase:'driving',speed:0,auto:false,power:0,door:0})
    for(const quality of ['high','low']){
      const page=await browser.newPage({viewport:{width:1080,height:720}})
      const errors:string[]=[]
      page.on('pageerror',error=>errors.push(error.message))
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
      page.on('response',response=>{if(response.status()>=400)errors.push(response.url())})
      try{
        Object.assign(fleet.options,{quality,sound:false,motion:false,rate:1,camera:'front',mapFolded:true})
        const remote=quality==='low'?(lowDistant??[]):[]
        await page.addInitScript(watch,{id,key:SAVE_KEY,save:fleet.serialize(),targets,remote})
        await page.goto(process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/',{waitUntil:'domcontentloaded'})
        await page.waitForFunction(count=>(window as unknown as Host).tests.length===count,targets.length,{timeout:35000})
        const values=await page.evaluate(()=>(window as unknown as Host).tests)
        const file=await page.locator('script[type="module"][src]').first().getAttribute('src')
        assert(file)
        builds.add(file)
        assert.deepEqual(errors,[])
        for(const sample of values){
          console.log(id,name,quality,sample.road,sample.colors.map(mark=>mark.paint))
          assert.equal(sample.errors,0)
          for(const {kind,paint,total} of sample.colors){
            const valid=kind==='asphalt'?paint===total:
              kind==='dash'?paint>=total*.15 && paint<total*.82:paint>=total*.86
            assert(valid,name+' '+sample.road+' '+kind+' 标线实绘异常 '+paint+'/'+total)
          }
          records.push({id,name,quality,at,...sample})
        }
      }finally{await page.close()}
    }
  }
}finally{await browser.close()}
assert.equal(builds.size,1)
const marks=records.flatMap(row=>row.colors)
const summary={build:[...builds][0],directions:records.length,marks:marks.filter(row=>row.kind!=='asphalt').length,
  distant:marks.filter(row=>row.kind==='asphalt').length,
  samples:marks.reduce((count,m)=>count+m.total,0)}
console.log(JSON.stringify(summary))
if(report)await Bun.write('docs/road-network/divider-views.json',JSON.stringify({...summary,records},null,2)+'\n')
