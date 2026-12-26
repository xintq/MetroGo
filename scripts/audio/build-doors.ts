#!/usr/bin/env bun
/** 从原速录音剪辑开关门提示、门扇移动和落锁声，分段索引记录实际解码时长。 */
import { join } from 'node:path'
import { bandpass, clamp, decodeClip, encodeMp3, fade, publishAudio, rms, round, writeJson } from './audio-tools'
import { lineArguments, recordingInfo } from './line-input'

const doorRate=24000
type DoorCut=[source:string,start:number,end:number,lead:number]

export const doorCuts:Record<string,[open:DoorCut,close:DoorCut]>={
  dl1: [['sfxdoors',7.57,11.17,1.53], ['sfxusersdl',24.09,29.64,2.12]],
  dl2: [['sfxdoors',98.36,100.97,0.44], ['dl2a',19.91,26.98,3.28]],
  dl3: [['dl3',1.28,5.96,1.22], ['dl3',16.4,23.08,3.04]],
  dl3b: [['sfxdoors',220.66,224.51,0.25], ['sfxusersdl',96.89,103.02,2.74]],
  dl5: [['dl5',1.04,4.26,1.04], ['dl5',16.48,22.49,2.05]],
  dl12: [['dl12a',0.04,3.69,0.31], ['dl12a',11.72,18.7,2.97]],
  dl13: [['dl13',0.75,4.58,0.36], ['dl13',14.79,21.37,2.95]],
  sy1: [['sydoors',34.93,38.43,0.22], ['sydoors',45.31,51.05,2.73]],
  sy2: [['sydoors',86.57,90.75,0.85], ['sy2a',35.29,41.1,2.35]],
  sy3: [['sy3a',174.32,178.4,0.63], ['sy3',37.05,41.1,0.96]],
  sy4: [['sy4',0.07,3.88,0.61], ['sy4',34.28,40.41,2.72]],
  sy9: [['sy9',0.18,3.77,0.39], ['sy9',16.69,23.17,2.94]],
  sy10: [['sy10',23.51,26.67,0.21], ['sy10',60.49,66.09,2.27]],
  qd1: [['sfxqdDoor',4.77,9.71,1.74], ['sfxqdDoor',22.26,27.93,2.11]],
  qd2: [['sfxqdDoor',114.13,118.93,1.02], ['sfxqdDoor',130.57,136.18,2.04]],
  qd3: [['sfxqdDoor',142.45,146.84,0.45], ['sfxqdDoor',164.44,169.04,1.3]],
  qd4: [['sfxqdDoor',202.75,206.08,1.09], ['sfxqdDoor',221.16,227.04,1.78]],
  qd6: [['sfxqdDoor',233.3,237.8,1.24], ['sfxqdDoor',252.93,258.29,1.86]],
  qd8: [['sfxqdDoor',265.56,269.12,0.22], ['sfxqdDoor',291.48,296.09,1.52]],
  qd11: [['sfxqdDoor',334.57,338.99,0.61], ['sfxqdDoor',350.92,356.64,2.13]],
  qd13: [['sfxqdDoor',359.98,364.33,0.71], ['sfxqdDoor',376.77,382,1.87]],
  // 有轨电车使用本线原速前方展望，重庆 15 号线另取金童路站实录。
  dl201: [['tram201r',273.42,276.75,0.41], ['tram201r',285.28,289.13,1.58]],
  dl202: [['tram202r',199.71,202.76,0.41], ['tram202r',215.63,219.45,1.14]],
  cq1: [['cqdoors',103.56,107.74,1.37], ['cqdoors',112.75,119.58,3.8]],
  cq2: [['cqdoors',287.29,292.19,1.82], ['cqdoors',299.37,304.56,2.44]],
  cq3: [['cqdoors',310.18,315.16,1.76], ['cqdoors',318.42,325.22,3.48]],
  cq3b: [['cqdoors',391.05,395.98,1.6], ['cqdoors',400.12,406.41,3.29]],
  cq4: [['cqdoors',452.28,456.84,1.47], ['cqdoors',461.69,467.54,2.65]],
  cq5: [['cqdoors',497.56,501.72,1.36], ['cqdoors',507.49,514.06,3.48]],
  cq6: [['cqdoors',519.23,524.38,1.94], ['cqdoors',527.47,533.86,3.38]],
  cq6b: [['cqdoors',641.98,647.61,2.8], ['cqdoors',651.17,657.46,3.18]],
  cq9: [['cqdoors',664.09,667.73,0.65], ['cqdoors',673.66,679.22,2.76]],
  cq10: [['cqdoors',709.09,713.32,1.25], ['cqdoors',720.47,726.61,2.9]],
  cq15: [['door15F',40.21,46.54,3.1], ['door15F',56.37,63.41,3.69]],
  cq18: [['cqdoors',759.38,763.73,1.45], ['cqdoors',768.58,775.11,3.16]],
  cqgb: [['cqdoors',622.04,627.94,2.33], ['cqdoors',631.88,638.68,3.4]],
  cqloop: [['cqdoors',4.93,8.94,0.97], ['cqdoors',14.33,21.13,3.48]],
  cqjt: [['cqdoors',781.18,785.42,1.39], ['cqdoors',790.03,796.32,3.29]],
  cqbt: [['cqdoors',801.04,806.38,2.26], ['cqdoors',811.64,817.75,3.17]],
}

