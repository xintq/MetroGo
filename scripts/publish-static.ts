#!/usr/bin/env bun
/** 增量同步本地媒体。构建脚本只替换实际改变的文件，服务中的视频可以继续读取。 */
import { constants,copyFile,mkdir,rename,stat,utimes } from 'node:fs/promises'
import { join,resolve,dirname } from 'node:path'

const source=resolve(import.meta.dir,'../public')
const dest=resolve(import.meta.dir,'../dist')
const files=[...new Bun.Glob('**/*').scanSync({cwd:source,onlyFiles:true})]
let replaced=0
let next=0
const directories=new Set<string>()
async function copyAssets() {
  while (next<files.length) {
    const name=files[next++]
    const from=join(source,name)
    const to=join(dest,name)
    const current=await stat(from)
    const saved=await stat(to).catch(()=>null)
    if(saved && saved.size===current.size && Math.abs(saved.mtimeMs-current.mtimeMs)<.1)continue
    const parent=dirname(to)
    if (!directories.has(parent)){
      await mkdir(parent,{recursive:true})
      directories.add(parent)
    }
    const temp=to+'.new'
    await copyFile(from,temp,constants.COPYFILE_FICLONE)
    await utimes(temp,current.mtimeMs/1000,current.mtimeMs/1000)
    await rename(temp,to)
    replaced++
  }
}
await Promise.all(Array.from({length:6},copyAssets))

// 启动时读取的线路、轨道和站点 JSON 在构建时压缩，避免占用行车模拟的主线程。
const compressed=join(dest,'.gzip')
await mkdir(compressed,{recursive:true})
for(const name of new Bun.Glob('*.json').scanSync({cwd:join(dest,'api'),onlyFiles:true})) {
  const file=Bun.file(join(dest,'api',name))
  if(file.size<1024)continue
  const output=join(compressed,name+'.gz')
  const previous=Bun.file(output)
  if(!replaced && await previous.exists() && previous.lastModified===file.lastModified)continue
  const temp=output+'.new'
  await Bun.write(temp,Bun.gzipSync(await file.bytes(),{level:6}))
  const modified=new Date(file.lastModified)
  await utimes(temp,modified,modified)
  await rename(temp,output)
}
console.log(`已同步 ${replaced} 个文件，共 ${files.length} 个本地资源。`)
