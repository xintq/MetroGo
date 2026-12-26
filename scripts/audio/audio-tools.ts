import { closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export const ROOT=resolve(import.meta.dir,'../..')
export const RATE=16000
export const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value))

export function directory(input:string) {
  if(input==='~')return homedir()
  return input.startsWith('~/')?resolve(homedir(),input.slice(2)):resolve(input)
}

/** 保留原时码表的舍入方式。精确位于两个十进制刻度中间时取偶数。 */
export function round(value:number,digits=0) {
  if(Math.abs(value*2**(digits+1))%2===1){
    const scale=10**digits
    return Math.round(value*scale/2)*2/scale
  }
  return Number(value.toFixed(digits))
}

/** 只读取指定区间。跳过 LIST 等附加块，不假定所有 WAV 都有 44 字节的文件头。 */
export function readWav(file:string,start=0,end?:number,clipEnd=false):Float64Array {
  const fd=openSync(file,'r')
  function read(offset:number,size:number){
    const bytes=Buffer.allocUnsafe(size)
    let filled=0
    while(filled<size){
      const count=readSync(fd,bytes,filled,size-filled,offset+filled)
      if(!count)throw new Error(file+' 录音数据不完整')
      filled+=count
    }
    return bytes
  }
  try {
    const header=read(0,12)
    if(header.toString('ascii',0,4)!=='RIFF' || header.toString('ascii',8)!=='WAVE')throw new Error(file+' 不是 WAV 录音')
    const limit=header.readUInt32LE(4)+8
    let pcm=false
    let cursor=12
    while(cursor+8<=limit){
      const chunk=read(cursor,8)
      const kind=chunk.toString('ascii',0,4)
      const size=chunk.readUInt32LE(4)
      cursor+=8
      if(cursor+size>limit)throw new Error(file+' WAV 区块长度无效')
      if(kind==='fmt ' && size>=16){
        const fmt=read(cursor,16)
        pcm=fmt.readUInt16LE(0)===1 && fmt.readUInt16LE(2)===1 && fmt.readUInt32LE(4)===RATE &&
          fmt.readUInt16LE(12)===2 && fmt.readUInt16LE(14)===16
      }
      if(kind==='data'){
        if(!pcm || size%2)throw new Error(file+' 需要 16 kHz 单声道 PCM16')
        const first=round(start*RATE)
        const until=end===undefined?size/2:end*RATE
        const last=round(clipEnd?Math.min(size/2,until):until)
        if(!Number.isFinite(first+last) || start<0 || last<=first || last>size/2 || (!clipEnd && until>size/2)){
          throw new Error(file+' 切片超出原片长度')
        }
        const raw=read(cursor+first*2,(last-first)*2)
        const signal=new Float64Array(last-first)
        for(let i=0;i<signal.length;i++)signal[i]=raw.readInt16LE(i*2)/32768
        return signal
      }
      cursor+=size+(size%2)
    }
    throw new Error(file+' 缺少音频数据')
  } finally {
    closeSync(fd)
  }
}

export function ffmpeg(args:string[],input?:Uint8Array) {
  const result=Bun.spawnSync(['ffmpeg','-nostdin','-loglevel','error',...args],{stdin:input??'ignore',stdout:'pipe',stderr:'pipe'})
  if(!result.success)throw new Error('FFmpeg 处理失败 '+result.stderr.toString().trim())
  return result.stdout
}

export function decodeClip(file:string,start:number,end:number,rate:number):Float64Array {
  if(!(end>start && start>=0))throw new Error(file+' 录音区间无效')
  const raw=ffmpeg(['-ss',String(start),'-i',file,'-t',String(round(end-start,4)),'-ac','1','-ar',String(rate),'-f','f32le','-'])
  if(raw.length%4 || Math.abs(raw.length/4/rate-(end-start))>=.01)throw new Error(file+' 片段时长与时码不符')
  const samples=new Float64Array(raw.length/4)
  for(let i=0;i<samples.length;i++)samples[i]=raw.readFloatLE(i*4)
  return samples
}

