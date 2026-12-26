#!/usr/bin/env bun
/** 按原片时码重建每站的下一站、到站和多语长版广播。 */
import { join } from 'node:path'
import type { Cue, CueKind, Recording } from '../../src/audio/catalog'
import { RATE, ROOT, encodeMp3, fade, publishAudio, readWav, rms, round, writeJson } from './audio-tools'
import { highpass } from './butterworth'
import { lineArguments } from './line-input'

interface Cut {
  i:number
  name:string
  kind:CueKind
  source:string
  start:number
  end:number
  near?:boolean
  long?:[string,number,number]
}
interface Plan { main:string; cuts:Cut[] }
type Source=Pick<Recording,'video'|'title'|'author'>
const sheet:{sources:Record<string,Source>;entries:Record<string,Plan>}=
  await Bun.file(join(ROOT,'docs/audio-sources.json')).json()
const network:{id:string;stations:{name:string}[]}[]=await Bun.file(join(ROOT,'public/api/network.json')).json()
const before=new Float64Array(2800)
const after=new Float64Array(2300)

export function announcementPlan(line:string) {
  const stations=network.find(row=>row.id===(line==='dl1classic'?'dl1':line))?.stations
  if(!stations || !Object.hasOwn(sheet.entries,line))throw new Error('未知报站线路 '+line)
  const plan=sheet.entries[line]
  const sources=new Set<string>()
  const clips:{source:string;start:number;end:number}[]=[]
  const index:Required<Recording>={...sheet.sources[plan.main],next:{},arrival:{},long:{},sources:[]}
  let position=0
  function add(kind:CueKind|'long',station:number,source:string,start:number,end:number,near=false) {
    if(!Object.hasOwn(sheet.sources,source) || !(0<=start && start<end))throw new Error(source+' 的录音或时码无效')
    if(index[kind][station])throw new Error(line+' 重复的广播时码 '+kind+' '+station)
    const length=round(end*RATE)-round(start*RATE)
    position+=before.length
    const cue:Cue=[round(position/RATE,4),round(length/RATE,4)]
    if(near)cue[2]=1
    index[kind][station]=cue
    position+=length+after.length
    sources.add(source)
    clips.push({source,start,end})
  }
  for(const item of plan.cuts) {
    if(stations[item.i]?.name!==item.name)throw new Error(`${line} 第 ${item.i+1} 站与时码表不符`)
    add(item.kind,item.i,item.source,item.start,item.end,item.near)
    if(item.long)add('long',item.i,...item.long)
  }
  for(const kind of ['arrival','next'] as const) {
    if(Object.keys(index[kind]).length!==stations.length)throw new Error(`${line} ${kind} 缺少片段`)
  }
  index.sources=Array.from(sources,key=>sheet.sources[key])
  return {index,clips}
}

export function cutAnnouncement(file:string,start:number,end:number) {
  // 高通滤波提前半秒开始，避免切入瞬间的振铃，也不必把整段长途录音读进内存。
  const first=round(start*RATE)
  const base=Math.max(0,first-RATE/2)
  const raw=readWav(file,base/RATE,end)
  const clip=highpass(raw,RATE,105).subarray(first-base)
  const level=rms(clip)
  if(!(level>=.00015))throw new Error(`${file} ${start}–${end} 的录音是静音`)
  const gain=.117/Math.max(.008,level)
  for(let i=0;i<clip.length;i++)clip[i]=Math.tanh(clip[i]*gain*1.12)*.97
  fade(clip,Math.min(320,Math.floor(clip.length/2)))
  return clip
}

export async function buildAnnouncements(input:string,output:string,selected:string[]=[]) {
  const target=join(output,'api/announcements.json')
  const existing=Bun.file(target)
  const catalog:Record<string,Recording>=await existing.exists()?await existing.json():
    await Bun.file(join(ROOT,'public/api/announcements.json')).json()
  const lines=selected.length?selected:Object.keys(sheet.entries)
  const plans=lines.map(announcementPlan)
  publishAudio(output,stage=>{
    for(const [i,line] of lines.entries()) {
      const {index,clips}=plans[i]
      const parts:Float64Array[]=[]
      for(const {source,start,end} of clips){
        parts.push(before,cutAnnouncement(join(input,source+'.wav'),start,end),after)
      }
      encodeMp3(join(stage,'audio',line+'.mp3'),parts,RATE,'72k','s16le')
      catalog[line]=index
      console.log(line,'已输出',Object.keys(index.next).length,'站，',Object.keys(index.long).length,'段长版')
    }
    writeJson(join(stage,'api/announcements.json'),catalog,false)
  })
}

if(import.meta.main) {
  const {input,output,selected}=lineArguments(true,join(ROOT,'public'))
  await buildAnnouncements(input,output,selected)
}
