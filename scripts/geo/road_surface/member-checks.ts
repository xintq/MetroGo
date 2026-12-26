#!/usr/bin/env bun
/** 核对道路上方 4.2 米内的站房、轨道结构与隧道内衬。 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { instances } from './clearance'
import { compare, pavement, readJson, readModels, signedArea, type FaceIndex, type Model } from './faces'

interface Catalog {
  stats:{id:string;faces:number;near:number}
  catalog:Record<string,unknown>[]
}

export function liningConflicts(models:Model[],road:FaceIndex) {
  const failures:number[][]=[]
  let total=0
  for(const {kind,tile,data} of models){
    if(kind!==1)continue
    total+=data.length/9
    for(let i=0;i<data.length;i+=9){
      if(Math.abs(signedArea(data,i/9))<=1e-8)continue
      const x0=Math.min(data[i],data[i+3],data[i+6]),x1=Math.max(data[i],data[i+3],data[i+6])
      const z0=Math.min(data[i+2],data[i+5],data[i+8]),z1=Math.max(data[i+2],data[i+5],data[i+8])
      for(const j of road.query(x0,z0,x1,z1)){
        const {low,high,area}=compare(road.faces,j,data,i/9)
        // 这里的高差为沥青减洞壁。上跨道路须在拱外，下穿道路须在拱壳以下。
        if(low<-.045 && high>-4.2 && area>.00008){
          failures.push([tile,j,Number((-high).toFixed(4)),Number((-low).toFixed(4)),Number(area.toFixed(5))])
        }
      }
    }
  }
  return {total,failures}
}

async function check(drawn:string,line:string) {
  const info=await readJson<Catalog>(join(drawn,line+'.members.json'))
  const models=await readModels(join(drawn,line+'.members'))
  const road=pavement(await readModels(join(drawn,line+'.rendered'),[0]))
  if(info.stats.id!==line || info.stats.faces!==road.count)throw new Error(line+' 路面和轨旁结构并非同一次导出')
  const obstacles:number[][]=[]
  let compared=0
  for(const kind of [2,3,4]){
    const {count,issues}=instances(models,road,kind,4.2)
    compared+=count
    for(const issue of issues)obstacles.push(issue)
  }
  if(compared!==info.stats.near)throw new Error(line+' 铁路实体数量不一致')
  const {total,failures}=liningConflicts(models,road)
  const samples=[...obstacles.slice(0,16),...failures.slice(0,16)].map(([id,face,low,high,area,...bounds])=>
    ({...info.catalog[id],face,low,high,area,bounds}))
  return {...info.stats,lining:total,conflicts:obstacles.length,crossings:failures.length,samples}
}

export async function memberChecks(drawn:string,reports:string,lines:string[]) {
  await mkdir(reports,{recursive:true})
  const files=new Bun.Glob('*.members.json')
  const selected=lines.length?lines:[...files.scanSync({cwd:drawn,onlyFiles:true})].map(name=>name.split('.')[0]).sort()
  let total=0
  for(const line of selected){
    if(line==='dl201' || line==='dl202')continue
    const result=await check(drawn,line)
    total+=result.conflicts+result.crossings
    await writeFile(join(reports,line+'.json'),JSON.stringify(result))
    console.log(line,'实体干涉',result.conflicts,'洞壁干涉',result.crossings)
  }
  if(total)throw new Error(`发现 ${total} 处轨旁净空问题，详见 ${reports}`)
}

if(import.meta.main){
  const [drawn,reports,...lines]=Bun.argv.slice(2)
  if(!reports)throw new Error('用法 bun member-checks.ts 实绘目录 报告目录 [线路...]')
  await memberChecks(drawn,reports,lines)
}