export function encodeMp3(target:string,parts:Float64Array[],rate:number,bitrate:string,format:'f32le'|'s16le'='f32le') {
  const length=parts.reduce((sum,part)=>sum+part.length,0)
  const pcm=format==='s16le'?new Int16Array(length):new Float32Array(length)
  let offset=0
  for(const part of parts){
    if(format==='s16le'){
      for(const sample of part)pcm[offset++]=clamp(sample,-.97,.97)*32767
    } else {
      pcm.set(part,offset)
      offset+=part.length
    }
  }
  mkdirSync(dirname(target),{recursive:true})
  const temp=join(dirname(target),'.'+crypto.randomUUID()+'.mp3')
  try {
    ffmpeg(['-f',format,'-ar',String(rate),'-ac','1','-i','-','-c:a','libmp3lame','-ar','24000',
      '-b:a',bitrate,'-write_xing','1','-map_metadata','-1',temp],new Uint8Array(pcm.buffer))
    renameSync(temp,target)
  } finally {
    rmSync(temp,{force:true})
  }
}

export function writeJson(file:string,data:unknown,pretty=true) {
  mkdirSync(dirname(file),{recursive:true})
  const temp=join(dirname(file),'.'+crypto.randomUUID()+'.json')
  try {
    writeFileSync(temp,JSON.stringify(data,null,pretty?2:undefined)+'\n',{flag:'wx'})
    renameSync(temp,file)
  } finally {
    rmSync(temp,{force:true})
  }
}

/** 同一批音轨和索引全部生成后再发布。损坏的原片或编码失败不会替换现有文件。 */
export function publishAudio(output:string,build:(stage:string)=>void) {
  mkdirSync(output,{recursive:true})
  const root=realpathSync(output)
  const stage=mkdtempSync(join(root,'.metrogo-audio-'))
  try {
    build(stage)
    const files=[...new Bun.Glob('**/*').scanSync({cwd:stage,onlyFiles:true})]
    for(const name of files){
      const target=join(root,name)
      const parent=dirname(target)
      mkdirSync(parent,{recursive:true})
      const existing=lstatSync(target,{throwIfNoEntry:false})
      if(realpathSync(parent)!==parent || (existing && !existing.isFile()))throw new Error('输出位置无效 '+name)
    }
    for(const name of files)renameSync(join(stage,name),join(root,name))
  } finally {
    rmSync(stage,{recursive:true})
  }
}

export function rms(samples:Float64Array) {
  let total=0
  for(const sample of samples)total+=sample*sample
  return Math.sqrt(total/samples.length)
}

export function fade(samples:Float64Array,fadeIn:number,fadeOut=fadeIn) {
  if(fadeIn+fadeOut>samples.length)throw new Error('录音比淡入淡出区间短')
  for(let i=0;i<fadeIn;i++)samples[i]*=i/Math.max(1,fadeIn-1)
  for(let i=0;i<fadeOut;i++)samples[samples.length-i-1]*=i/Math.max(1,fadeOut-1)
}

export function crossfade(samples:Float64Array,size:number) {
  if(size<2 || size*2>samples.length)throw new Error('循环录音长度不足')
  const end=samples.length-size
  for(let i=0;i<size;i++){
    const weight=i/(size-1)
    samples[i]=samples[i]*weight+samples[end+i]*(1-weight)
  }
  return samples.subarray(0,end)
}

/** 居中的滑动均方值。边界对称延拓，偶数窗口左侧多取一个样本。 */
export function movingPower(samples:Float64Array,width:number) {
  const result=new Float64Array(samples.length)
  const length=samples.length
  if(!length || !Number.isInteger(width) || width<1)throw new Error('均方值窗口长度无效')
  function power(i:number) {
    const j=((i%(2*length))+2*length)%(2*length)
    const value=samples[j<length?j:2*length-j-1]
    return value*value
  }
  const left=Math.floor(width/2)
  let total=0
  for(let i=-left;i<width-left;i++)total+=power(i)
  for(let i=0;i<length;i++){
    result[i]=Math.max(0,total/width)
    total+=power(i+width-left)-power(i-left)
  }
  return result
}

export { bandpass } from './butterworth'
