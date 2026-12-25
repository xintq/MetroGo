#!/usr/bin/env bun
/** 从试驾页逐站发车。日志按方向独立落盘，同一构建可从已完成的站间继续。 */
import {strict as assert} from 'node:assert'
import {mkdir,rename} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium,type BrowserContext} from 'playwright-core'
import {Fleet,SAVE_KEY} from '../src/game/fleet'
import {lines,type Trip} from '../src/game/network'
import type {UpdatePacket,CarState} from '../src/game/protocol'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'
import {observeBridges,readBridgeFrames,verifyBridgeRuns,verifyDeckBlocks,type BridgeRun} from './observe-bridges'

const [directory,...args]=process.argv.slice(2)
assert(directory,'请指定站间试跑日志目录，可选参数是线路编号或线路编号/区间序号（从零起）')
const requested=args.filter(arg=>!arg.startsWith('--'))
for(const selector of requested){
  const [id,index,...extra]=selector.split('/')
  const line=lines.find(item=>item.id===id)
  assert(line && !extra.length,'线路编号错误 '+selector)
  if(index!==undefined)assert(/^\d+$/.test(index) && String(Number(index))===index &&
    Number(index)<line.stations.length-1,'区间编号错误 '+selector)
}
const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const html=await (await fetch(site)).text()
const build=html.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
assert(build)
const original=new Fleet()
original.options.sound=false
original.options.quality='low'
const stored=original.serialize()
const folder=join(directory,build.split('/').at(-1)!+'-'+original.options.quality+'-ws')
await mkdir(folder,{recursive:true})

// 服务器和主画面各有自己的采样时刻，短桥必须在两套记录中都出现。
function serverSpans(track:Track,positions:number[],href:string){
  const runs:BridgeRun[]=[]
  let latest:BridgeRun|undefined
  let previous=0,maxStep=0
  for(const position of positions){
    maxStep=Math.max(maxStep,position-previous)
    if(track.environment(position)==='elevated'){
      if(!latest){
        latest={before:previous,first:position,last:position,after:position,samples:0}
        runs.push(latest)
      }
      latest.last=position
      latest.after=position
      latest.samples++
    }else if(latest){
      latest.after=position
      latest=undefined
    }
    previous=position
  }
  return verifyBridgeRuns(track,{runs,snapshots:positions.length,maxStep},href+' 服务端')
}

async function drive(context:BrowserContext,trip:Trip,href:string,rate:number){
  const track=new Track(new Train('T01',trip))
  const page=await context.newPage()
  const errors:string[]=[]
  const events:string[]=[]
  let latest:CarState|undefined
  const positions:number[]=[]
  let moving=0,finished=false
  page.on('pageerror',err=>errors.push(err.message))
  page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+r.url())})
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
  page.on('websocket',ws=>{
    if(!ws.url().endsWith('/simulation'))return
    ws.on('framereceived',frame=>{
      if(finished)return
      const packet=JSON.parse(String(frame.payload)) as UpdatePacket
      const train=packet.trains.find(t=>t.id===packet.activeId)!
      latest=train
      positions.push(train.position)
      if(train.speed>0){
        moving++
        if(train.door>0 || train.opening)errors.push('行车开门')
      }
      for(const [id,event] of packet.events){
        if(id!==train.id)continue
        events.push(event)
        if(event==='finish')finished=true
      }
    })
  })
  try{
    await page.goto(new URL(href,site).href,{waitUntil:'domcontentloaded'})
    await page.waitForSelector('#game[data-rendered][data-practice="section"][data-view="front"]')
    assert.equal(await page.locator('script[type="module"][src]').first().getAttribute('src'),build)
    for(let i=1;i<rate;i*=2)await page.keyboard.press('t')
    assert.equal(await page.locator('#rate').textContent(),rate+'×')
    const deadline=Date.now()+Math.max(50000,track.length*20)*8/rate
    while(!finished && !errors.length && Date.now()<deadline)await page.waitForTimeout(72)
    assert.deepEqual(errors.slice(0,5),[])
    assert(finished && latest && latest.phase==='complete' && moving>0,'网页试驾未完成')
    assert.deepEqual(latest.trip,trip)
    assert.equal(latest.speed,0)
    assert.equal(latest.door,0)
    assert(Math.abs(latest.error)<=1.5)
    assert.deepEqual(events.filter(e=>['depart','arrive','board','shut','finish','miss'].includes(e)),
      ['depart','arrive','board','shut','finish'])
    const gpu=await page.evaluate(readBridgeFrames)
    assert.equal(gpu.disconnected,0)
    assert.equal(gpu.hidden,0)
    assert(gpu.farthest>=track.length-1.5,'主画面未到终点')
    const server=serverSpans(track,positions,href)
    const measured=verifyBridgeRuns(track,gpu,href+' 主画面')
    const deck=verifyDeckBlocks(measured.spans,gpu.decks,href)
    const cover=gpu.decks['roof:'+trip.lineId]
    if(trip.lineId==='cq5' && Math.min(trip.from,trip.to)===1){
      const at=track.distanceAt(1573)
      assert(cover && cover.draws>0 && cover.first<at && cover.last>=at,href+' 未绘制悦港大道跨溪桥顶板')
    }
    const crossings=measured.spans.map(({start,end,first,last,samples},index)=>{
      const state=server.spans[index]
      assert.equal(state.start,start)
      assert.equal(state.end,end)
      return {start,end,first,last,frames:samples,firstPacket:state.first,lastPacket:state.last,packets:state.samples}
    })
    assert.equal(await page.evaluate(k=>localStorage.getItem(k),SAVE_KEY),stored)
    return {href,rate,meters:track.length,error:latest.error,snapshots:positions.length,frames:gpu.snapshots,
      onBridge:measured.onBridge,bridgePackets:server.onBridge,spans:crossings.length,crossings,cover,...deck}
  }finally{await page.close()}
}

