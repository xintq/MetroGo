import { describe, test, expect } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RATE, ffmpeg, readWav } from '../scripts/audio/audio-tools'
import { restoreMasters } from '../scripts/audio/restore-masters'
import { compareRide } from '../scripts/audio/check-shenyang-ride'

const source={file:'test.wav',video:'id-1',title:'母带「测试」',author:'录音人'}

describe('录音母带',()=>{
  test('默认只读，拒绝未知编号、错误摘要和越出归档目录的符号链接',async()=>{
    const root=await mkdtemp(join(tmpdir(),'metrogo-master-'))
    try {
      const archive=join(root,'母带')
      await mkdir(archive)
      const bytes='测试数据'
      const item={...source,sha256:new Bun.CryptoHasher('sha256').update(bytes).digest('hex')}
      await Bun.write(join(archive,item.file),bytes)
      await Bun.write(join(root,'outside'),bytes)
      await symlink('../outside',join(archive,'link'))
      const index={valid:item,bad:{...item,sha256:''},outside:{...item,file:'link'}}
      expect(await restoreMasters(archive,index,['valid'])).toEqual({count:1,decoded:0})
      await expect(restoreMasters(archive,index,['unknown'])).rejects.toThrow('未知母带编号')
      await expect(restoreMasters(archive,index,['bad'])).rejects.toThrow('归档索引不符')
      await expect(restoreMasters(archive,index,['outside'])).rejects.toThrow('不在指定母带目录内')
      expect((await readdir(archive)).sort()).toEqual(['link',item.file])
    } finally {
      await rm(root,{recursive:true})
    }
  })

  test.skipIf(!Bun.which('ffmpeg'))('恢复单声道 PCM16 和署名，跳过专用时码音轨并拒绝覆盖已有文件',async()=>{
    const root=await mkdtemp(join(tmpdir(),'metrogo-decode-'))
    try {
      const original=join(root,source.file)
      const output=join(root,'输出')
      ffmpeg(['-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=1','-ac','2',original])
      const item={...source,sha256:new Bun.CryptoHasher('sha256').update(await Bun.file(original).bytes()).digest('hex')}
      const index={sfxSample:item,'Timing/sy3back':item}
      expect(await restoreMasters(root,index,undefined,output)).toEqual({count:2,decoded:1})
      expect((await readdir(output)).sort()).toEqual(['captures','sfxSample.wav'])
      expect(readWav(join(output,'sfxSample.wav'))).toHaveLength(RATE)
      expect(await Bun.file(join(output,'captures/sfxSample.info.json')).json()).toEqual({
        id:source.video,title:source.title,uploader:source.author,
      })
      await expect(restoreMasters(root,index,['sfxSample'],output)).rejects.toThrow('已有同名文件')
    } finally {
      await rm(root,{recursive:true})
    }
  })
})

describe('沈阳反向报站比对',()=>{
  const stations=[{name:'甲站'},{name:'乙站'}]
  const film={first:1,video:'id-1',clips:[[12,45]] as [number,number][]}
  const arrivals:Record<number,[number,number]>={0:[0,1.5],1:[1.5,1.5]}
  const chirp=(slope:number)=>Int16Array.from({length:RATE*1.5},(_,i)=>{
    const t=i/RATE
    return Math.round(20000*Math.sin(Math.PI*(600*t+slope*t*t)))
  })

  test('跨分块边界定位插入的片段，首选不符和区分度过低都不采纳',()=>{
    const signal=new Int16Array(RATE*47)
    const library=new Int16Array(RATE*3)
    const clip=chirp(1000)
    signal.set(clip,Math.round(9.12*RATE))
    library.set(clip)
    library.set(chirp(2200),RATE*1.5)
    const [match]=compareRide(film,stations,arrivals,signal,library)
    expect(match.firstMatch).toBe('甲站')
    expect(match.ratioToSecond).toBeGreaterThan(1.45)
    expect(match.announcementSeconds).toBe(9.12)
    const [wrong]=compareRide(film,stations,{0:[1.5,1.5],1:[0,1.5]},signal,library)
    expect(wrong.firstMatch).toBe('乙站')
    expect(wrong.announcementSeconds).toBeNull()
    library.set(clip,RATE*1.5)
    const [tie]=compareRide(film,stations,arrivals,signal,library)
    expect(tie.ratioToSecond).toBe(1)
    expect(tie.announcementSeconds).toBeNull()
  })
})
