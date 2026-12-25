#!/usr/bin/env bun
/** 从正式入口在每个露天区段恢复独立测试车次。长区间按 1.4 公里分段，两端在隧道里的露天部分也要检查。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {chromium} from 'playwright-core'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {lines,type Line} from '../src/game/network'
import {Track} from '../src/world/track'
import {riverBanks} from '../src/world/river-city'
import {applyStreetPlan,type StreetPlan} from '../src/world/road-plan'
import type {Road} from '../src/world/roads'
import type {GeoTile} from '../src/world/street-projection'
import {groundCheck,watchGround,type Observer} from './geo/station_relief/browser'
import {roadBlocks,roadSignatures,verifyStreetFrames} from './geo/road_surface/browser'

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const options=process.argv.slice(2)
const selected=options.filter(value=>!value.startsWith('--'))
const both=options.includes('--both')
const report=options.includes('--report')
const preview=options.includes('--sample')
const inventory=options.includes('--list')
const source=await (await fetch(endpoint)).text()
const build=source.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
assert(build)
const browser=inventory?undefined:await chromium.launch({channel:'chrome',headless:true})
const checks=[]
let faces=0,withRoads=0,segments=0,pieces=0,probes=0
async function get<T>(name:string){
  const res=await fetch(new URL(name,endpoint))
  assert(res.ok,name)
  return JSON.parse(gunzipSync(await res.bytes()).toString()) as T
}

function positions(line:Line){
  const fleet=new Fleet()
  fleet.setWeather('summer','clear')
  Object.assign(fleet.options,{sound:false,quality:'low',motion:false,camera:'front',mapFolded:true})
  const list=[]
  let runs=0,sections=0
  for(let i=1;i<line.stations.length;i++){
    for(const direction of both?[1,-1]:[1]){
      const from=direction>0?i-1:i,to=direction>0?i:i-1
      assert(fleet.assign({lineId:line.id,from,to,skip:[]}))
      fleet.trains=[fleet.active]
      const track=new Track(fleet.active)
      let start=-1,hasOpen=false
      const last=Math.ceil(track.length)
      for(let d=0;d<=last;d++){
        if(d<last && track.environment(d+.5)!=='tunnel'){
          if(start===-1)start=d
          continue
        }
        if(start===-1)continue
        const end=Math.min(track.length,d)
        const steps=Math.max(1,Math.ceil((end-start)/1400))
        for(let k=0;k<steps;k++){
          const position=start+(k+.5)*(end-start)/steps
          const at=track.chainage(position)
          Object.assign(fleet.active.state,{position,phase:'driving',speed:0,auto:false,power:0,door:0})
          const {x,z}=track.frame(position)
          list.push({from,to,at:Math.round(at*10)/10,save:fleet.serialize(),x,z})
        }
        hasOpen=true
        runs++
        start=-1
      }
      if(hasOpen)sections++
    }
  }
  return {list,runs,sections}
}

/** 前窗没有道路入镜时，逐段计算最近的有效中心线，防止把近处整张路网未加载当成空旷地带。 */
function nearestStreet(roads:Road[],x:number,z:number){
  let best=Infinity
  for(const road of roads){
    if(road.retired)continue
    const points=road.points
    for(let i=5;i<points.length;i+=5){
      const ax=points[i-5]*.01-x,az=points[i-3]*.01-z
      const dx=(points[i]-points[i-5])*.01,dz=(points[i+2]-points[i-3])*.01
      const t=Math.max(0,Math.min(1,-(ax*dx+az*dz)/(dx*dx+dz*dz)))
      best=Math.min(best,Math.hypot(ax+t*dx,az+t*dz))
    }
  }
  assert(Number.isFinite(best),'中心线为空或有零长路段')
  return Math.round(best*10)/10
}