type Result=Awaited<ReturnType<typeof drive>>
const results:Result[]=[]
const failures:string[]=[]
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  const catalog=await browser.newPage()
  for(const line of lines){
    const id=line.id
    if(requested.length && !requested.some(arg=>arg.split('/')[0]===id))continue
    await catalog.goto(new URL('/world/bridges.html?line='+id,site).href)
    await catalog.waitForSelector('#rows li')
    const links=await catalog.locator('.actions .drive').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('href')))
    assert.equal(links.length,2*(line.stations.length-1))
    const context=await browser.newContext({viewport:{width:1024,height:690}})
    await context.addInitScript(observeBridges,id)
    await context.addInitScript(([key,save])=>{
      if(localStorage.getItem(key)===null)localStorage.setItem(key,save)
    },[SAVE_KEY,stored])
    try{
      for(const [k,href] of links.entries()){
        const index=Math.floor(k/2)
        if(requested.length && !requested.includes(id) && !requested.includes(id+'/'+index))continue
        const from=index+1-k%2,to=index+k%2
        assert(href && href==='/?practice=section&line='+id+'&from='+from+'&to='+to)
        const trip={lineId:id,from,to,skip:[]}
        const name=join(folder,id+'-'+from+'-'+to+'.json')
        const previous=Bun.file(name)
        if(await previous.exists()){
          const record=await previous.json()
          assert.equal(record.build,build)
          assert.equal(record.result.href,href)
          assert.equal(record.result.crossings.length,record.result.spans)
          assert(Math.abs(record.result.error)<=1.5 && record.result.frames>0 && record.result.snapshots>0)
          results.push(record.result)
          continue
        }
        let passed=false
        for(const rate of [8,4,2,1]){
          try{
            const result=await drive(context,trip,href,rate)
            await Bun.write(name+'.partial',JSON.stringify({build,result})+'\n')
            await rename(name+'.partial',name)
            results.push(result)
            console.log('站间通过',id,from,to,rate,result.frames,result.spans,result.blocks)
            passed=true
            break
          }catch(error){
            console.error('站间检查',href,rate,String(error))
            if(!/缺少完整桥段|采样不在桥上|上桥位置不符|下桥位置不符/.test(String(error)))break
          }
        }
        if(!passed)failures.push(href)
      }
    }finally{await context.close()}
  }
}finally{await browser.close()}

assert.deepEqual(failures,[])
assert(results.length>0)
const summary={build,quality:original.options.quality,runs:results.length,meters:0,snapshots:0,frames:0,onBridge:0,
  bridgePackets:0,spans:0,blocks:0,submissions:0,withBridge:0,rates:{} as Record<number,number>,peak:0}
for(const row of results){
  for(const field of ['meters','snapshots','frames','onBridge','bridgePackets','spans','blocks','submissions'] as const){
    summary[field]+=row[field]
  }
  summary.rates[row.rate]=(summary.rates[row.rate]??0)+1
  if(row.spans>0)summary.withBridge++
  summary.peak=Math.max(summary.peak,Math.abs(row.error))
}
console.log(JSON.stringify(summary))
if(!requested.length){
  assert.deepEqual([summary.runs,summary.meters,summary.spans,summary.blocks],[1610,2864842,663,10309])
  assert.equal(summary.withBridge,466)
  if(args.includes('--report'))await Bun.write('docs/map-update/section-browser.json',JSON.stringify({summary,results},null,2)+'\n')
}