function extract(file:string,start:number,end:number,isolate:boolean) {
  const raw=decodeClip(file,start,end,doorRate)
  const data=bandpass(raw,doorRate,76,8600)
  if(isolate) {
    // 大连 13 号线开门时带有报站，后半段仅保留门铃及滑门频带。
    const ring=bandpass(raw,doorRate,2840,3190,6)
    const slide=bandpass(raw,doorRate,90,275,4)
    for(let i=0;i<data.length;i++) {
      const mix=clamp((i/doorRate-1.03)/.16,0,1)
      data[i]=data[i]*(1-mix)+(ring[i]+slide[i]*.25)*mix
    }
  }
  const level=rms(data)
  if(!(level>.0001))throw new Error(`${file} 的门声电平不足`)
  let peak=0
  for(const sample of data)peak=Math.max(peak,Math.abs(sample))
  const gain=Math.min(.109/level,1.64/peak)
  for(let i=0;i<data.length;i++)data[i]=Math.tanh(data[i]*gain)
  fade(data,round(.047*doorRate))
  return data
}

export function buildDoors(input:string,output:string,cuts=doorCuts) {
  const cues:Record<string,Record<string,{offset:number;seconds:number;lead:number}>>={}
  const sources:Record<string,Record<string,unknown>>={}
  const silence=new Float64Array(round(doorRate*.175))
  const parts:Float64Array[]=[]
  let total=0
  for(const [line,pair] of Object.entries(cuts)) {
    cues[line]={}
    sources[line]={}
    for(const [i,[name,start,end,lead]] of pair.entries()) {
      const action=i===0?'open':'close'
      const metadata=recordingInfo(input,name,true)
      const clip=extract(join(input,name+'.m4a'),start,end,line==='dl13' && action==='open')
      parts.push(silence,clip)
      total+=silence.length
      const seconds=clip.length/doorRate
      cues[line][action]={offset:round(total/doorRate,5),seconds:round(seconds,5),lead}
      sources[line][action]={...metadata,start,end:round(start+seconds,5)}
      total+=clip.length
    }
  }
  parts.push(silence)
  publishAudio(output,stage=>{
    encodeMp3(join(stage,'public/audio/doors.mp3'),parts,doorRate,'96k')
    writeJson(join(stage,'src/audio/door-cues.json'),cues)
    writeJson(join(stage,'public/api/door-sources.json'),sources)
  })
  return {lines:Object.keys(cues).length,seconds:total/doorRate}
}

if(import.meta.main) {
  const {input,output}=lineArguments()
  const {lines,seconds}=buildDoors(input,output)
  console.log(`${lines} 条线路，${lines*2} 段门声，音轨总长 ${seconds.toFixed(2)} 秒`)
}
