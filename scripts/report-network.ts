#!/usr/bin/env bun
/** 复核两个方向的整线浏览器日志。与游戏内站序、区间环境和停车位置交叉验证。 */
import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { cities, lines, fullTrip } from '../src/game/network.ts'
import { Train } from '../src/game/train.ts'
import { Track } from '../src/world/track.ts'
import {verifyBridgeRuns,verifyDeckBlocks,type DrawSamples,type RunSamples} from './observe-bridges'
import {flyovers,lowerRails} from './geo/rail-sites'
import {crossings} from '../src/world/river-city'
import {junctions} from '../src/world/turnouts'

const root=process.argv[2]
assert(root,'请传入存放 verify-forward 和 verify-reverse 的文件夹')
const report=[]
let arrivals=0,portals=0,distance=0
let bridgeRuns=0,bridgeFrames=0,bridgeSnapshots=0
let deckBlocks=0,submissions=0
let crossDecks=0
let riverDecks=0
let transferPlatforms=0,parallelApproaches=0,turnouts=0
const builds=new Set<string>()
for(const line of lines){
  for(const direction of ['forward','reverse']){
    const trip=fullTrip(line.id)
    if(direction==='reverse')[trip.from,trip.to]=[trip.to,trip.from]
    const train=new Train('DL1201',trip)
    const track=new Track(train)
    const key=line.id+' '+direction
    const log=await Bun.file(join(root,'verify-'+direction,line.id+'.log')).text()
    // 关页前服务器可能发出回到起点的最后一帧，以本趟全程完成事件为界。
    const entries=log.trim().split('\n')
    const finish=entries.findIndex(row=>row.startsWith('全程通过 '))
    const raw=entries.slice(0,finish+1).join('\n')
    const summary=entries[finish]?.match(/^全程通过 (\S+) 到站 (\d+) 隧道进出 (\d+) 次，耗时 (\d+) 秒$/)
    assert(summary,key+' 运行未完成')
    assert.equal(summary[1],line.id)
    assert.equal(Number(summary[2]),train.stops.length-1)
    const stops=[...raw.matchAll(/^停站 (.+?) 误差 ([-+.0-9]+)$/gm)].map(([,name,n])=>({name,error:Number(n)}))
    assert.deepEqual(stops.map(s=>s.name),train.stops.slice(1).map(s=>s.name),key+' 站序')
    const peakError=Math.max(...stops.map(s=>Math.abs(s.error)))
    assert.ok(peakError<=1.5)
    let inside=track.environment(0)==='tunnel'
    const expected:{at:number;inside:boolean}[]=[]
    for(let i=1;i<=track.length;i++){
      const now=track.environment(i)==='tunnel'
      if(now!==inside)expected.push({at:i,inside:now})
      inside=now
    }
    const transitions=[...raw.matchAll(/^洞口 (\d+) 米 (\w+) 时速 (\d+)/gm)].map(([,m,mode,speed])=>
      ({at:Number(m),inside:mode==='tunnel',kmh:Number(speed)}))
    assert.equal(transitions.length,Number(summary[3]),key)
    assert.equal(transitions.length,expected.length,key)
    const portalsChecked=transitions.map((value,i)=>{
      assert.equal(value.inside,expected[i].inside,key+' 洞口方向')
      // 以 8 倍速行车时相邻 WebSocket 快照可相隔十余米。
      const error=value.at-expected[i].at
      assert.ok(Math.abs(error)<30,key+' 洞口位置 '+expected[i].at+'，快照 '+value.at)
      return {...value,expected:expected[i].at,error}
    })
    const frames=[...raw.matchAll(/^(\d+) 米 (\{.+\})$/gm)].map(([,at,details])=>{
      const {fps,p95,max}=JSON.parse(details)
      return {at:Number(at),fps,p95,max}
    })
    assert.ok(frames.length>0)
    const weather=[...new Set([...raw.matchAll(/^天气 (\w+) /gm)].map(match=>match[1]))]
    assert.ok(weather.length && !weather.includes('snow'),key+' 夏季天气')
    const entry=raw.match(/^网页入口 (\S+)$/m)?.[1]
    assert(entry,key+' 没有记录网页入口')
    const rate=Number(raw.match(/^行车倍速 (\d+)$/m)?.[1])
    assert(rate===2 || rate===4 || rate===8,key+' 缺少网页倍速')
    builds.add(entry)
    const web=JSON.parse(raw.match(/^高架采样 (.+)$/m)?.[1]??'null') as RunSamples
    const gpu=JSON.parse(raw.match(/^实景绘制 (.+)$/m)?.[1]??'null') as DrawSamples
    assert(web && gpu,key+' 缺少列车或实景记录')
    assert.equal(gpu.disconnected,0,key+' 轨道支撑未加载')
    assert.equal(gpu.hidden,0,key+' 高架场景不可见')
    assert(gpu.farthest>=track.length-1.5,key+' 画面未到终点')
    const server=verifyBridgeRuns(track,web,key+' 服务端')
    const rendered=verifyBridgeRuns(track,gpu,key+' 浏览器')
    const deck=verifyDeckBlocks(rendered.spans,gpu.decks,key)
    deckBlocks+=deck.blocks
    submissions+=deck.submissions
    const crossingDecks=[...flyovers[line.id]??[],...lowerRails[line.id]??[]].map(site=>{
      const deck=gpu.decks[site.ways.join('-')]
      assert(deck && deck.draws>0 && deck.triangles>0,key+' 没有绘制 '+site.name)
      return {bridge:site.name,ways:site.ways,first:+deck.first.toFixed(1),last:+deck.last.toFixed(1),
        draws:deck.draws,triangles:deck.triangles}
    })
    crossDecks+=crossingDecks.length
    const rivers=(crossings[line.id]??[]).map(bridge=>{
      const deck=gpu.decks['river:'+bridge.name]
      assert(deck && deck.draws>0 && deck.triangles>0,key+' 未绘制 '+bridge.name)
      const start=track.distanceAt(bridge.from),end=track.distanceAt(bridge.to)
      assert(deck.first<Math.max(start,end) && deck.last>Math.min(start,end),key+' 桥上行驶期间桥体消失 '+bridge.name)
      return {bridge:bridge.name,design:bridge.design,draws:deck.draws,first:+deck.first.toFixed(1),last:+deck.last.toFixed(1)}
    })
    riverDecks+=rivers.length
    const formation=gpu.decks['slope:'+line.id]
    if(line.id==='cqbt' || line.id==='cq18' || line.id==='cq6'){
      const at=track.distanceAt(line.id==='cq6'?5408:line.id==='cqbt'?1320:3610)
      assert(formation && formation.draws>0 && formation.triangles>1000,key+' 未绘制洞口覆土或路堑护坡')
      assert(formation.first<at+125 && formation.last>at-125,key+' 列车经过时护坡未显示')
    }
    const platform=gpu.decks['platform:'+line.id]
    if(['cq18','cq6','cq6b'].includes(line.id)){
      const station=train.stops.find(s=>s.name===(line.id==='cq18'?'金鳌山':'刘家坪'))!
      assert(platform && platform.draws>0 && platform.triangles>0,key+' 未绘制两座岛式站台')
      assert(platform.first<=station.distance+125 && platform.last>=station.distance-150,key+' 进出站时站台消失')
      transferPlatforms++
    }
    const approach=gpu.decks['1217809641']
    const walls=gpu.decks['walls:'+line.id]
    const cover=gpu.decks['roof:'+line.id]
    if(line.id==='cq5'){
      const start=track.distanceAt(1529),end=track.distanceAt(1644.5)
      assert(cover && cover.draws>0 && cover.first<Math.min(start,end)+20 && cover.last>=Math.max(start,end)-30,
        key+' 悦港大道跨溪桥的顶板未在行车中绘制')
    }
    if(line.id==='cq6'){
      assert(approach && approach.draws>0 && approach.triangles>0,key+' 未绘制刘家坪支线返程引桥')
      const start=track.distanceAt(47108.4),end=track.distanceAt(47230.3)
      assert(walls && walls.draws>0 && walls.first<Math.min(start,end) && walls.last>=Math.max(start,end)-26,
        key+' 向家岗两洞间挡墙未连续提交绘制')
      const segment=gpu.states.filter(s=>s.at>=Math.min(start,end)-1 && s.at<=Math.max(start,end)+30)
      assert.deepEqual(segment.map(s=>s.kind),['ground','tunnel'],key+' 两洞之间不是连续路堑')
      parallelApproaches++
    }
    const connections=junctions.filter(lead=>lead.line===line.id).map(lead=>{
      const mark=gpu.decks['turnout:'+lead.way]
      assert(mark && mark.draws>0 && mark.triangles>0,key+' 接轨段未绘制 '+lead.way)
      const at=track.distanceAt(lead.near)
      assert(mark.first<at+160 && mark.last>at-160,key+' 驶近时接线消失 '+lead.way)
      turnouts++
      return {way:lead.way,...mark}
    })
    bridgeRuns+=rendered.spans.length
    bridgeFrames+=rendered.onBridge
    bridgeSnapshots+=server.onBridge
    const rates=frames.map(item=>item.fps).sort((a,b)=>a-b)
    const row={line:line.id,city:cities[line.city],name:line.name,direction,from:train.current.name,to:train.end.name,
      meters:track.length,arrivals:stops.length,peakError,portals:portalsChecked,weather,seconds:Number(summary[4]),
      entry,rate,server,rendered,deck,crossingDecks,rivers,formation,platform,approach,walls,cover,connections,
      frameWindows:frames.length,lowestFps:rates[0],medianFps:rates[Math.floor(rates.length/2)],
      longestFrameMs:Math.max(...frames.map(item=>item.max)),maxP95Ms:Math.max(...frames.map(item=>item.p95))}
    report.push(row)
    arrivals+=stops.length
    portals+=transitions.length
    distance+=track.length
  }
}
assert.deepEqual([report.length,arrivals,portals],[78,1610,324])
assert.equal(builds.size,1,'存在多个构建版本，请在同一版网页复测')
// 向家岗两洞之间有一段 122 米的露天路堑，另有双向实机观察记录。
assert.equal(bridgeRuns,343)
assert.equal(crossDecks,74)
assert.equal(riverDecks,38)
assert.equal(transferPlatforms,6)
assert.equal(parallelApproaches,2)
assert.equal(turnouts,10)
assert.equal(deckBlocks,10141)
assert(submissions>=deckBlocks)
console.log('主相机绘制本线桥面与单轨梁',deckBlocks,'个区块，提交',submissions,'次')
console.log('主相机绘制车场接轨段',turnouts,'次')
console.log('主相机绘制双岛站台',transferPlatforms,'次，另有并行引桥',parallelApproaches,'次')
console.log('主相机实际绘制跨江跨河桥',riverDecks,'组次')
console.log('主相机实际绘制交叉铁路桥',crossDecks,'组次')
console.log('浏览器按双向通过',bridgeRuns,'次高架，绘制',bridgeFrames,'帧，服务端桥上采样',bridgeSnapshots,'次')
console.log('已核对',report.length,'个方向，',arrivals,'次停站，',portals,'次进出洞，共',distance,'米')
const file=process.argv[3]??'docs/network-audit.json'
await Bun.write(file,JSON.stringify(report,null,2)+'\n')
