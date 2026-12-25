#!/usr/bin/env bun
/** 直接读取网页已提交的路面顶点和人行桥主梁实例。多幅公路合成一次试驾时，每幅分别计数。 */
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'
import {Group,type InstancedMesh,type Scene} from 'three'
import {join} from 'node:path'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {practiceFleet} from '../src/game/practice'
import {Track} from '../src/world/track'
import {buildStreets} from '../src/world/roads'
import {Materials,release} from '../src/world/primitives'
import {WheelContact} from '../src/world/road-contact'
import {footbridges,footbridgeFrame} from '../src/world/footbridges'
import {roadDecks} from '../src/world/road-overpasses'
import {cacheStreets,streetScene} from './geo/road_surface/rendered'
import {pavedSection} from './geo/road_surface/fade-contacts'

interface Sample {x:number;y:number;z:number}
interface Target {
  way:number
  samples:Sample[]
  beamWidth?:number
}
interface Stats {
  position:number
  frames:number
  gaps:number
  targets:{first:number;last:number;draws:number}[]
}
interface Host {
  __THREE_DEVTOOLS__:EventTarget
  bridgeChecks:Stats
}

function listen({id,targets,stored,key}:{id:string;targets:Target[];stored:string;key:string}){
  localStorage.setItem(key,stored)
  const host=window as unknown as Host
  const registry=host.__THREE_DEVTOOLS__=new EventTarget()
  const records=targets.map(({samples})=>({
    first:-1,last:-1,draws:0,frame:0,matched:0,all:(1<<samples.length)-1,
  }))
  const result=host.bridgeChecks={position:0,frames:0,gaps:0,targets:records}
  const known=new WeakSet()
  const close=(a:number,b:number)=>Math.abs(a-b)<.008
  function match(mesh:InstancedMesh,{samples,beamWidth}:Target){
    const hits:{index:number;bit:number}[]=[]
    if(beamWidth!==undefined){
      if(!mesh.isInstancedMesh || mesh.geometry.type!=='BoxGeometry')return hits
      const [point]=samples
      const matrix=mesh.instanceMatrix.array
      for(let i=0;i<mesh.count*16;i+=16){
        if(!close(matrix[i+12],point.x) || !close(matrix[i+14],point.z))continue
        if(close(matrix[i+13],point.y) && close(matrix[i+5],.256) &&
           close(Math.hypot(matrix[i],matrix[i+2]),beamWidth))hits.push({index:-1,bit:1})
      }
      return hits
    }
    if(mesh.name!=='沿线实景路网' || !mesh.geometry.index)return hits
    // 路口和分幅桥面会拆成不规则三角形。按实绘索引取高，分层核对车道和路缘。
    const v=mesh.geometry.getAttribute('position').array
    const faces=mesh.geometry.index.array
    for(let i=0;i<faces.length;i+=3){
      const a=3*faces[i],b=3*faces[i+1],c=3*faces[i+2]
      const x1=v[b]-v[a],x2=v[c]-v[a],z1=v[b+2]-v[a+2],z2=v[c+2]-v[a+2]
      const area=x1*z2-x2*z1
      if(Math.abs(area)<1e-7)continue
      for(let j=0;j<samples.length;j++){
        const point=samples[j],dx=point.x-v[a],dz=point.z-v[a+2]
        const u=(dx*z2-dz*x2)/area
        if(u<-.00001 || u>1.00001)continue
        const w=(dz*x1-dx*z1)/area
        if(w<-.00001 || u+w>1.00001)continue
        if(close(v[a+1]+(v[b+1]-v[a+1])*u+(v[c+1]-v[a+1])*w,point.y)){
          hits.push({index:i,bit:1<<j})
        }
      }
    }
    return hits
  }
  registry.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    const prepare=scene.onBeforeRender
    scene.onBeforeRender=function(renderer,stage,eye,...rest){
      prepare.call(this,renderer,stage,eye,...rest)
      if(renderer.getRenderTarget() || renderer.domElement.id!=='world')return
      const route=scene.children.find(object=>object.userData.line===id)
      if(!route || !Number.isFinite(route.userData.position))return
      result.position=route.userData.position
      result.frames++
      if(!route.userData.connected)result.gaps++
      route.traverseVisible(obj=>{
        const mesh=obj as InstancedMesh
        if(!mesh.isMesh || known.has(mesh))return
        known.add(mesh)
        const found=records.map((row,i)=>({row,hits:match(mesh,targets[i])})).filter(r=>r.hits.length)
        if(!found.length)return
        const after=mesh.onAfterRender
        mesh.onAfterRender=function(driver,world,camera,geometry,...details){
          after.call(this,driver,world,camera,geometry,...details)
          if(driver.getRenderTarget() || driver.domElement.id!=='world')return
          const part=details[1] as unknown as {start:number;count:number}|null
          for(const {row,hits} of found){
            if(row.frame!==result.frames){
              row.matched=0
              row.frame=result.frames
            }
            if(row.matched===row.all)continue
            for(const {index,bit} of hits){
              if(index>=0 && part && (index<part.start || index>=part.start+part.count))continue
              row.matched|=bit
            }
            if(row.matched!==row.all)continue
            if(!row.draws)row.first=result.position
            row.last=result.position
            row.draws++
          }
        }
      })
    }
  })
}

