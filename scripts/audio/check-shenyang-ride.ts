#!/usr/bin/env bun
/** 离线核对沈阳 3 号线反向视频中的广播。默认只读，--report 更新逐站比对表。 */
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { RATE, ROOT, directory, ffmpeg, round, writeJson } from './audio-tools'
import { masterIndex, verifyMaster } from './restore-masters'
import { rank, template } from './announcement-match'

interface Film {
  first:number
  video:string
  clips:[number,number][]
}

interface Line {
  id:string
  stations:{name:string}[]
}

type Arrivals=Record<string,[number,number,number?]>

function decode(filename:string) {
  const raw=ffmpeg(['-i',filename,'-map','0:a:0','-vn','-ac','1','-ar',String(RATE),'-f','s16le','-'])
  return new Int16Array(raw.buffer,raw.byteOffset,raw.byteLength/2)
}

function cut(audio:Int16Array,start:number,end:number) {
  const first=round(start*RATE,0)
  const last=round(end*RATE,0)
  if(first<0 || last<=first || last>audio.length)throw new Error(`录音区间 ${start}–${end} 越界`)
  return audio.subarray(first,last)
}

export function compareRide(film:Film,stations:Line['stations'],arrivals:Arrivals,
                            audio:Int16Array,library:Int16Array) {
  if(film.clips.length!==stations.length-1 || film.first!==stations.length-1) {
    throw new Error('视频区间数与反向站序不一致')
  }
  const templates=stations.map(({name},i)=>{
    const [offset,duration]=arrivals[i]
    return template(name,cut(library,offset,offset+duration))
  })
  return film.clips.map(([,arrival],i)=>{
    const start=arrival-40
    // 排名时不传预期站名。首选符合站序且比次选高出 45% 才记录时间。
    const [best,second]=rank(cut(audio,start,arrival+2),templates,start)
    const station=stations[film.first-i-1].name
    const ratio=best.score/Math.max(second.score,1e-8)
    return {
      station,estimatedStopSeconds:arrival,firstMatch:best.name,
      ratioToSecond:round(ratio,2),
      announcementSeconds:best.name===station && ratio>1.45?round(best.second,2):null,
    }
  })
}

async function check(masters:string) {
  const film:Film=(await Bun.file(join(ROOT,'docs/ride-masters.json')).json())['sy3-lida']
  const voice=(await masterIndex())['Timing/sy3back']
  if(film.video!==voice.video)throw new Error('录音与画面的原片标识不一致')
  const original=await verifyMaster(await realpath(directory(masters)),'Timing/sy3back',voice)
  const lines:Line[]=await Bun.file(join(ROOT,'public/api/network.json')).json()
  const line=lines.find(entry=>entry.id==='sy3')
  if(!line)throw new Error('线网中没有沈阳 3 号线')
  const arrivals:Arrivals=(await Bun.file(join(ROOT,'public/api/announcements.json')).json()).sy3.arrival
  return compareRide(film,line.stations,arrivals,decode(original),decode(join(ROOT,'public/audio/sy3.mp3')))
}

if(import.meta.main) {
  const {values,positionals}=parseArgs({
    allowPositionals:true,options:{report:{type:'boolean'},help:{type:'boolean',short:'h'}},
  })
  if(values.help || positionals.length!==1) {
    console.log('用法：bun scripts/audio/check-shenyang-ride.ts <RecordingMasters 目录> [--report]')
    process.exit(values.help?0:1)
  }
  const rows=await check(positionals[0])
  const weak=rows.filter(row=>row.announcementSeconds===null)
  console.log(`核对 ${rows.length} 次到站，${rows.length-weak.length} 次符合声音比较条件`)
  if(weak.length)console.log('需要按站牌和停车画面复核的站点为',weak.map(row=>row.station).join('、'))
  if(values.report)writeJson(join(ROOT,'docs/shenyang-announcements.json'),rows)
}