try{
  for(const line of lines){
    if(selected.length && !selected.includes(line.id))continue
    if(line.stations.every(stop=>stop.type==='tunnel'))continue
    const {list,runs,sections}=positions(line)
    segments+=sections
    pieces+=runs
    probes+=list.length
    if(inventory){
      console.log(line.id,sections,runs,list.length)
      continue
    }
    const scene='/api/scenes/'+line.id+'.gz'
    const pavement='/api/paving/'+line.id+'.gz'
    const {tiles,roads}=await get<{tiles:Record<string,GeoTile>;roads:Road[]}>(scene)
    applyStreetPlan(roads,tiles,await get<StreetPlan>(pavement))
    const tables=roadSignatures(tiles,roads)
    const blocks=roadBlocks(tiles,tables)
    const test=Fleet.restore(list[0].save)
    assert.equal(test.active.line.id,line.id)
    const verify=groundCheck(tiles,riverBanks(new Track(test.active).rivers))
    const context=await browser!.newContext({viewport:{width:1024,height:690}})
    const jobs=preview?[list[0],list[Math.floor(list.length/2)],list.at(-1)!]:list
    try{
      for(const {from,to,at,save,x,z} of jobs){
        const page=await context.newPage()
        const label=line.id+' '+from+'→'+to+' '+at+'m'
        const errors:string[]=[]
        const responses=new Set<string>()
        page.on('pageerror',err=>errors.push(err.message))
        page.on('console',message=>{
          if(message.type()==='error'||/图层未载入|Shader Error|CONTEXT_LOST/.test(message.text()))errors.push(message.text())
        })
        page.on('response',resp=>{
          if(resp.status()>=400)errors.push(resp.url())
          else responses.add(new URL(resp.url()).pathname)
        })
        try{
          const isolated:[string,string]=[SAVE_KEY,save]
          await page.addInitScript(watchGround,{aerial:false,save:isolated,roads:true})
          await page.goto(endpoint,{waitUntil:'domcontentloaded'})
          await page.waitForSelector('#game[data-view="front"][data-rendered]',{timeout:32000})
          await page.waitForFunction(()=>{
            const {frames,submissions,pavement}=(window as unknown as Observer).slopes!
            return frames>=9 && Object.keys(submissions).length && (Object.keys(pavement).length || frames>=21)
          },null,{timeout:18000})
          assert.equal(await page.locator('script[type="module"][src]').first().getAttribute('src'),build)
          assert(responses.has(scene) && responses.has(pavement),label+' 未加载对应路面或地形')
          assert.deepEqual(errors,[])
          const state=await page.evaluate(()=>(window as unknown as Observer).slopes!)
          const checked=verify(state,label)
          const coverage=verifyStreetFrames(blocks,{x,z},state.roadFrames,label)
          let asphalt=0
          for(const [key,values] of Object.entries(state.pavement)){
            for(const signature of values){
              assert(tables.get(key)?.has(signature),label+' 路面几何不符 '+key)
              asphalt+=Number(signature.split('/')[1])
            }
          }
          if(asphalt)withRoads++
          const nearest=asphalt?undefined:nearestStreet(roads,x,z)
          if(nearest!==undefined){
            assert(nearest>380,label+' 近景应有道路，请核对机位与铺装')
            assert(coverage.loaded>0,label+' 没有加载任何道路地块')
          }
          faces+=asphalt
          checks.push({line:line.id,from,to,at,asphalt,tiles:checked.drawn.length,groundFaces:checked.groundFaces,coverage,nearest})
        }catch(error){
          console.error(label,errors.slice(0,4))
          throw error
        }finally{
          await page.close()
        }
      }
    }finally{
      await context.close()
    }
    console.log(line.id,sections,'个站间方向',runs,'段露天轨道',jobs.length,'次抽查，累计',checks.length)
  }
}finally{
  await browser?.close()
}
const totals={build,segments,pieces,probes,drawn:checks.length,withRoads,faces,
  groundFaces:checks.reduce((total,row)=>total+row.groundFaces,0),
  streetFrames:checks.reduce((total,row)=>total+row.coverage.frames,0),
  nearBlocks:checks.reduce((total,row)=>total+row.coverage.near,0)}
console.log(JSON.stringify(totals))
if(report){
  assert(both && !selected.length && !preview && !inventory)
  assert.equal(checks.length,probes)
  assert(withRoads>0)
  await Bun.write('docs/road-network/sections.json',JSON.stringify({...totals,checks},null,2)+'\n')
}
