import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RATE, ROOT, bandpass, movingPower, readWav, rms, round } from '../scripts/audio/audio-tools'
import { highpass } from '../scripts/audio/butterworth'
import { announcementPlan, cutAnnouncement } from '../scripts/audio/build-announcements'
import { processEffect } from '../scripts/audio/build-effects'

function tone(frequency:number,rate=RATE) {
  return Float64Array.from({length:rate},(_,i)=>Math.sin(2*Math.PI*frequency*i/rate))
}

describe('离线音轨制作',()=>{
  test('按时码表重算全部 40 套广播，站序、长版、提前报站和署名与发布索引一致',async()=>{
    const catalog:Record<string,ReturnType<typeof announcementPlan>['index']>=await Bun.file(join(ROOT,'public/api/announcements.json')).json()
    expect(Object.keys(catalog)).toHaveLength(40)
    for(const [id,entry] of Object.entries(catalog)){
      expect(announcementPlan(id).index).toEqual(entry)
    }
    expect(()=>announcementPlan('unknown')).toThrow('未知报站线路')
  })

  test('奇偶阶滤波器的截止频率、通带和相位符合原录音处理方式',()=>{
    for(const [order,low,high] of [[3,76,8600],[6,2840,3190],[4,90,275]]){
      const samples=tone(low,24000)
      const part=samples.subarray(6000,18000)
      const output=bandpass(samples,24000,low,high,order)
      const filtered=output.subarray(6000,18000)
      expect(rms(filtered)/rms(part)).toBeCloseTo(.5,5)
      expect(rms(filtered.map((value,i)=>value-.5*part[i]))).toBeLessThan(.00001)
    }
    const raw=tone(105)
    expect(rms(highpass(raw.slice(),RATE,105).subarray(8000))/rms(raw)).toBeCloseTo(Math.SQRT1_2,5)
    expect(rms(bandpass(tone(55),RATE,55,3900,3,false).subarray(8000))/rms(raw)).toBeCloseTo(Math.SQRT1_2,5)
    const steady=bandpass(tone(800),RATE,55,3900).subarray(4000,12000)
    expect(rms(steady)).toBeCloseTo(Math.SQRT1_2,5)
  })

  test('均方值处理反射边界，时码中点舍入到偶数，循环音效扣除交叠时长',()=>{
    expect(Array.from(movingPower(Float64Array.of(1,2,3,4),4))).toEqual([2.5,3.75,7.5,11.25])
    expect(round(.03125,4)).toBe(.0312)
    expect(round(.09375,4)).toBe(.0938)
    expect(processEffect('rolling',tone(632,32000)).length).toBe(32000-8480)
    expect(()=>processEffect('horn',new Float64Array(RATE))).toThrow('原声为空')
  })

  test('拒绝静音、错误采样率、越界片段和截断的 WAV 数据',()=>{
    const dir=mkdtempSync(join(tmpdir(),'metrogo-wave-'))
    try{
      const file=join(dir,'silence.wav')
      const data=Buffer.alloc(44+RATE*2)
      data.write('RIFF',0)
      data.writeUInt32LE(data.length-8,4)
      data.write('WAVEfmt ',8)
      data.writeUInt32LE(16,16)
      data.writeUInt16LE(1,20)
      data.writeUInt16LE(1,22)
      data.writeUInt32LE(RATE,24)
      data.writeUInt32LE(RATE*2,28)
      data.writeUInt16LE(2,32)
      data.writeUInt16LE(16,34)
      data.write('data',36)
      data.writeUInt32LE(RATE*2,40)
      writeFileSync(file,data)
      expect(()=>cutAnnouncement(file,.25,.5)).toThrow('静音')
      expect(()=>readWav(file,.2,1.1)).toThrow('超出')
      expect(readWav(file,.2,1.1,true).length).toBe(12800)
      writeFileSync(file,data.subarray(0,60))
      expect(()=>readWav(file)).toThrow('不完整')
      data.writeUInt32LE(44100,24)
      writeFileSync(file,data)
      expect(()=>readWav(file)).toThrow('PCM16')
    } finally {
      rmSync(dir,{recursive:true})
    }
  })
})
