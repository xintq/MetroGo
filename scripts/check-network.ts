#!/usr/bin/env bun
/** 逐条在隔离的 Chrome 窗口完成全程驾驶。只在该次试跑成功后替换上次有效记录。 */
import { mkdir,rename } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { lines,byId } from '../src/game/network.ts'

const [directory,direction='both',...args]=process.argv.slice(2)
const selected=args.filter(arg=>arg!=='--fourfold' && arg!=='--double')
const fourfold=args.includes('--fourfold')
const double=args.includes('--double')
if(fourfold && double)throw Error('只能选择一种行车倍速')
if(!directory||!['forward','reverse','both'].includes(direction)) {
  throw Error('用法为 bun scripts/check-network.ts 日志目录 [forward|reverse|both] [线路编号 …] [--fourfold|--double]')
}
const keys=selected.length?selected:lines.map(line=>line.id)
for(const key of keys)if(!Object.hasOwn(byId,key))throw Error('线路不存在 '+key)
const root=resolve(directory)
const runner=join(import.meta.dir,'check-route.ts')
const failures:string[]=[]
for(const side of direction==='both'?['forward','reverse']:[direction]){
  const dir=join(root,'verify-'+side)
  await mkdir(dir,{recursive:true})
  const title=side==='forward'?'正向':'反向'
  for(const key of keys){
    const args=[process.execPath,runner,key,'--compact']
    if(side==='reverse')args.push('--reverse')
    if(fourfold)args.push('--fourfold')
    if(double)args.push('--double')
    console.log(new Date().toISOString(),title,key,'发车')
    const file=join(dir,key+'.log')
    const temp=file+'.'+process.pid+'.partial'
    const stream=Bun.file(temp)
    const child=Bun.spawn(args,{stdout:stream,stderr:'pipe'})
    const message=await new Response(child.stderr).text()
    const result=await child.exited
    const text=await stream.text()
    if(result===0&&text.includes('全程通过 '+key+' ')){
      await rename(temp,file)
      console.log(text.trim().split('\n').at(-1))
    }else{
      const issue=file+'.failure'
      await Bun.write(temp,text+'\n'+message)
      await rename(temp,issue)
      failures.push(title+key)
      console.error('未通过',title,key,issue)
    }
  }
}
if(failures.length)throw Error('请核对运行记录 '+failures.join('、'))
