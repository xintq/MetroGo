#!/usr/bin/env bun
/** 逐一从网页的原始链接进入车外视角，包括站台上已经有部分车身在桥上的入口。
 * 跨江桥、分幅高架和交叉线在各自的检查中读取独立网格，这里检查其余看桥按钮。 */
import {strict as assert} from 'node:assert'
import {mkdir,rename} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium,type Page} from 'playwright-core'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {practiceFleet} from '../src/game/practice'
import {Track} from '../src/world/track'
import {BLOCK} from '../src/world/infrastructure'
import {crossings} from '../src/world/river-city'
import {observeBridges,readBridgeFrames,type DrawSamples} from './observe-bridges'

interface Target {from:number;to:number;at:number;href:string;kind:string}
interface Sight {name:string;at:number;kind:string}
type Span=[number,number]
interface Section {portions:Span[];returnTrip?:{portions:Span[]};sights?:Sight[]}
interface Guide {lines:{id:string;sections:Section[]}[]}

const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const guide=await (await fetch(new URL('/api/bridge-guide.json',site))).json() as Guide
const html=await (await fetch(site)).text()
const entry=html.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
assert(entry)
const original=new Fleet()
original.options.sound=false
original.options.quality='auto'
const stored=original.serialize()
const requested=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const save=process.env.METRO_VIEW_LOGS
const folder=save?join(save,entry.split('/').at(-1)!):undefined
if(folder)await mkdir(folder,{recursive:true})
const browser=await chromium.launch({channel:'chrome',headless:true})
const report=[]
const errors:string[]=[]
let sections=0,landmarks=0,platforms=0

async function deckEntries(chooser:Page,id:string,segments:Section[]){
  await chooser.goto(new URL('/world/bridges.html?line='+id,site).href)
  await chooser.waitForSelector('#rows li')
  const links=new Set(await chooser.locator('.bridge-views a,.lookout-views a').evaluateAll(nodes=>
    nodes.map(element=>element.getAttribute('href'))))
  const entries:Target[]=[]
  for(const [index,s] of segments.entries()){
    for(const back of [false,true]){
      const [from,to]=back?[index+1,index]:[index,index+1]
      const add=(at:number,kind:string)=>{
        const href='/?practice=section&line='+id+'&from='+from+'&to='+to+'&bridge='+at
        assert(links.delete(href),id+' 缺少入口或重复 '+href)
        entries.push({href,from,to,at,kind})
      }
      const spans=back && s.returnTrip?s.returnTrip.portions:s.portions
      for(const [a,b] of spans)add(back?b-1:a,'本线')
      for(const sight of s.sights??[]){
        if(sight.kind==='跨铁路' || sight.kind==='分幅高架')continue
        if(crossings[id]?.some(span=>span.name===sight.name))continue
        add(sight.at,sight.kind)
      }
    }
  }
  return entries
}