interface Crossing {name:string;kind:string;from:number;to:number}
interface Guide {lines:{id:string;sections:{under:Crossing[]}[]}[]}
interface Level {id:string;index:number;start:number;way:number;upper:boolean}

async function bridgeSections(id:string){
  const points=new Map<number,Target>()
  const decks=roadDecks[id]
  if(!decks)return points
  const api=process.env.METRO_DIR??'public/api'
  const {roads,tiles}=await streetScene(id,join(api,'scenes'),process.env.METRO_PAVING??join(api,'paving'))
  const materials=new Materials(),ground=new WheelContact()
  cacheStreets(materials,roads)
  for(const [name,tile] of Object.entries(tiles)){
    if(!tile.ways?.some(([n])=>decks[n]))continue
    const group=new Group()
    buildStreets(group,materials,tile,roads,false,false,true)
    ground.add(name,group)
    release(group)
  }
  for(const [key,deck] of Object.entries(decks)){
    const index=Number(key),road=roads[index]
    assert(road.bridge && !road.retired)
    let right=1
    while(right+1<road.points.length/5 && road.points[right*5+3]*.01<deck.at)right++
    const a=pavedSection(road,right-1),b=pavedSection(road,right)
    const t=(deck.at-a.distance)/(b.distance-a.distance)
    assert(t>=0 && t<=1,id+' 交点在桥面外 '+deck.way)
    const axis=a.y+t*(b.y-a.y)
    // 过轨里程处，左右两幅车道的横坡可能不同。中线另与原定纵断面比较。
    const samples=[-.94,-.55,0,.55,.94].map(side=>{
      const x=(a.x+a.half*a.rightX*side)*(1-t)+(b.x+b.half*b.rightX*side)*t
      const z=(a.z+a.half*a.rightZ*side)*(1-t)+(b.z+b.half*b.rightZ*side)*t
      const y=ground.height(x,z,axis)
      assert(y!==undefined,id+' 桥面缺失 '+deck.way+' '+side)
      assert(Math.abs(y-axis)<.008+Math.abs(side)*((1-t)*a.half+t*b.half)*.2,id+' 桥面高程异常 '+deck.way)
      return {x,y,z}
    })
    points.set(index,{way:deck.way,samples})
  }
  materials.dispose()
  return points
}

function markers(id:string,track:Track,cross:Crossing,points:Map<number,Target>,levels:Level[]):Target[]{
  if(cross.kind==='人行天桥'){
    const span=footbridges[id].find(s=>s.name===cross.name)!
    const [a,b]=span.edges
    const {x,y,z}=footbridgeFrame(track,span).local((a+b)*.5,span.deck-.128)
    return [{way:span.way,samples:[{x,y,z}],beamWidth:b-a}]
  }
  return levels.filter(row=>row.id===id && row.upper && Math.floor(row.start)>=cross.from &&
    Math.floor(row.start)<=cross.to).map(({index,way})=>{
    const target=points.get(index)
    assert(target && target.way===way)
    return target
  })
}

