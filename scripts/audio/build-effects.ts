#!/usr/bin/env bun
/** 轮轨、会车、鸣笛及环境音。原声名、目标电平和带通上限与录音表一一对应。 */
import { join } from 'node:path'
import { RATE, ROOT, bandpass, clamp, crossfade, encodeMp3, fade, movingPower, publishAudio, readWav, rms, round, writeJson } from './audio-tools'
import { lineArguments } from './line-input'

export const signals:Record<string,[source:string,level:number,upper:number]>={
  open:['sfxdlDoor',.119,3900],
  close:['sfxdlDoor',.125,3800],
  horn:['sfxdlhorn2',.144,5900],
  ambient:['sfxdlDoor',.085,3700],
  passing:['sfxdlh',.095,5150],
  rolling:['sfxsy',.155,5100],
  rollingSlow:['sfxdlrun',.142,1400],
  railBrake:['sfxsy',.144,5400],
  dlPower:['sfxdl3',.092,2800],
  dlBrake:['sfxdl3',.079,2300],
  qdPower:['sfxqd',.066,2600],
  qdBrake:['sfxqd',.060,2000],
  syPower:['sfxsy2',.080,2650],
  syBrake:['sfxsy2',.066,2250],
}

export function processEffect(kind:string,raw:Float64Array) {
  const [,level,upper]=signals[kind]
  const data=bandpass(raw,RATE,55,upper,3,false)
  const mean=Math.sqrt(1e-8+rms(data)**2)
  if(mean<.00015)throw new Error(kind+' 原声为空')
  for(let i=0;i<data.length;i++)data[i]*=level/mean
  if(kind.endsWith('Power') || kind.endsWith('Brake')){
    const power=movingPower(data,round(RATE*.85))
    for(let i=0;i<data.length;i++)data[i]*=clamp(.058/(Math.sqrt(power[i])+.002),.36,2.4)
  }
  for(let i=0;i<data.length;i++)data[i]=Math.tanh(data[i])
  if(['ambient','rolling','rollingSlow','railBrake'].includes(kind))return crossfade(data,round(.53*RATE))
  fade(data,960)
  return data
}

export async function buildEffects(input:string,output:string) {
  const {effects}:{effects:Record<string,{cuts:[number,number][]}>}=await Bun.file(join(ROOT,'docs/audio-sources.json')).json()
  const cues:Record<string,number[]>={}
  const parts:Float64Array[]=[]
  const blank=new Float64Array(3600)
  let position=0
  for(const [kind,[source]] of Object.entries(signals)){
    parts.push(blank)
    position+=blank.length
    const first=position
    for(const [start,end] of effects[kind].cuts){
      const samples=readWav(join(input,source+'.wav'),start,end)
      const clip=processEffect(kind,samples)
      parts.push(clip)
      position+=clip.length
    }
    cues[kind]=[round(first/RATE,5),round((position-first)/RATE,5)]
  }
  publishAudio(output,stage=>{
    encodeMp3(join(stage,'public/audio/train.mp3'),parts,RATE,'80k','s16le')
    writeJson(join(stage,'src/audio/train-cues.json'),cues)
  })
  console.log(Object.keys(cues).length,'段通用实车原声，时长',round(position/RATE,2),'秒')
}

if(import.meta.main){
  const {input,output}=lineArguments()
  await buildEffects(input,output)
}
