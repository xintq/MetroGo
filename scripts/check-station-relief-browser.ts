#!/usr/bin/env bun
/** 通过隔离的 Chrome 从露天站逐站发车，比对实际送到 WebGL 的地表与同一服务器上的地图。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {chromium} from 'playwright-core'
import {groundCheck,watchGround,type Observer} from './geo/station_relief/browser'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {fullTrip,lines} from '../src/game/network'
import {Train} from '../src/game/train'
import type {GeoTile} from '../src/world/street-projection'
import {areaOf} from '../src/world/street-data'
import {Track} from '../src/world/track'
import {riverBanks} from '../src/world/river-city'
import {applyStreetPlan,type StreetPlan} from '../src/world/road-plan'
import type {Road} from '../src/world/roads'
import {roadBlocks,roadSignatures,verifyStreetFrames} from './geo/road_surface/browser'

const endpoint=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const requested=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const allDirections=process.argv.includes('--both')
const report=process.argv.includes('--report')
const source=await (await fetch(endpoint)).text()
const build=source.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
assert(build)
const fleet=new Fleet()
Object.assign(fleet.options,{sound:false,quality:'low',motion:false,season:'summer',weather:'clear'})
const browser=await chromium.launch({channel:'chrome',headless:true})
const checks=[]
let stations=0
let verified=0
let verifiedWalls=0
let verifiedVertices=0
let roadDraws=0
let roadFaces=0
let roadsInView=0
try{
  for(const line of lines){
    if(requested.length && !requested.includes(line.id))continue
    if(line.stations.every(s=>s.type==='tunnel'))continue
    const resource='/api/scenes/'+line.id+'.gz'
    const response=await fetch(new URL(resource,endpoint))
    assert(response.ok)
    const {tiles,roads}=JSON.parse(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()) as {
      tiles:Record<string,GeoTile>;roads:Road[]
    }
    const pavement='/api/paving/'+line.id+'.gz'
    const layer=await fetch(new URL(pavement,endpoint))
    assert(layer.ok,pavement)
    const plan=JSON.parse(gunzipSync(Buffer.from(await layer.arrayBuffer())).toString()) as StreetPlan
    applyStreetPlan(roads,tiles,plan)
    const surfaces=roadSignatures(tiles,roads)
    const blocks=roadBlocks(tiles,surfaces)
    const water=riverBanks(new Track(new Train('T01',fullTrip(line.id))).rivers)
    const verify=groundCheck(tiles,water)
    const start=checks.length
    const context=await browser.newContext({viewport:{width:1024,height:690}})
    const save:[string,string]=[SAVE_KEY,fleet.serialize()]
    await context.addInitScript(watchGround,{aerial:false,save,roads:true})
    try{
      for(const [from,stop] of line.stations.entries()){
        if(stop.type==='tunnel')continue
        stations++
        const adjacent=[from+1,from-1].filter(i=>i>=0 && i<line.stations.length)
        for(const to of allDirections?adjacent:adjacent.slice(0,1)){
          const href='/?practice=section&line='+line.id+'&from='+from+'&to='+to
          const page=await context.newPage()
          const errors:string[]=[]
          let received=false
          let streets=false
          page.on('pageerror',err=>errors.push(err.message))
          page.on('console',message=>{
            if(message.type()==='error' || /未能载入|图层未载入|Shader Error|CONTEXT_LOST/.test(message.text()))errors.push(message.text())
          })
          page.on('response',resp=>{
            if(resp.status()>=400)errors.push(resp.url())
            if(new URL(resp.url()).pathname===resource && resp.ok())received=true
            if(new URL(resp.url()).pathname===pavement && resp.ok())streets=true
          })
          try{
            await page.goto(new URL(href,endpoint).href,{waitUntil:'domcontentloaded'})
            await page.waitForSelector('#game[data-practice="section"][data-view="front"][data-rendered]',{timeout:32000})
            await page.waitForFunction(()=>{
              const {frames,submissions}=(window as unknown as Observer).slopes!
              return frames>=5 && Object.keys(submissions).length>0
            },null,{timeout:15000})
            const state=await page.evaluate(()=>(window as unknown as Observer).slopes)
            assert(received,href+' 未请求地表')
            assert(streets,href+' 未请求路面')
            assert.equal(await page.locator('script[type="module"][src]').first().getAttribute('src'),build)
            assert.deepEqual(errors,[])
            const checked=verify(state,href)
            const origin=new Track(new Train('T01',{lineId:line.id,from,to,skip:[]})).frame(0)
            const coverage=verifyStreetFrames(blocks,origin,state!.roadFrames,href)
            let asphalt=0
            for(const [tile,rows] of Object.entries(state!.pavement)){
              for(const signature of rows){
                assert(surfaces.get(tile)?.has(signature),href+' 路面与下载的模型不一致 '+tile)
                asphalt+=Number(signature.split('/')[1])
                roadDraws++
              }
            }
            roadFaces+=asphalt
            if(asphalt)roadsInView++
            if(line.id==='cq3' && stop.name==='牛角沱'){
              assert.equal(checked.supports,12,href+' 未载入下层站房')
              assert.equal(checked.tracks,2,href+' 未载入两股单轨')
            }
            verifiedWalls+=checked.walls
            verifiedVertices+=checked.vertices
            verified+=checked.drawn.length
            checks.push({line:line.id,station:stop.name,site:areaOf(line,stop).point,from,to,asphalt,coverage,...checked})
          }catch(error){
            console.error(href,errors.slice(0,3),await page.evaluate(()=>(window as unknown as Observer).slopes?.frames))
            throw error
          }finally{await page.close()}
        }
      }
    }finally{await context.close()}
    console.log(line.id,'浏览器出站',checks.length-start,'次，累计',stations,'站次',checks.length,'次出站')
  }
}finally{await browser.close()}
if(!requested.length){
  assert.equal(stations,238)
  assert.equal(checks.length,allDirections?446:238)
  assert(verifiedWalls>0,'浏览器中没有可核对的地基')
  assert.equal(roadsInView,checks.length,'有出站方向没有绘制公路')
}
const result={build,stations,departures:checks.length,verified,verifiedVertices,verifiedWalls,roadsInView,roadDraws,roadFaces,
  streetFrames:checks.reduce((total,row)=>total+row.coverage.frames,0),
  nearBlocks:checks.reduce((total,row)=>total+row.coverage.near,0),
  viewsWithSlopes:checks.filter(c=>c.detailed.length>0).length}
console.log('站旁地面浏览器核对通过',JSON.stringify(result))
if(report){
  assert(allDirections && !requested.length,'完整报告需核对所有线路和两个方向')
  await Bun.write('docs/station-relief/browser.json',JSON.stringify({...result,checks},null,2)+'\n')
}
