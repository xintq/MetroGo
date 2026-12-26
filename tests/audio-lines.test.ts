import { describe, expect, test } from 'bun:test'
import { linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ROOT, decodeClip, rms } from '../scripts/audio/audio-tools'
import { buildDoors, doorCuts } from '../scripts/audio/build-doors'
import { buildTraction, tractionCuts } from '../scripts/audio/build-traction'
import { buildWelcome, welcomeCuts } from '../scripts/audio/build-welcome'

describe('按线路制作离线音轨',()=>{
  test('门声、牵引和始发广播的原声编号、时码及切片顺序与已发布索引相符',async()=>{
    const masters=await Bun.file(join(ROOT,'docs/recording-masters.json')).json()
    const doors=await Bun.file(join(ROOT,'public/api/door-sources.json')).json()
    const doorTimes=await Bun.file(join(ROOT,'src/audio/door-cues.json')).json()
    const traction=await Bun.file(join(ROOT,'public/api/traction-sources.json')).json()
    const welcome=await Bun.file(join(ROOT,'public/api/welcome-sources.json')).json()
    expect(Object.keys(doorCuts)).toEqual(Object.keys(doors))
    expect(Object.keys(tractionCuts)).toEqual(Object.keys(traction))
    expect(Object.keys(welcomeCuts).flatMap(id=>[id+'+',id+'-'])).toEqual(Object.keys(welcome))
    for(const [id,pair] of Object.entries(doorCuts)) {
      for(const [i,[,start,end,lead]] of pair.entries()) {
        const action=i?'close':'open'
        expect(doors[id][action].start).toBe(start)
        expect(Math.abs(doors[id][action].end-end)).toBeLessThan(.01)
        expect(doorTimes[id][action].lead).toBe(lead)
      }
    }
    for(const [id,events] of Object.entries(tractionCuts)) {
      expect(Object.keys(traction[id])).toEqual(events.map(event=>event[0]))
      for(const [action,source,start,end] of events) {
        expect(traction[id][action]).toMatchObject({id:masters[source].video,start,end})
      }
    }
    for(const [id,[forward,reverse=forward]] of Object.entries(welcomeCuts)) {
      for(const direction of ['+','-']) {
        const [source,start,end]=direction==='+'?forward:reverse
        const credit=welcome[id+direction]
        expect(credit.video).toBe(masters[source].video)
        expect(Math.abs(credit.fromSecond-start)).toBeLessThan(.356)
        expect(Math.abs(credit.toSecond-end)).toBeLessThan(.388)
      }
    }
  })

  test('未知牵引线路在读取或写入文件前报错',()=>{
    expect(()=>buildTraction('','',['missing'])).toThrow('没有匹配的牵引录音')
  })

  test.skipIf(!Bun.which('ffmpeg'))('合成素材生成门声、双向广播和循环牵引，分线重建保留其他线路',async()=>{
    const input=mkdtempSync(join(tmpdir(),'metrogo-line-audio-'))
    const output=join(input,'output')
    try {
      const wav=join(input,'tone.wav')
      const result=Bun.spawnSync(['ffmpeg','-nostdin','-v','error','-f','lavfi','-i',
        'sine=frequency=670:sample_rate=16000:duration=104','-c:a','pcm_s16le',wav,
        '-t','5','-c:a','aac',join(input,'tone.m4a')])
      expect(result.success,result.stderr.toString()).toBeTrue()
      const metadata=JSON.stringify({id:'cut',title:'测试录音',uploader:'测试作者',localNotes:'不应发布'})
      writeFileSync(join(input,'tone.json'),metadata)
      mkdirSync(join(input,'captures'))
      for(const name of ['sfxTone','mcr1p','mcr1','mcr2','mcr2wide']) {
        linkSync(wav,join(input,name+'.wav'))
        writeFileSync(join(input,name.startsWith('sfx')?'captures':'',name+'.info.json'),metadata)
      }
      buildDoors(input,output,{dl13:[['tone',0,2,.75],['tone',2,4,1]]})
      const doors=await Bun.file(join(output,'src/audio/door-cues.json')).json()
      const doorInfo=await Bun.file(join(output,'public/api/door-sources.json')).json()
      expect(Object.keys(doorInfo.dl13.open).sort()).toEqual(['end','id','start','title','uploader'])
      expect(doors.dl13.open.offset).toBe(.175)
      expect(doors.dl13.open.lead).toBe(.75)
      expect(doors.dl13.close.offset).toBeCloseTo(doors.dl13.open.seconds+.35,4)
      const track=join(output,'public/audio/doors.mp3')
      const opening=rms(decodeClip(track,.5,.9,24000))
      expect(opening).toBeGreaterThan(.01)
      expect(rms(decodeClip(track,1.6,1.9,24000))).toBeLessThan(opening*.1)

      buildWelcome(input,output,{dl1:[['sfxTone',1,4,2.5],['sfxTone',1,4,4]]})
      const welcome=await Bun.file(join(output,'src/audio/welcome-cues.json')).json()
      expect(welcome['dl1+'][0]).toBe(.17)
      expect(welcome['dl1+'][2]).toBeGreaterThan(1)
      expect(welcome['dl1-'][1]).toBe(welcome['dl1+'][1])
      expect(welcome['dl1-'][2]).toBe(welcome['dl1-'][1])
      const credits=await Bun.file(join(output,'public/api/welcome-sources.json')).json()
      expect(credits['dl1-']).toMatchObject({video:'cut',title:'测试录音',author:'测试作者'})

      const cli=Bun.spawnSync([process.execPath,join(ROOT,'scripts/audio/build-traction.ts'),input,'cq1','--output',output])
      expect(cli.success,cli.stderr.toString()).toBeTrue()
      buildTraction(input,output,['cq2'])
      const traction=await Bun.file(join(output,'src/audio/traction-cues.json')).json()
      const original=await Bun.file(join(ROOT,'src/audio/traction-cues.json')).json()
      expect(traction).toEqual(original)
      const sources=await Bun.file(join(output,'public/api/traction-sources.json')).json()
      expect(sources.cq1.Power.id).toBe('cut')
      expect(sources.cq2.Cruise.author).toBe('测试作者')
      const [offset]=traction.cq2.Cruise
      expect(rms(decodeClip(join(output,'public/audio/traction/cq2.mp3'),offset,offset+.5,24000))).toBeGreaterThan(.005)
      // 第一条线路已编码、第二条缺原片时，整批仍不替换现有文件。
      const trackFile=join(output,'public/audio/traction/cq1.mp3')
      writeFileSync(trackFile,'原音轨')
      rmSync(join(input,'mcr2.wav'))
      expect(()=>buildTraction(input,output,['cq1','cq2'])).toThrow()
      expect(await Bun.file(trackFile).text()).toBe('原音轨')
      expect(readdirSync(output).some(name=>name.startsWith('.metrogo-audio-'))).toBeFalse()
    } finally {
      rmSync(input,{recursive:true})
    }
  },15000)
})