const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const guide=await (await fetch(new URL('/api/bridge-guide.json',site))).json() as Guide
const {records:levels}=await Bun.file('docs/map-update/road-overpasses.json').json() as {records:Level[]}
const requested=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const original=new Fleet()
original.options.sound=false
original.options.quality='high'
const stored=original.serialize()
const browser=await chromium.launch({channel:'chrome',headless:true})
const report=[]
const problems:string[]=[]
let checks=0
try{
  const catalog=await browser.newPage()
  for(const {id,sections} of guide.lines){
    if(requested.length && !requested.includes(id))continue
    if(!sections.some(s=>s.under.some(c=>c.kind!=='铁路桥')))continue
    const points=await bridgeSections(id)
    await catalog.goto(new URL('/world/bridges.html?line='+id+'&under=1',site).href)
    await catalog.waitForSelector('#rows li')
    for(const [index,s] of sections.entries())for(const cross of s.under){
      if(cross.kind==='铁路桥')continue
      for(const [from,to,at] of [[index,index+1,cross.from],[index+1,index,cross.to]]){
        const selector='#section-'+index+' .crossing-views a[href*="&from='+from+'&to='+to+'&under='+at+'"]'
        const link=catalog.locator(selector)
        assert.equal(await link.count(),1,id+' '+cross.name+' 入口不唯一')
        const href=await link.getAttribute('href')
        assert(href)
        const trip={lineId:id,from,to,skip:[]}
        const plan=practiceFleet('section',original.options,trip,undefined,at)
        const track=new Track(plan.active)
        const targets=markers(id,track,cross,points,levels)
        assert(targets.length,id+' 未找到待查桥面 '+cross.name)
        const entry=track.distanceAt(at+.5)
        const page=await browser.newPage({viewport:{width:1040,height:710}})
        const errors:string[]=[]
        page.on('pageerror',err=>errors.push(err.message))
        page.on('response',resp=>{if(resp.status()>=400)errors.push(resp.url())})
        try{
          await page.addInitScript(listen,{id,targets,stored,key:SAVE_KEY})
          await page.goto(new URL(href,site).href,{waitUntil:'domcontentloaded'})
          await page.waitForSelector('#game[data-rendered][data-practice="section"][data-view="front"]')
          await page.keyboard.press('t')
          await page.keyboard.press('t')
          const end=Math.min(track.length-1.6,entry+Math.abs(cross.from-cross.to)+6)
          await page.waitForFunction(d=>(window as unknown as Host).bridgeChecks.position>=d,end,{timeout:49000})
          const measured=await page.evaluate(()=>(window as unknown as Host).bridgeChecks)
          assert.deepEqual(errors,[])
          assert.equal(measured.gaps,0)
          assert.equal(await page.evaluate(k=>localStorage.getItem(k),SAVE_KEY),stored)
          const draws=measured.targets.map((r,i)=>{
            assert(r.draws>0 && r.first<=entry+2 && r.last>=entry-32,
              '未在驶近时绘制 '+targets[i].way+' '+JSON.stringify(r)+' 交点 '+entry)
            return {way:targets[i].way,samples:targets[i].samples.length,draws:r.draws,
              first:+r.first.toFixed(2),last:+r.last.toFixed(2)}
          })
          checks+=draws.length
          const build=await page.locator('script[type="module"][src]').first().getAttribute('src')
          assert(build)
          report.push({id,from,to,at,href,build,name:cross.name,kind:cross.kind,entry:+entry.toFixed(2),frames:measured.frames,draws})
          console.log(id,from,to,cross.name,at,'桥面',draws.map(r=>r.draws).join('/'),'帧')
        }catch(error){
          const message=[id,from,to,cross.name,at,String(error)].join(' ')
          console.error(message)
          problems.push(message)
        }finally{
          await page.context().close()
        }
      }
    }
  }
}finally{await browser.close()}
assert.deepEqual(problems,[])
if(!requested.length){
  assert.equal(report.length,88)
  assert.equal(checks,150)
  if(process.argv.includes('--report'))await Bun.write('docs/map-update/overhead-browser.json',JSON.stringify(report,null,2)+'\n')
}
console.log('浏览器双向上跨公路和人行桥',report.length,'个入口，核对',checks,'幅次')
