#!/usr/bin/env bun
/** 以完整近景路面为准，核实外围地块的侧墙、桥底与防撞栏。 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { edges } from './clearance'
import { pavement, readModels } from './faces'

export function matchingLines(reference:string,variant:string){
  const glob=new Bun.Glob('*.rendered')
  const files=(cwd:string)=>[...glob.scanSync({cwd,onlyFiles:true})].sort()
  const a=files(reference),b=files(variant)
  if(!a.length || a.length!==b.length || a.some((name,i)=>name!==b[i]))throw new Error('实绘模型的线路清单不同或为空')
  return a.map(name=>name.slice(0,-'.rendered'.length))
}

export async function distantWalls(drawn:string,outer:string,report:string) {
  const lines=matchingLines(drawn,outer)
  const records:Record<string,ReturnType<typeof edges>>={}
  const totals={faces:0,pairs:0,intrusions:0,wallPairs:0,wallConflicts:0}
  for(const id of lines){
    const road=pavement(await readModels(join(drawn,id+'.rendered'),[0]))
    const result=edges(await readModels(join(outer,id+'.rendered'),[1]),road)
    if(!result.faces)throw new Error(id+' 未读到竖向封边')
    records[id]=result
    for(const key of Object.keys(totals) as (keyof typeof totals)[])totals[key]+=result[key]
    console.log(id,result.faces,'个侧面与桥板，侵入车道',result.wallConflicts,'处，水平交叠',result.intrusions,'处')
  }
  await writeFile(report,JSON.stringify({lines:lines.length,...totals,records},null,2)+'\n',{flag:'wx'})
  console.log(totals)
  if(totals.wallConflicts || totals.intrusions)throw new Error('存在远景构件侵入车道，请查看报告中的路面编号与墙面编号')
}

if(import.meta.main){
  const [drawn,outer,report,...extra]=Bun.argv.slice(2)
  if(!report || extra.length)throw new Error('用法 bun distant-walls.ts 近景目录 远景目录 报告文件')
  await distantWalls(drawn,outer,report)
}
