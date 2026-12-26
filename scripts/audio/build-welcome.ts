#!/usr/bin/env bun
/** 从原声的静音谷剪切整句始发广播，另记可在短线行程使用的通用欢迎语长度。 */
import { join } from 'node:path'
import { RATE, bandpass, encodeMp3, fade, movingPower, publishAudio, readWav, rms, round, writeJson } from './audio-tools'
import { lineArguments, recordingInfo } from './line-input'

type WelcomeCut=[source:string,begin:number,end:number,genericEnd:number|null]

export const welcomeCuts:Record<string,[forward:WelcomeCut,reverse?:WelcomeCut]>={
  dl1: [['dl1',51.36,54.1,null], ['dl1classic',12.42,14.85,null]],
  dl2: [['dl2rev',10.08,13.02,null], ['dl2a',46.5,49.32,null]],
  dl3: [['dl3',44.88,53.28,null], ['dl13a',83.7,89.22,86.82]],
  dl3b: [['dl13a',186.96,189.48,null], ['sfxBranchJiuli',6.6,11.04,null]],
  dl5: [['dl5a',13.2,19.5,16.38], ['dl5a',135.18,137.76,null]],
  dl12: [['dl12a',318.24,324.6,321.48], ['dl12a',172.8,178.5,175.92]],
  dl13: [['sfxBranchJiuli',46.74,51.12,null], ['dl13a',135.42,138.9,null]],
  sy1: [['sy1',44.4,52.92,48.66], ['sy1',1374.42,1382.7,1378.8]],
  sy2: [['sy2',23.16,31.74,27.84], ['sy2',1308.24,1316.22,1312.74]],
  sy3: [['sy3',1255.74,1263.6,1260.3], ['sy3',18.9,26.94,23.58]],
  sy4: [['sy4',21.36,29.28,25.92], ['sy4',984.42,992.76,988.92]],
  sy9: [['sy9',26.88,35.82,32.04], ['sy9',1003.44,1011.84,1008.3]],
  sy10: [['sy10',21.54,30.42,26.46], ['sy10',989.16,998.22,994.08]],
  qd1: [['qd1',1718.64,1725.36,1721.58], ['qd1',40.92,45.48,42.72]],
  qd2: [['qd2',1050.72,1056.9,1052.94], ['qd2',42.9,47.64,44.76]],
  qd3: [['qd3',981.96,987.24,984.18], ['qd3',44.28,49.56,46.2]],
  qd4: [['qd4',877.86,883.2,880.08], ['qd4',1287.36,1292.88,1289.64]],
  qd6: [['qd6',45.12,50.46,47.28], ['qd6',888.24,892.92,890.16]],
  qd8: [['qd8',853.62,859.68,856.08], ['qd8',45.54,51.6,48.06]],
  qd11: [['qd11',696.18,701.76,698.64], ['qd11',956.16,961.56,958.56]],
  qd13: [['qd13',43.62,49.92,46.2], ['qd13',939.42,945.24,941.76]],
  // 部分录音只介绍线路，正反向共用完整原句，不拼读起终点。
  dl201: [['dl201',33.48,41.82,36.78], ['dl201',33.48,36.78,36.78]],
  dl202: [['dl202R',28.5,36.96,31.74], ['dl202',32.52,41.34,35.76]],
  cq1: [['cq1',108.35,111.76,null]],
  cq2: [['cq2',146.34,150.3,null]],
  cq3: [['cq3',151.44,154.8,null]],
  cq3b: [['cq3b',13.98,17.88,null]],
  cq4: [['cq4',11.16,14.79,null]],
  cq5: [['cq5',1647.96,1651.68,null]],
  cq6: [['cq6',25.08,28.98,null]],
  cq6b: [['cq6bAlt',1.86,5.4,null]],
  cq9: [['cq9',137.22,141.31,null]],
  cq10: [['cq10',63.36,66.9,null]],
  cq15: [['cq15',0.12,3.66,null]],
  cq18: [['cq18',20.94,24.84,null]],
  cqgb: [['cqgb2',68.76,72.78,null]],
  cqloop: [['cqloop',6.54,9.21,null], ['cqloopR',950.22,952.86,null]],
  cqjt: [['cqjt',147.18,150.42,null]],
  cqbt: [['cqbtB',124.26,126.48,null]],
}

function sound(file:string,begin:number,end:number,genericEnd:number|null) {
  const base=Math.max(0,Math.floor((begin-.8)*RATE))
  const raw=readWav(file,base/RATE,Math.floor((end+.45)*RATE)/RATE,true)
  const wave=bandpass(raw,RATE,113,6930)
  const energy=movingPower(wave,Math.floor(.054*RATE))

  function pause(seconds:number,lower:number,upper:number) {
    const start=Math.max(0,round((seconds-lower)*RATE)-base)
    const stop=Math.min(energy.length,round((seconds-upper)*RATE)-base)
    if(stop<=start)throw new Error(`${file} 在 ${seconds} 秒附近没有可用录音`)
    let best=start
    for(let i=start+1;i<stop;i++) {
      if(energy[i]<energy[best])best=i
    }
    return best
  }

  const first=pause(begin,.355,.043)
  const final=pause(end,.387,.058)
  if(final-first<.52*RATE)throw new Error(`${file} 的始发广播片段过短`)
  const clip=wave.slice(first,final)
  const level=rms(clip)
  if(!(level>=.001))throw new Error(`${file} 的始发广播电平不足`)
  for(let i=0;i<clip.length;i++)clip[i]=Math.tanh(clip[i]*.119/level)
  fade(clip,365)
  const shortEnd=genericEnd===null?first:genericEnd===end?final:pause(genericEnd,.377,.058)
  const short=Math.max(0,Math.min(final,shortEnd)-first)/RATE
  return {clip,first:(first+base)/RATE,final:(final+base)/RATE,short}
}

export function buildWelcome(input:string,output:string,cuts=welcomeCuts) {
  const times:Record<string,number[]>={}
  const sources:Record<string,unknown>={}
  const blank=new Float64Array(2720)
  const parts:Float64Array[]=[]
  let offset=0
  for(const [line,[forward,reverse=forward]] of Object.entries(cuts)) {
    for(const direction of ['+','-']) {
      const [name,begin,end,genericEnd]=direction==='+'?forward:reverse
      const {id,uploader,title}=recordingInfo(input,name)
      const {clip,first,final,short}=sound(join(input,name+'.wav'),begin,end,genericEnd)
      const key=line+direction
      parts.push(blank,clip)
      offset+=blank.length
      times[key]=[round(offset/RATE,5),round(clip.length/RATE,5),round(short,5)]
      sources[key]={video:id,author:uploader,title,fromSecond:round(first,4),toSecond:round(final,4)}
      offset+=clip.length
    }
  }
  parts.push(blank)
  publishAudio(output,stage=>{
    encodeMp3(join(stage,'public/audio/welcome.mp3'),parts,RATE,'80k')
    writeJson(join(stage,'src/audio/welcome-cues.json'),times)
    writeJson(join(stage,'public/api/welcome-sources.json'),sources)
  })
  return {clips:Object.keys(times).length,seconds:offset/RATE}
}

if(import.meta.main) {
  const {input,output}=lineArguments()
  const {clips,seconds}=buildWelcome(input,output)
  console.log(`${clips} 段实录，${seconds.toFixed(2)} 秒`)
}
