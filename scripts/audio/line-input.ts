import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { parseArgs } from 'node:util'
import { ROOT, directory } from './audio-tools'

export function lineArguments(allowSelection=false,defaultOutput=ROOT) {
  const {values,positionals}=parseArgs({
    args:Bun.argv.slice(2),
    options:{output:{type:'string'},help:{type:'boolean',short:'h'}},
    allowPositionals:true,
  })
  const selection=allowSelection?' [线路编号 ...]':''
  const usage=`bun scripts/audio/${basename(Bun.argv[1])} <录音目录>${selection} [--output ${defaultOutput===ROOT?'输出根目录':'静态资源目录'}]`
  if(values.help) {
    console.log(usage+'\n省略 --output 时更新项目内的音轨、时码和来源信息。')
    process.exit(0)
  }
  const [input,...selected]=positionals
  if(!input || (!allowSelection && selected.length) || values.output==='')throw new Error(usage)
  return {input:directory(input),output:values.output?directory(values.output):defaultOutput,selected}
}

export function recordingInfo(input:string,name:string,door=false) {
  const folder=!door && name.startsWith('sfx')?join(input,'captures'):input
  const file=join(folder,name+(door?'.json':'.info.json'))
  const metadata=JSON.parse(readFileSync(file,'utf8'))
  if(![metadata?.id,metadata?.uploader,metadata?.title].every(value=>typeof value==='string' && value)) {
    throw new Error(`${name} 缺少原始录音编号、作者或标题`)
  }
  const {id,uploader,title}=metadata as {id:string;uploader:string;title:string}
  return {id,uploader,title}
}
