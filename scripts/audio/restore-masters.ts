#!/usr/bin/env bun
/** 核对录音归档。只有指定输出目录才解码，视频和专用时码音轨仅核验原件。 */
import { constants, createReadStream } from 'node:fs'
import { copyFile, mkdir, mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { RATE, ROOT, directory, ffmpeg } from './audio-tools'

export interface Master {
  file:string
  video:string
  author:string
  title:string
  sha256:string
}

export async function masterIndex():Promise<Record<string,Master>> {
  return Bun.file(join(ROOT,'docs/recording-masters.json')).json()
}

export async function verifyMaster(root:string,name:string,item:Master) {
  const original=await realpath(resolve(root,item.file))
  const file=relative(root,original)
  if(!file || file==='..' || file.startsWith('..'+sep) || isAbsolute(file)) {
    throw new Error(`${name} 不在指定母带目录内`)
  }
  const hash=new Bun.CryptoHasher('sha256')
  for await(const chunk of createReadStream(original,{highWaterMark:1024*1024}))hash.update(chunk)
  if(hash.digest('hex')!==item.sha256)throw new Error(`${name} 与归档索引不符`)
  return original
}

async function restore(name:string,original:string,item:Master,output:string) {
  const wav=join(output,name+'.wav')
  const metadata=name.startsWith('sfx')?join(output,'captures'):output
  const info=join(metadata,name+'.info.json')
  await mkdir(metadata,{recursive:true})
  if(await realpath(metadata)!==metadata)throw new Error('输出子目录不能是符号链接')
  if(await Bun.file(wav).exists() || await Bun.file(info).exists()) {
    throw new Error(`请使用新的输出目录，已有同名文件 ${name}`)
  }

  const temp=await mkdtemp(join(output,'.decode-'))
  try {
    const target=join(temp,'mono.wav')
    ffmpeg(['-i',original,'-map','0:a:0','-vn','-ac','1','-ar',String(RATE),'-c:a','pcm_s16le',target])
    await copyFile(target,wav,constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE)
    try {
      const data={id:item.video,title:item.title,uploader:item.author}
      await writeFile(info,JSON.stringify(data),{flag:'wx'})
    } catch(error) {
      await unlink(wav)
      throw error
    }
  } finally {
    await rm(temp,{recursive:true})
  }
}

export async function restoreMasters(masters:string,index:Record<string,Master>,only?:string[],output?:string) {
  const root=await realpath(directory(masters))
  const names=only??Object.keys(index)
  const unknown=names.filter(name=>!Object.hasOwn(index,name))
  if(unknown.length)throw new Error('未知母带编号 '+unknown.join('、'))
  let destination:string|undefined
  if(output) {
    await mkdir(directory(output),{recursive:true})
    destination=await realpath(directory(output))
  }
  let decoded=0
  for(const name of names) {
    const item=index[name]
    const original=await verifyMaster(root,name,item)
    if(destination && !name.includes('/')) {
      await restore(name,original,item,destination)
      decoded++
    }
  }
  return {count:names.length,decoded}
}

const usage='用法：bun scripts/audio/restore-masters.ts <RecordingMasters 目录> [--output 新目录] [--only 编号 ...]'

if(import.meta.main) {
  const args=Bun.argv.slice(2)
  if(args.includes('--help') || args.includes('-h')) {
    console.log(usage+'\n省略 --output 时只校验文件。')
    process.exit(0)
  }
  let masters:string|undefined
  let output:string|undefined
  let only:string[]|undefined
  while(args.length) {
    const arg=args.shift()!
    if(arg==='--only' || arg.startsWith('--only=')) {
      only=arg==='--only'?[]:[arg.slice('--only='.length)]
      while(args.length && !args[0].startsWith('-'))only.push(args.shift()!)
      if(!only.length || !only[0])throw new Error(usage)
    } else if(arg==='--output' || arg.startsWith('--output=')) {
      output=arg==='--output'?args.shift():arg.slice('--output='.length)
      if(!output || output.startsWith('--'))throw new Error(usage)
    } else if(!arg.startsWith('-') && !masters)masters=arg
    else throw new Error(usage)
  }
  if(!masters)throw new Error(usage)
  const {count,decoded}=await restoreMasters(masters,await masterIndex(),only,output)
  console.log(`核对了 ${count} 份母带，解码 ${decoded} 段录音`)
}