async function enter(page:Page,lineId:string,point:Target,rate=8){
  const {href,from,to,at}=point
  const drive=practiceFleet('section',original.options,{lineId,from,to,skip:[]},at)
  const track=new Track(drive.active)
  const marker=track.distanceAt(at+.5)
  const target=Math.max(0,marker)
  assert.equal(track.environment(marker),'elevated',href)
  if(marker<=0)assert.equal(track.environment(0),'elevated',href)
  const issues:string[]=[]
  const fail=(err:Error)=>issues.push(err.message)
  page.on('pageerror',fail)
  try{
    await page.goto(new URL(href,site).href,{waitUntil:'domcontentloaded'})
    await page.waitForSelector('#game[data-rendered][data-practice="section"][data-view="outside"]')
    assert.equal(await page.locator('script[type="module"][src]').first().getAttribute('src'),entry)
    if(target>0){
      for(let speed=1;speed<rate;speed*=2)await page.keyboard.press('t')
    }
    await page.waitForFunction(at=>{
      const stats=(window as unknown as {bridgeFrames:DrawSamples}).bridgeFrames
      return stats.snapshots>=4 && stats.farthest>=at
    },target,{timeout:35000})
    const frames=await page.evaluate(readBridgeFrames)
    const deck=frames.runs.find(r=>r.last>=target-.5 && r.first<=target+24)
    assert(deck && deck.samples>0 && track.environment(deck.first)==='elevated',
      href+' 没有实际绘制目标桥段 '+JSON.stringify({target,step:frames.maxStep,runs:frames.runs}))
    const piece=frames.decks['block:'+Math.floor(target/BLOCK)*BLOCK]
    assert(piece && piece.triangles>0 && piece.draws>0,href+' 尚未绘制目标桥面网格')
    assert(piece.first<=target+24 && piece.last>=target-30,href+' 驶近目标时未绘制桥面')
    assert.equal(frames.disconnected,0,href+' 缺少支撑')
    assert.equal(frames.hidden,0,href+' 轨道不可见')
    assert.equal(await page.evaluate(k=>localStorage.getItem(k),SAVE_KEY),stored,href+' 改写原车次')
    assert.deepEqual(issues,[])
    return {href,kind:point.kind,at,from,to,rate:target>0?rate:1,marker:+marker.toFixed(2),
      first:+deck.first.toFixed(2),last:+deck.last.toFixed(2),samples:deck.samples,frames:frames.snapshots,draws:piece.draws}
  }finally{page.off('pageerror',fail)}
}

try{
  const chooser=await browser.newPage()
  for(const {id,sections:segments} of guide.lines){
    if(requested.length && !requested.includes(id))continue
    if(!segments.some(s=>s.portions.length || s.returnTrip?.portions.length))continue
    const entries=await deckEntries(chooser,id,segments)
    const context=await browser.newContext({viewport:{width:980,height:660}})
    await context.addInitScript(observeBridges,id)
    await context.addInitScript(([name,game])=>{
      if(localStorage.getItem(name)===null)localStorage.setItem(name,game)
    },[SAVE_KEY,stored])
    const page=await context.newPage()
    const rows=[]
    try{
      for(const point of entries){
        try{
          let result:Awaited<ReturnType<typeof enter>>
          const file=folder && join(folder,[id,point.from,point.to,point.at].join('-')+'.json')
          if(file && await Bun.file(file).exists()){
            const record=await Bun.file(file).json()
            assert.equal(record.entry,entry)
            result=record.result
            assert.equal(result.href,point.href)
            assert.equal(result.kind,point.kind)
            assert(result.draws>0 && result.samples>0 && result.frames>0)
          }else{
            let rate=8
            while(true){
              try{
                result=await enter(page,id,point,rate)
                break
              }catch(error){
                if(rate===1 || !String(error).includes('没有实际绘制目标桥段'))throw error
                rate/=2
                console.log('复查目标采样',point.href,rate,String(error))
              }
            }
            if(file){
              await Bun.write(file+'.partial',JSON.stringify({entry,result})+'\n')
              await rename(file+'.partial',file)
            }
          }
          if(result.marker<=0)platforms++
          if(point.kind==='本线')sections++
          else landmarks++
          rows.push(result)
          console.log('桥上帧',id,JSON.stringify(result))
        }catch(error){
          console.error(point.href,String(error))
          errors.push(point.href+' '+String(error))
        }
      }
      report.push({id,rows})
    }finally{
      await context.close()
    }
  }
}finally{await browser.close()}
assert.deepEqual(errors,[])
const summary={entry,lines:report.length,sections,landmarks,platforms}
if(!requested.length){
  assert.deepEqual([report.length,sections,landmarks],[25,663,90])
  if(process.argv.includes('--report')){
    await Bun.write('docs/map-update/deck-browser.json',JSON.stringify({summary,report},null,2)+'\n')
  }
}
console.log(JSON.stringify(summary))
