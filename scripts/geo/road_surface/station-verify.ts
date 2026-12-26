#!/usr/bin/env bun
/** 用鸟瞰场景同一套网格逐站复核。报告只写入本次新建的目录。 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { placeKey, type Line } from '../../../src/game/network'
import type { SurfaceSite, SurfaceRail } from '../../../src/world/overground'
import { readJson } from './faces'
import { stationMesh } from './station-mesh'
import { verifyGeometry } from './station-audit-geometry'
import { rounded } from './station-audit-lines'

type Station=SurfaceSite & {rail:SurfaceRail;exits?:unknown[]}
type Measures=Record<string,number>
type Verification=ReturnType<typeof verifyGeometry>
interface RecordRow {
  point:number
  station:string
  lines:string[]
  counts:Measures
  maxima:Measures
}

const checks=['lines','intervals','roadJoints','roadFaces','crossings','interruptions','edgeFaces','wallFaces',
  'wallPairs','wallConflicts','edgeConflicts','objects','intrusions','railObjects','railConflicts','outsideSurfaces',
  'streetObjects','streetConflicts','sceneryConflicts','steepSections'] as const
const faults=['crossings','interruptions','edgeConflicts','intrusions','railConflicts','streetConflicts','sceneryConflicts',
  'steepSections','gradeOver20','crossfallOver20']

function structures(site:Station,c:Measures){
  function add(name:string,total=1) {
    c[name]=(c[name]??0)+total
  }
  for(const entry of site.streetEntries??[])add(entry?'entranceModels':'entranceMarkersOnly')
  for(const {streetHall:hall} of [site.rail,...site.connections??[]]){
    if(!hall)continue
    add('raisedHalls')
    add('hallStairs',hall.cores.length/5)
    add('hallPiers',hall.legs.length/3)
    add('hallFrames',hall.frames.length/4)
  }
  for(const tile of Object.values(site.tiles)){
    const details=tile.streetSites
    add('roadRows',tile.r.length)
    add('boreSegments',Object.keys(tile.stationBores??{}).length)
    add('approachSegments',Object.keys(tile.stationApproaches??{}).length)
    add('ruralSections',Object.keys(tile.stationAccess??{}).length)
    add('frontageAdjustments',Object.keys(details?.plots??{}).length)
    add('removedAprons',details?.aprons?.length??0)
    add('treesInRoad',Object.values(details?.trees??{}).reduce((sum,list)=>sum+list.length,0))
    add('ties',(tile.stationTies??[]).reduce((sum,row)=>sum+row.length/2,0))
    add('mappedLocalEnds',tile.stationEnds?.length??0)
    for(const ground of details?.grounds??[]){
      add(ground.kind==='parking'?'parkingAreas':'sportsAreas')
      add('destinationPaths',ground.walks?.length??0)
    }
    for(const marker of tile.stationEnds??[]){
      if(marker.sign)add(marker.kind==='parking_aisle'?'parkingSigns':marker.works?'constructionSigns':'deadEndSigns')
    }
    const walkNames={station:'stationPaths',building:'doorPaths',footway:'walkLinks'}
    for(const link of tile.walkAccess??[])add(walkNames[link.target])
    for(const track of tile.stationTrams??[]){
      add('tramViews')
      add('tramIslands',track.platforms.filter(p=>!p.mark).length)
      add('boardingZones',track.platforms.filter(p=>p.mark).length)
      add('shelters',track.platforms.filter(p=>p.shelter).length)
      for(let i=1;i<track.rows.length;i++){
        add(track.rows[i-1][5]===null&&track.rows[i][5]===null?'embeddedPanels':'raisedPanels')
      }
    }
    for(const plan of tile.stationPaving??[]){
      if(plan.sources?.length){
        add('bridgeGroups')
        add('fittedSegments',Object.values(plan.rows??{}).reduce((sum,rows)=>sum+rows.length,0))
      }
      add('columns',(plan.columns?.length??0)/4)
      add('frames',(plan.frames?.length??0)/7)
      add('sharedFaces',plan.joins?.length??0)
    }
    for(const deck of tile.stationDecks??[]){
      if(deck.overpass?.way===907042296 || deck.overpass?.way===907042301)add('customEntrances',2)
    }
    for(const mouth of tile.stationPassages??[]){
      if(mouth.sharedWith)add('sharedEntrances')
      else if(mouth.mode==='guide'){
        const row=tile.r[mouth.row],end=1+3*mouth.end
        add(Math.hypot(row[end],row[end+2])>=695?'distantGuides':'limitedGuides')
      }else add('modeledEntrances')
      if(mouth.through)add('throughEnds')
      if(mouth.gallery)add('galleries')
      if(mouth.bank)add('banks')
    }
  }
}

function summarize(point:number,station:string,site:Station,verification:Verification):RecordRow {
  const {report,walking,trams}=verification
  const counts:Measures={...verification.counts}
  const maxima:Measures={...verification.maxima}
  structures(site,counts)
  if([461,462,463].includes(point) && (counts.boreSegments!==64 || counts.galleries!==1 || counts.throughEnds!==2)){
    throw new Error(point+' 河口双幅公路没有完整接通')
  }
  for(const field of checks)counts[field]=report[field]
  counts.frontagePieces=report.scenery.lots.pieces
  counts.checkedTrees=report.scenery.trees.checked
  counts.clippedAtBorder=report.endsAtMapBorder.length
  for(const field of ['maximumGap','maximumStep','maximumJointStep','surfacePeak'] as const)maxima[field]=report[field]
  if(walking){
    counts.walkSegments=walking.segments
    counts.walkIntervals=walking.pieces
    counts.walkFaces=walking.surfaceFaces
    const [walkGap,walkStep,walkGrade]=walking.maximum
    Object.assign(maxima,{walkGap,walkStep,walkGrade})
  }
  if(trams){
    counts.tramSegments=trams.segments
    counts.tramIntervals=trams.pieces
    counts.tramFaces=trams.deckFaces
    const [tramGap,tramStep,tramGrade]=trams.maximum
    Object.assign(maxima,{tramGap,tramStep,tramGrade})
  }
  return {point,station,lines:[site.rail,...site.connections??[]].map(rail=>rail.line),counts,maxima}
}

const columns=['站区','线路','站名','车行路段含渐隐区','测点','最大纵坡(%)','最大横坡(%)','实绘断面线','公共节点',
  '路口最大错台(mm)','最大缺口(mm)','最大错台(mm)','桥面分组','实体洞门','共用洞门的另一幅路','贯通洞内路段',
  '进洞接坡调整段','停车场','球场','路端接道','进洞标线','远景导向','街角退让','接往站门','接往楼前','接往原步道',
  '停车标志','尽端标志','施工提示','实体侵入','轮迹超限区段']

function csvRows(records:RecordRow[]) {
  function decimal(value:number,places:number) {
    const n=rounded(value,places)
    return Number.isInteger(n)?n.toFixed(1):String(n)
  }
  function csv(value:number|string) {
    return typeof value==='string' && /[,"\n\r]/.test(value)?'"'+value.replaceAll('"','""')+'"':value
  }
  const lines=[columns.join(',')]
  for(const {point,station,lines:routes,counts:c,maxima:m} of records){
    const row=[point,routes.join('/'),station,c.sampledSegments,c.observations,
      decimal(m.grade*100,4),decimal(m.crossfall*100,4),c.lines,c.roadJoints,
      decimal(m.maximumJointStep*1000,3),decimal(m.maximumGap*1000,3),decimal(m.maximumStep*1000,3),
      c.bridgeGroups,(c.modeledEntrances??0)+(c.customEntrances??0),c.sharedEntrances,c.boreSegments,c.approachSegments,
      c.parkingAreas,c.sportsAreas,c.destinationPaths,c.limitedGuides,c.distantGuides,c.frontageAdjustments,
      c.stationPaths,c.doorPaths,c.walkLinks,c.parkingSigns,c.deadEndSigns,c.constructionSigns,
      c.intrusions+c.streetConflicts+c.railConflicts+c.sceneryConflicts,c.steepSections]
    lines.push(row.map(value=>csv(value??0)).join(','))
  }
  return '\uFEFF'+lines.join('\n')+'\n'
}

function emit(directory:string,name:string,data:unknown) {
  return writeFile(join(directory,name+'.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx'})
}

export async function verifyStations(api:string,output:string) {
  const network=await readJson<Line[]>(join(api,'network.json'))
  const {places}=await readJson<{places:Record<string,{point:number}>}>(join(api,'places.json'))
  const codes=new Map<number,string>()
  for(const line of network)for(const station of line.stations){
    if(station.type==='tunnel')continue
    const point=places[placeKey(line,station.name)].point
    if(!Number.isSafeInteger(point))throw new Error(station.name+' 站区编号无效')
    if(line.city==='cq' && !Bun.file(join(api,'parks',point+'.gz')).size)throw new Error(station.name+' 缺少站区植被图层')
    if(!codes.has(point))codes.set(point,station.name)
  }
  if(codes.size!==226)throw new Error('露天站区数量异常 '+codes.size)
  const verify=join(output,'verify'),summary=join(output,'summary')
  await mkdir(verify)
  await mkdir(summary)
  const records:RecordRow[]=[],failed:string[]=[]
  const results:Record<number,unknown>={}
  const totals:Measures={},maxima:Measures={}
  for(const [point,station] of [...codes.entries()].sort((a,b)=>a[0]-b[0])){
    const site=await readJson<Station>(join(api,'places',point+'.gz'))
    if(!site.rail || (site.exits?.length??0)!==(site.streetEntries?.length??0))throw new Error(point+' 车站出入口或轨道资料不完整')
    const mesh=stationMesh(site,{models:true,railwork:true,plots:true})
    const verification=verifyGeometry(api,point,site.tiles,mesh)
    const {report,trams}=verification
    if(!report.railObjects || !mesh.footprints)throw new Error(point+' 未完整检测车道、轨道及街边物件')
    if(['dl201','dl202'].includes(site.rail.line) && !trams)throw new Error(point+' 未生成电车嵌轨路面')
    results[point]={station,...report}
    await emit(verify,String(point),results[point])
    const row=summarize(point,station,site,verification)
    const issues=faults.filter(key=>row.counts[key])
    if(issues.length)failed.push(point+' '+station+' '+issues.join('/'))
    records.push(row)
    for(const [key,value] of Object.entries(row.counts))totals[key]=(totals[key]??0)+value
    for(const [key,value] of Object.entries(row.maxima))maxima[key]=Math.max(maxima[key]??0,value)
    if(records.length%25===0)console.log('站区网格',records.length,'/',codes.size,station)
  }
  await emit(verify,'stations',results)
  if(failed.length)throw new Error('站区道路需复查 '+failed.join('，'))
  const entrances=['modeledEntrances','customEntrances','sharedEntrances','limitedGuides','distantGuides']
    .reduce((n,key)=>n+(totals[key]??0),0)
  if(entrances!==434 || totals.tramViews!==36 || totals.throughEnds!==2+2*totals.galleries)throw new Error('站区洞门或电车路段未装齐')
  if(totals.galleries!==3 || totals.boreSegments!==192)throw new Error('双幅通道路段或两侧门楣数量有误')
  if(totals.limitedGuides || totals.distantGuides!==99)throw new Error('站区非渐隐范围内有公路洞口缺失')
  await emit(summary,'station-network',{sites:records.length,totals,maxima,stations:records})
  await writeFile(join(summary,'station-network.csv'),csvRows(records),{flag:'wx'})
  console.log('站区实绘复核通过，',records.length,'个站区，',totals.sampledSegments,'个车行路段，',totals.observations,'个测点')
}

if(import.meta.main){
  const [api,output]=Bun.argv.slice(2)
  if(!api || !output || Bun.argv.length!==4)throw new Error('用法 bun scripts/geo/road_surface/station-verify.ts API目录 输出目录')
  await verifyStations(api,output)
}
