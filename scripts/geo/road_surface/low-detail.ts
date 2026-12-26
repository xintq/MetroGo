#!/usr/bin/env bun
/** 比对高低画质的每一个铺装顶点，复核低画质侧墙、防撞栏与立柱。 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { columns, edges, exteriorClearance } from './clearance'
import { matchingLines } from './distant-walls'
import { pavement, readModels, type Model } from './faces'

export function samePavement(reference:Model[],models:Model[],line:string) {
  const high=reference.filter(item=>item.kind===0)
  const low=models.filter(item=>item.kind===0)
  if(high.length!==low.length)throw new Error(line+' 切换画质后路面块数不同')
  let count=0
  for(const [index,{tile,data}] of high.entries()){
    const simple=low[index]
    if(tile!==simple.tile || data.length!==simple.data.length || data.some((value,j)=>value!==simple.data[j])){
      throw new Error(`${line} 第 ${tile} 个地块在切换画质后路面位置不同`)
    }
    count+=data.length/9
  }
  if(!count)throw new Error(line+' 未导出有效的路面')
  return count
}

async function inspect(reference:string,low:string,line:string){
  const file=line+'.rendered'
  const high=await readModels(join(reference,'drawn',file),[0])
  const models=await readModels(join(low,file))
  const triangles=samePavement(high,models,line)
  const road=pavement(models)
  const sides=edges(models,road)
  const posts=columns(models,road)
  const corridor=new Float64Array(await Bun.file(join(reference,'source',line+'.corridor')).arrayBuffer())
  const track=exteriorClearance(models,corridor)
  const failures=sides.intrusions+sides.wallConflicts+posts.piers+posts.fixtures+track.conflicts
  if(failures)console.error(line,sides.samples.slice(0,2),sides.wallSamples.slice(0,2),posts.samples.slice(0,2),track.samples.slice(0,2))
  return {
    triangles,sides:sides.faces,horizontal:sides.pairs,wallPairs:sides.wallPairs,columns:posts.count,trackTests:track.tested,
    intrusions:sides.intrusions,wallConflicts:sides.wallConflicts,postConflicts:posts.piers+posts.fixtures,
    trackConflicts:track.conflicts,failures,
  }
}

export async function lowDetail(reference:string,low:string,report:string){
  const lines=matchingLines(join(reference,'drawn'),low)
  const records:Record<string,Awaited<ReturnType<typeof inspect>>>={}
  const totals:Record<string,number>={}
  for(const line of lines){
    const record=await inspect(reference,low,line)
    records[line]=record
    for(const [key,value] of Object.entries(record))totals[key]=(totals[key]??0)+value
    console.log(line,record.triangles,'片铺装相同，低画质干涉',record.failures)
  }
  await writeFile(report,JSON.stringify({lines:lines.length,totals,records},null,2)+'\n',{flag:'wx'})
  console.log(totals)
  if(totals.failures)throw new Error('发现低画质道路干涉')
}

if(import.meta.main) {
  const [reference,low,report,...extra]=Bun.argv.slice(2)
  if(!report || extra.length)throw new Error('用法 bun low-detail.ts 检查根目录 低画质目录 报告文件')
  await lowDetail(reference,low,report)
}
