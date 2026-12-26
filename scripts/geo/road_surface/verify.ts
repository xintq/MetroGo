#!/usr/bin/env bun
/** 直接读取 Three.js 输出的顶点、实例矩阵和轮迹，逐线独立验收。 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Road } from '../../../src/world/roads'
import type { GeoTile } from '../../../src/world/street-projection'
import type { StreetPlan } from '../../../src/world/road-plan'
import { pavement, readJson, readModels } from './faces'
import { centerlines } from './street-profile'
import { columns, edges, exteriorClearance } from './clearance'
import { inspectLanes } from './lane-audit'
import { bents, crossbeams, foundations, signs } from './street-supports'
import { crossings, terrain, waterfront, railworks } from './surface-audit'

interface Scene {roads:Road[];tiles:Record<string,GeoTile>}
type Tracks=Record<string,{water?:[number,number[][]][]}>

export async function inspect(api:string,source:string,plans:string,drawn:string,id:string,tracks:Tracks){
  const scene=await readJson<Scene>(join(api,'scenes',id+'.gz'))
  const plan=await readJson<StreetPlan>(join(plans,id+'.gz'))
  const models=await readModels(join(drawn,id+'.rendered'))
  const paving=pavement(models)
  if(!paving.count)throw new Error(id+' 缺少实绘铺装')
  const corridor=new Float64Array(await Bun.file(join(source,id+'.corridor')).arrayBuffer())
  const tunnels=id==='dl201'||id==='dl202'?new Float64Array():
    new Float64Array(await Bun.file(join(source,id+'.tunnels')).arrayBuffer())
  const profile=centerlines(scene.roads,plan,paving)
  const separation=crossings(paving,corridor)
  const supports=foundations(models,scene.tiles,plan,tunnels)
  const markers=signs(models,paving,plan)
  const {levels,report:land}=terrain(join(drawn,id+'.ground'),scene.tiles,plan,paving,supports.probes.concat(markers.probes))
  const signsReport=markers.check(levels.subarray(supports.probes.length))
  const rims={...edges(models,paving),foundations:supports.check(levels)}
  const posts={...columns(models,paving),crossbeams:crossbeams(models,paving,plan.frames),
    bents:bents(models,paving,plan.bents),railVolume:exteriorClearance(models,corridor)}
  const water=await waterfront(paving,plan,tracks[id]?.water??[],drawn,id)
  const structures=await railworks(paving,join(drawn,id+'.substructure'))
  const lanes=new Float64Array(await Bun.file(join(drawn,id+'.lanes')).arrayBuffer())
  const {wheelContact,traffic}=inspectLanes(paving,lanes,models)
  const {traces}=wheelContact
  const failures=profile.missing+profile.steps+profile.over20+profile.sharp+profile.junctionNodes.failed+
    profile.trim.failed+separation.degenerate+separation.overlaps+separation.tooClose+separation.rail+
    separation.tramStreet+land.inverted+land.buried+rims.intrusions+rims.wallConflicts+rims.foundations.failures+
    posts.piers+posts.fixtures+posts.crossbeams.failures+posts.bents.missing+posts.bents.conflicts+
    posts.railVolume.conflicts+structures.obstacles+structures.soil+traffic.blocked+signsReport.conflicts+
    water.failures+wheelContact.missing+traces.missing+traces.steps+traces.sharp
  return {line:id,failures,profile,separation,terrain:land,edges:rims,columns:posts,signs:signsReport,
    railworks:structures,traffic,wheelContact,water}
}

if(import.meta.main){
  const [api,source,plans,drawn,reports,...selected]=Bun.argv.slice(2)
  if(!reports)throw new Error('用法 bun verify.ts 数据目录 参考断面 铺装目录 实绘目录 报告目录 [线路编号 …]')
  await mkdir(reports,{recursive:true})
  const lines=selected.length?selected:[...new Bun.Glob('*.gz').scanSync(join(api,'scenes'))].map(name=>name.slice(0,-3)).sort()
  const tracks=await readJson<Tracks>(join(api,'tracks.json'))
  let total=0
  for(const id of lines){
    const start=performance.now()
    const result=await inspect(api,source,plans,drawn,id,tracks)
    await writeFile(join(reports,id+'.json'),JSON.stringify(result,null,2)+'\n')
    total+=result.failures
    console.log(id,((performance.now()-start)/1000).toFixed(2),'秒',result.profile.segments,'段，异常',result.failures)
    Bun.gc(true)
  }
  if(total)throw new Error(`发现 ${total} 处道路模型问题，详见 ${reports}`)
}
