#!/usr/bin/env bun
/** 用 Chrome 的 Web Audio 解码正式音轨，在每一段报站、门声和行驶录音的实际播放区间测电平。 */
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright-core'
import { catalog } from '../src/audio/catalog.ts'
import { doorCue } from '../src/audio/doors.ts'
import { lines } from '../src/game/network.ts'
import welcome from '../src/audio/welcome-cues.json'
import drive from '../src/audio/traction-cues.json'
import effects from '../src/audio/train-cues.json'

type Segment={label:string;group:string;start:number;duration:number}
const tracks=new Map<string,Segment[]>()
function add(file:string,group:string,label:string,start:number,duration:number){
  const intervals=tracks.get(file)??[]
  intervals.push({label,group,start,duration})
  tracks.set(file,intervals)
}
for(const [file,recording] of Object.entries(catalog)){
  for(const kind of ['next','arrival','long'] as const){
    for(const [index,cue] of Object.entries(recording[kind]??{})){
      add(file,kind,kind+' '+index,cue[0],cue[1])
    }
  }
}
for(const line of lines){
  for(const action of ['open','close'] as const){
    const cue=doorCue(line.id,action)
    add('doors',action,line.id+' '+action,cue.offset,cue.seconds)
  }
  for(const [kind,[start,duration]] of Object.entries(drive[line.id as keyof typeof drive])){
    add('traction/'+line.id,'drive',kind,start,duration)
  }
}
for(const [direction,[start,duration]] of Object.entries(welcome))add('welcome','welcome',direction,start,duration)
for(const [effect,[start,duration]] of Object.entries(effects))add('train','effects',effect,start,duration)

const site=process.env.METRO_ENDPOINT??'http://127.0.0.1:5188/'
const client=await chromium.launch({channel:'chrome',headless:true})
try {
  const page=await client.newPage()
  const failures:string[]=[]
  page.on('pageerror',error=>failures.push(error.message))
  page.on('response',response=>{
    if(response.status()>=400)failures.push(response.status()+' '+response.url())
  })
  // 在同源空白页面解码，避免启动游戏或依赖本机录音室。
  await page.route(site, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto(site,{waitUntil:'domcontentloaded'})
  const result=await page.evaluate(async entries=>{
    // 离线解码不会让扬声器连续播放整套录音。
    const context=new OfflineAudioContext(1,1,44100)
    const groups:Record<string,{count:number;lowestPeakDb:number;lowestRmsDb:number}>={}
    const faults:string[]=[]
    const decibels=(val:number)=>20*Math.log10(Math.max(val,1e-10))
    for(const [file,cues] of entries){
      const response=await fetch('/audio/'+file+'.mp3')
      if(!response.ok)throw Error('读取音轨失败 '+file)
      const buffer=await context.decodeAudioData(await response.arrayBuffer())
      const audio=buffer.getChannelData(0)
      for(const {label,group,start,duration} of cues){
        const id=file+' '+label
        const first=Math.round(start*buffer.sampleRate)
        const last=Math.round((start+duration)*buffer.sampleRate)
        if(first<0 || last<=first || last>audio.length){
          faults.push(id+' 选段超出音轨 '+JSON.stringify({start,duration,seconds:buffer.duration}))
          continue
        }
        let peak=0
        let power=0
        for(let i=first;i<last;i++){
          const sample=audio[i]
          power+=sample*sample
          peak=Math.max(peak,Math.abs(sample))
        }
        const peakDb=decibels(peak)
        const rmsDb=decibels(Math.sqrt(power/(last-first)))
        if(!(peakDb>-37 && rmsDb>-56))faults.push(id+' 音量异常 '+JSON.stringify({peakDb,rmsDb}))
        const summary=groups[group]??={count:0,lowestPeakDb:0,lowestRmsDb:0}
        summary.count++
        summary.lowestPeakDb=Math.min(summary.lowestPeakDb,peakDb)
        summary.lowestRmsDb=Math.min(summary.lowestRmsDb,rmsDb)
      }
    }
    for(const summary of Object.values(groups)){
      summary.lowestPeakDb=Math.round(summary.lowestPeakDb*10)/10
      summary.lowestRmsDb=Math.round(summary.lowestRmsDb*10)/10
    }
    return {files:entries.length,groups,faults}
  },[...tracks])
  console.log('音轨解码和分段电平',JSON.stringify(result))
  assert.deepEqual(result.faults,[])
  assert.deepEqual(failures,[])
  const counts=Object.fromEntries(Object.entries(result.groups).map(([name,value])=>[name,value.count]))
  assert.deepEqual(counts,{next:866,arrival:866,long:34,open:39,close:39,drive:100,welcome:78,effects:14})
  assert.equal(result.files,82)
  console.log('全部音轨的解码、播放边界和分段电平检查通过')
}finally{
  await client.close()
}
