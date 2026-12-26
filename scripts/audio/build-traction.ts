#!/usr/bin/env bun
/** 按车型提取实录。拾音线圈的窄带分量比车厢内录音响亮，混入的目标电平更低。 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RATE, ROOT, bandpass, clamp, crossfade, encodeMp3, fade, movingPower, publishAudio, readWav, rms, round, writeJson } from './audio-tools'
import { lineArguments, recordingInfo } from './line-input'

type TractionCut=[action:'Power'|'Brake'|'Slow'|'Cruise',source:string,start:number,end:number,level:number]

export const tractionCuts:Record<string,TractionCut[]>={
  dl1: [['Power','sfxMotorDl1',125.91,147.85,0.042], ['Brake','sfxMotorDl1',198.28,215.57,0.041]],
  dl2: [['Power','sfxMotorDl2',86.56,106.98,0.034], ['Brake','sfxMotorDl2',146.66,160.19,0.035]],
  dl3: [['Power','sfxdl3',121.55,142.54,0.043], ['Brake','sfxdl3',258.63,272.13,0.043], ['Cruise','sfxdlrun',62.8,84.6,0.119], ['Slow','sfxdlrun',216.4,222.36,0.097]],
  dl3b: [['Power','sfxMotorDl3b',2.3,25.91,0.094], ['Brake','sfxMotorDl3b',203.89,222.72,0.092], ['Cruise','sfxMotorDl3b',47.32,68.96,0.12]],
  dl5: [['Power','sfxMotorDl5',145.62,165.86,0.04], ['Brake','sfxMotorDl5',179.11,196,0.046], ['Cruise','sfxCab5',120.5,141.51,0.113]],
  dl12: [['Power','sfxSegment12',9.83,33.6,0.105], ['Brake','sfxSegment12',165.91,184.84,0.113], ['Cruise','sfxSegment12',105.73,127.59,0.135], ['Slow','sfxSegment12',20.91,28.76,0.116]],
  dl13: [['Power','sfxMotorDl13',42.17,64.16,0.104], ['Brake','sfxMotorDl13',339.24,357.26,0.084], ['Cruise','sfxMotorDl13',468.33,493.48,0.13]],
  sy1: [['Power','sfxMotorSy1',17.72,37.25,0.049], ['Brake','sfxMotorSy1',96.25,111.92,0.043]],
  sy2: [['Power','sfxsy2',0.065,23.71,0.045], ['Brake','sfxsy2',108.65,123.67,0.045]],
  sy3: [['Power','sfxMotorSy3out',19.67,39.88,0.085], ['Brake','sfxMotorSy3b',14.18,33.84,0.086], ['Cruise','sfxMotorSy3',89.62,111.42,0.112]],
  sy4: [['Power','sfxMotorSy4b',48.75,71.22,0.096], ['Brake','sfxMotorSy4b',16.12,36.73,0.096], ['Cruise','sfxMotorSy4',46.45,69.34,0.112]],
  sy9: [['Power','sfxMotorSy9',19.69,37.19,0.093], ['Brake','sfxMotorSy9b',186.71,206.72,0.088], ['Cruise','sfxMotorSy9b',131.52,150.83,0.117]],
  sy10: [['Power','sfxMotorSy10',1.45,22.72,0.049], ['Brake','sfxMotorSy10',90.32,107.67,0.041]],
  qd1: [['Power','sfxMotorQd1',33.16,56.15,0.038], ['Brake','sfxMotorQd1',106.23,121.41,0.033]],
  qd2: [['Power','sfxMotorQd2out',5.21,24.88,0.09], ['Brake','sfxMotorQd2alt',9.39,29.52,0.089], ['Cruise','sfxMotorQd2',47.69,66.51,0.114]],
  qd3: [['Power','sfxMotorQd3',34.17,56.78,0.036], ['Brake','sfxMotorQd3',110.9,133.12,0.036]],
  qd4: [['Power','sfxqd',25.31,46.388,0.036], ['Brake','sfxqd',81.8,96.84,0.036]],
  qd6: [['Power','sfxMotorQd6coil',5.45,27.56,0.038], ['Brake','sfxMotorQd6coil',76.49,95.25,0.04], ['Cruise','sfxMotorQd6',49.32,70.54,0.104]],
  qd8: [['Power','sfxMotorQd8coil',6.85,29.54,0.041], ['Brake','sfxMotorQd8coil',88.19,110.53,0.042], ['Cruise','sfxMotorQd8',185.72,210.39,0.115]],
  qd11: [['Power','sfxMotorQd11',7.27,29.24,0.033], ['Brake','sfxMotorQd11',120.89,144.48,0.033]],
  qd13: [['Power','sfxMotorQd13b',5.26,27.38,0.037], ['Brake','sfxMotorQd13b',91.88,112.76,0.04], ['Cruise','sfxMotorQd13',53.38,70.67,0.106]],
  // 电车和重庆各线的母带直接放在输入根目录。
  dl201: [['Power','dl201wood',11.92,31.72,0.101], ['Brake','dl201wood',163.35,177.94,0.104], ['Slow','dl201wood',12.23,20.36,0.083], ['Cruise','dl201wood',202.71,215.18,0.109]],
  dl202: [['Power','mcrFG',112.23,129.56,0.045], ['Brake','mcrFG',231.64,251.62,0.041], ['Slow','tram202r',183.46,192.65,0.098], ['Cruise','tram202r',273.3,287.54,0.114]],
  cq1: [['Power','mcr1p',8.62,23.96,0.084], ['Brake','mcr1',15.84,29.03,0.095]],
  cq2: [['Power','mcr2',0.08,19.96,0.041], ['Brake','mcr2',83.29,102.5,0.044], ['Cruise','mcr2wide',24.28,41.53,0.031]],
  cq3: [['Power','mcr3',12.15,32.14,0.051], ['Brake','mcr3',79.67,99.82,0.047], ['Cruise','mcr3',39.86,50.43,0.042]],
  cq4: [['Power','mcr4a',29.66,47.51,0.045], ['Brake','mcr4a',146.19,168.98,0.039]],
  cq5: [['Power','mcr5',16.65,38.93,0.041], ['Brake','mcr5',107.77,129.63,0.045]],
  cq6: [['Power','mcr6a',22.96,41.86,0.043], ['Brake','mcr6a',67.32,86.24,0.043]],
  cq6b: [['Power','mcr6b',19.12,38.62,0.045], ['Brake','mcr6b',95.92,119.54,0.044]],
  cq9: [['Power','mcr9',18.21,34.4,0.079], ['Brake','mcr9',73.02,84.63,0.083]],
  cq10: [['Power','mcr10b',26.46,46.84,0.077], ['Brake','mcr4',46.29,60.89,0.044]],
  cq15: [['Power','mcr15',34.8,61.87,0.041], ['Brake','mcr15',145.29,180.13,0.043]],
  cq18: [['Power','mcr18',36.74,58.74,0.043], ['Brake','mcr18',95.48,119.56,0.042]],
  cqloop: [['Power','mcrloop',1.85,20.44,0.082], ['Brake','mcrloop',78.48,94.82,0.084]],
  cqjt: [['Power','mcrjt2',35.32,58.56,0.042], ['Brake','mcrjt2',144.23,167.82,0.044], ['Cruise','mcrjt',96.18,115.91,0.094]],
  cqbt: [['Power','mcrbt',15.43,37.86,0.041], ['Brake','mcrbt',127.65,153.4,0.042]],
}
// 支线车型与主线相同。
tractionCuts.cq3b=tractionCuts.cq3
tractionCuts.cqgb=tractionCuts.cq6

function prepare(clip:Float64Array,level:number,loop:boolean) {
  const data=bandpass(clip,RATE,54,level>.06?4200:2750)
  const mean=rms(data)
  if(!(mean>=.00015))throw new Error('牵引录音有效电平不足')
  const power=movingPower(data,round(RATE*.69))
  for(let i=0;i<data.length;i++) {
    const envelope=Math.sqrt(Math.max(0,power[i]))
    const gain=clamp(level/(envelope*.66+mean*.34),.25*level/mean,2.3*level/mean)
    data[i]=Math.tanh(data[i]*gain)
  }
  if(loop)return crossfade(data,round(.72*RATE))
  fade(data,Math.floor(.135*RATE),Math.floor(.62*RATE))
  return data
}

export function buildTraction(input:string,output:string,selected:string[]=[]) {
  const unknown=selected.filter(id=>!Object.hasOwn(tractionCuts,id))
  if(unknown.length)throw new Error('没有匹配的牵引录音 '+unknown.join('、'))

  // 局部更新优先保留输出目录中的其他线路。首次独立输出沿用项目现有索引。
  function existing(relative:string):Record<string,Record<string,unknown>> {
    if(!selected.length)return {}
    const file=join(output,relative)
    return JSON.parse(readFileSync(existsSync(file)?file:join(ROOT,relative),'utf8'))
  }
  const cueFile='src/audio/traction-cues.json'
  const sourceFile='public/api/traction-sources.json'
  const cues=existing(cueFile)
  const sources=existing(sourceFile)
  const blank=new Float64Array(3200)
  let lines=0
  let clips=0
  let duration=0
  publishAudio(output,stage=>{
    for(const [line,events] of Object.entries(tractionCuts)) {
      if(selected.length && !selected.includes(line))continue
      const parts:Float64Array[]=[]
      cues[line]={}
      sources[line]={}
      let total=0
      for(const [action,name,start,end,level] of events) {
        const {id,uploader,title}=recordingInfo(input,name)
        const raw=readWav(join(input,name+'.wav'),start,end)
        const clip=prepare(raw,level,action==='Slow' || action==='Cruise')
        parts.push(blank,clip)
        total+=blank.length
        cues[line][action]=[round(total/RATE,5),round(clip.length/RATE,5)]
        sources[line][action]={id,title,author:uploader,start,end}
        total+=clip.length
      }
      parts.push(blank)
      encodeMp3(join(stage,'public/audio/traction',line+'.mp3'),parts,RATE,'80k')
      lines++
      clips+=events.length
      duration+=total
    }
    writeJson(join(stage,cueFile),cues)
    writeJson(join(stage,sourceFile),sources)
  })
  return {lines,clips,seconds:duration/RATE}
}

if(import.meta.main) {
  const {input,output,selected}=lineArguments(true)
  const {lines,clips,seconds}=buildTraction(input,output,selected)
  console.log(`${lines} 条线路，${clips} 段，${seconds.toFixed(2)} 秒`)
}
