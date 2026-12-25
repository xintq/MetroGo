#!/usr/bin/env bun
/** 从试驾页的真实链接启动正反向观察，核对交点里程和 WebGL 主相机提交的桥面网格。 */
import {strict as assert} from 'node:assert'
import {chromium} from 'playwright-core'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {practiceFleet} from '../src/game/practice'
import {Track} from '../src/world/track'
import {crossings} from '../src/world/river-city'
import {pairedViews} from '../src/world/paired-track'
import {flyovers,lowerRails,railContacts} from './geo/rail-sites'
import {observeBridges,readBridgeFrames,type DrawSamples} from './observe-bridges'

interface Sight {name:string;kind:string;at:number}
interface Crossing {name:string;kind:string;from:number;to:number}
interface Segment {sights?:Sight[];under:Crossing[]}
const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const guide=await (await fetch(new URL('/api/bridge-guide.json',site))).json() as {
  lines:{id:string;sections:Segment[]}[]
}
const requested=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const rivers=process.argv.includes('--rivers')
const divided=process.argv.includes('--divided')
const special=rivers || divided
assert(!(divided && rivers))
const browser=await chromium.launch({channel:'chrome',headless:true})
const records=[]
const original=new Fleet()
original.options.sound=false
original.options.quality='high'
const stored=original.serialize()
try{
  const chooser=await browser.newPage()
  for(const {id,sections} of guide.lines){
    if(requested.length && !requested.includes(id))continue
    if(divided && !pairedViews.some(view=>view.id===id))continue
    if(rivers && !crossings[id])continue
    if(!special && !flyovers[id] && !lowerRails[id])continue
    await chooser.goto(new URL('/world/bridges.html?line='+id,site).href)
    await chooser.waitForSelector('#rows li')
    for(const [index,entry] of sections.entries()){
      const points=special?(entry.sights??[]).filter(s=>divided?s.kind==='分幅高架':crossings[id].some(c=>c.name===s.name))
        .map(s=>({name:s.name,from:s.at,to:s.at,field:'bridge' as const})):[
        ...entry.under.filter(c=>c.kind==='铁路桥').map(c=>({...c,field:'under' as const})),
        ...entry.sights?.filter(s=>s.kind==='跨铁路').map(s=>({
          name:s.name,from:s.at,to:s.at,field:'over' as const,
        }))??[],
      ]
      for(const point of points){
        const crossing=point.field==='under'
        const contacts=railContacts(id)
        const marker=(crossing?flyovers:lowerRails)[id]?.find(s=>s.name===point.name &&
          (!crossing || contacts.some(hit=>s.ways.includes(hit.way) && Math.floor(hit.at)===point.from)))
        assert(special || marker,point.name+' 缺少铁路桥')
        const shape=point.name.includes('双岛站台')?'platform:':'slope:'
        const deckKey=divided?shape+id:rivers?'river:'+point.name:marker!.ways.join('-')
        for(const [from,to,at] of [[index,index+1,point.from],[index+1,index,point.to]]){
          const selector=special?'.lookout-views ':''
          const link=chooser.locator(`#rows li:nth-child(${index+1}) ${selector}a[href*="&from=${from}&to=${to}&${point.field}=${at}"]`)
          assert.equal(await link.count(),1,point.name+' 试驾入口异常')
          const href=await link.getAttribute('href')
          assert(href)
          const trip={lineId:id,from,to,skip:[]}
          const plan=practiceFleet('section',original.options,trip,special?at:undefined,crossing?at:undefined,point.field==='over'?at:undefined)
          const track=new Track(plan.active)
          const distance=track.distanceAt(at+.5)
          const page=await browser.newPage({viewport:{width:1180,height:768}})
          const errors:string[]=[]
          page.on('pageerror',e=>errors.push(e.message))
          page.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
          page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+r.url())})
          try{
            await page.addInitScript(observeBridges,id)
            await page.addInitScript(([k,save])=>localStorage.setItem(k,save),[SAVE_KEY,stored])
            await page.goto(new URL(href,site).href,{waitUntil:'domcontentloaded'})
            const view=crossing?'front':'outside'
            await page.waitForSelector(`#game[data-rendered][data-practice="section"][data-view="${view}"]`)
            const build=await page.locator('script[type="module"][src]').first().getAttribute('src')
            assert(build)
            await page.keyboard.press('t')
            await page.keyboard.press('t')
            await page.waitForFunction(target=>{
              const info=(window as unknown as {bridgeFrames:{farthest:number}}).bridgeFrames
              return info.farthest>=target
            },Math.min(distance+6,track.length-1.6),{timeout:29000})
            const rendered:DrawSamples=await page.evaluate(readBridgeFrames)
            const deck:DrawSamples['decks'][string]=rendered.decks[deckKey]
            assert(deck && deck.triangles>0 && deck.draws>0,id+' '+point.name+' 桥面未提交绘制')
            assert(deck.last>=distance-26 && deck.first<=distance+1,id+' '+point.name+' 未在驶近时绘制')
            assert.equal(rendered.disconnected,0)
            assert.equal(rendered.hidden,0)
            assert.equal(await page.evaluate(k=>localStorage.getItem(k),SAVE_KEY),stored)
            assert.deepEqual(errors,[])
            const row={line:id,name:point.name,ways:marker?.ways,view,from,to,at,href,build,draws:deck.draws,
              ...(divided?{mesh:deckKey}:{}),
              triangles:deck.triangles,samples:rendered.snapshots}
            records.push(row)
            console.log(id,point.name,from,to,at,'桥面绘制',row.draws,'帧')
          }finally{await page.close()}
        }
      }
    }
  }
}finally{await browser.close()}
if(!requested.length){
  assert.equal(records.length,divided?10:rivers?38:76)
  assert.equal(records.filter(r=>r.view==='outside').length,divided?10:rivers?38:28)
  const file=divided?'divided-browser':rivers?'river-browser':'rail-browser'
  if(process.argv.includes('--report'))await Bun.write('docs/map-update/'+file+'.json',JSON.stringify(records,null,2)+'\n')
}
console.log(divided?'浏览器双向分幅高架观察通过':rivers?'浏览器双向跨水观察通过':'浏览器双向交叉铁路观察通过',records.length,'个入口')
