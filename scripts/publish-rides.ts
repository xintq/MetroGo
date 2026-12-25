#!/usr/bin/env bun
/** 仅接收已经封装完成、时码在片长内的静音画面。先复制文件，再原子更新游戏索引。 */
import { strict as assert } from 'node:assert'
import { constants,copyFile,rename,stat } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { rides,seasonalRides,type Ride } from '../src/game/recordings'

const root=resolve(import.meta.dir,'../public')
const directory=resolve(process.argv[2]??join(root,'rides'))
const staging=process.argv.includes('--available')
const recordings=[...Object.values(rides),...Object.values(seasonalRides)] as Ride[]
const installed:string[]=[]
for(const ride of recordings) {
  const name=ride.id+'.mp4'
  const out=join(root,'rides',name)
  const input=join(directory,name)
  const from=await Bun.file(input).exists()?input:out
  if(staging && !await Bun.file(from).exists())continue
  const probe=Bun.spawnSync(['ffprobe','-v','error','-show_entries','stream=codec_type,codec_name,duration,width,height','-of','json',from])
  if(probe.exitCode!==0)throw Error(probe.stderr.toString())
  const {streams}=JSON.parse(probe.stdout.toString())
  assert.equal(streams.length,1,name+' 仅保留一条画面轨')
  const film=streams[0]
  assert.equal(film.codec_type,'video')
  assert.equal(film.codec_name,'h264')
  const last=ride.clips.at(-1)![1]-ride.offset
  const duration=Number(film.duration)
  assert(ride.clips[0][0]>=ride.offset && last<=duration-.04,name+' 时码超出原片 '+last+' / '+duration)
  if(from!==out) {
    const prior=await stat(out).catch(()=>undefined)
    const source=await stat(from)
    if(!prior || prior.size!==source.size || prior.mtimeMs<source.mtimeMs) {
      await copyFile(from,out+'.part',constants.COPYFILE_FICLONE)
      await rename(out+'.part',out)
    }
  }
  console.log(ride.id,film.width+'×'+film.height,duration.toFixed(2)+' 秒',ride.clips.length+' 个区间')
  installed.push(ride.id)
}
const index=join(root,'api/rides.json')
await Bun.write(index+'.part',JSON.stringify(installed.sort())+'\n')
await rename(index+'.part',index)
console.log('本机可用实拍',installed.length,'/',recordings.length)
