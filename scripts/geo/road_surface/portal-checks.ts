#!/usr/bin/env bun
/** 在上传精度下独立检查洞口坡面、车道、轨道净空和周围建筑。 */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import Flatbush from 'flatbush'
import { intersection, type Pair, type Ring } from 'polygon-clipping'
import type { StreetPlan } from '../../../src/world/road-plan'
import { unitShape, verticalRange } from './clearance'
import { clipSegment, compare, FaceIndex, heightAt, pavement, readJson, readModels, signedArea, type Model } from './faces'
import { siteFill, vergeFeet } from './portal-banks'
import { archFaces, portalMesh, rockMesh } from './portal-envelope'
import { bounds, candidates, distanceToRing, nearRings, polygonArea, triangle } from './site-geometry'
import { overlaps } from './surface-audit'

type Plot=[label:string,building:number,piece:number,low:number,high:number,coords:number[]]
type Mesh=ReturnType<typeof portalMesh>

/** 竖墙在平面上只剩线段。每个墙面与同一块沥青的交线要合并后才能比较上下沿。 */
export function wallsOverRoad(walls:number[],street:FaceIndex) {
  let count=0
  for(let i=0;i<walls.length/9;i++){
    const offset=i*9
    const bottom=Math.min(walls[offset+1],walls[offset+4],walls[offset+7])
    const top=Math.max(walls[offset+1],walls[offset+4],walls[offset+7])
    for(const j of candidates(street,walls,i)){
      if(street.lo[3*j+1]>=top-.01 || street.hi[3*j+1]<=bottom-4.2)continue
      let low=Infinity,high=-Infinity
      for(let k=0;k<3;k++){
        const a=offset+3*k,b=offset+3*((k+1)%3)
        const x=walls[a],z=walls[a+2],u=walls[b],v=walls[b+2]
        const length=Math.hypot(u-x,v-z)
        if(length<=.0001)continue
        const interval=clipSegment(street.faces,j,x,z,u,v)
        if(!interval || (interval[1]-interval[0])*length<=.001)continue
        const start=walls[a+1]-heightAt(street.faces,j,x,z)
        const end=walls[b+1]-heightAt(street.faces,j,u,v)
        for(const t of interval){
          const height=start+t*(end-start)
          low=Math.min(low,height)
          high=Math.max(high,height)
        }
      }
      if(high>.01 && low<4.2)count++
    }
  }
  return count
}

function markRoots(points:Pair[],blocked:Set<number>,surface:FaceIndex,margin:number) {
  for(const [i,point] of points.entries()){
    if(blocked.has(i))continue
    const [x,z]=point
    for(const j of surface.query(x-margin,z-margin,x+margin,z+margin)){
      if(distanceToRing(point,triangle(surface.faces,j))>margin)continue
      blocked.add(i)
      break
    }
  }
}

/** 以街区修整后的分栋轮廓为准，仅在楼基和坡面的交集内测量坡高。 */
function inspectPlots(rows:Plot[],plan:StreetPlan,{bank,columns,points}:Mesh,blocked:Set<number>) {
  const plots:Ring[]=[]
  let conflicts=0
  for(const [label,building,piece,low,high,coords] of rows){
    const site=plan.sites?.[label]
    if(piece<0 && site?.aprons?.includes(-piece-1))continue
    for(const part of site?.plots?.[building]?.[piece]??[coords]){
      const ring:Ring=[]
      for(let i=0;i<part.length;i+=2)ring.push([part[i],part[i+1]])
      plots.push(ring)
      for(const j of bank.query(...bounds(ring))){
        if(bank.hi[3*j+1]<=low+.69 || bank.lo[3*j+1]>=high-.01)continue
        const region=intersection([ring],[triangle(bank.faces,j)])
        if(polygonArea(region)<=1e-5)continue
        let above=-Infinity,below=Infinity
        for(const polygon of region)for(const edge of polygon)for(const [x,z] of edge){
          const y=heightAt(bank.faces,j,x,z)
          above=Math.max(above,y)
          below=Math.min(below,y)
        }
        if(above>low+.69 && below<high-.01)conflicts++
      }
    }
  }
  if(!plots.length)return conflicts
  const estates=new Flatbush(plots.length)
  for(const ring of plots)estates.add(...bounds(ring))
  estates.finish()
  for(const [i,point] of points.entries()){
    if(blocked.has(i))continue
    const [x,z]=point
    if(estates.search(x-4,z-4,x+4,z+4).some(j=>distanceToRing(point,plots[j])<=4))blocked.add(i)
  }
  const corners=unitShape(2).vertices.slice(0,4)
  for(let i=0;i<columns.length;i+=16){
    const foot:Ring=corners.map(([x,y,z])=>[
      x*columns[i]+y*columns[i+4]+z*columns[i+8]+columns[i+12],
      x*columns[i+2]+y*columns[i+6]+z*columns[i+10]+columns[i+14],
    ])
    for(const j of estates.search(...bounds(foot)))if(nearRings(foot,plots[j]))conflicts++
  }
  return conflicts
}

/** 拱壳和仰拱按相同截面采样。桥墩、灯臂、标志牌按整件去重，包括穿透上下两面的柱子。 */
export function streetInTunnel(tube:Float64Array,street:FaceIndex,monorail:boolean,models:Model[]) {
  const report={tunnelTests:0,tunnel:0,fixtureTests:0,fixtures:0,fixtureSamples:[] as number[][]}
  const roof=new FaceIndex(archFaces(tube,true))
  if(!roof.count)return report
  const floor=new FaceIndex(archFaces(tube,true,monorail?-1.84:-.52))
  for(const kind of [2,3,4])for(const batch of models){
    if(batch.kind!==kind)continue
    const {data}=batch
    report.fixtureTests+=data.length/16
    let previous=-1
    for(const [i] of verticalRange(data,kind,floor,-.025,roof)){
      if(i===previous)continue
      previous=i
      report.fixtures++
      if(report.fixtureSamples.length<10){
        const center=data.subarray(16*i+12,16*i+15)
        const sizes=[0,4,8].map(k=>Math.hypot(...data.subarray(16*i+k,16*i+k+3)))
        report.fixtureSamples.push([kind,...center,...sizes].map(n=>Number(n.toFixed(3))))
      }
    }
  }
  overlaps(street,roof.faces,(i,j,area,low)=>{
    report.tunnelTests++
    if(area>1e-5 && low<-.008 && compare(street.faces,j,floor.faces,i).high>-4.2)report.tunnel++
  },1e-8)
  return report
}

function trackFaces(rows:Float64Array) {
  if(rows.length%12)throw new Error('轨道走廊长度无效')
  const faces=new Float64Array(rows.length/12*9)
  const thresholds:number[]=[]
  for(let i=0;i<rows.length;i+=12){
    const n=thresholds.length
    for(let k=0;k<9;k++)faces[n*9+k]=rows[i+3+k]
    if(Math.abs(signedArea(faces,n))>1e-6)thresholds.push(rows[i]===1?-1.83:-.51)
  }
  return {track:new FaceIndex(faces.subarray(0,9*thresholds.length)),thresholds}
}

async function check(line:string,source:string,drawn:string,plans:string) {
  const plan=await readJson<StreetPlan>(join(plans,line+'.gz'))
  const mesh=portalMesh(plan)
  const {bank,counts,points,walls,columns}=mesh
  const report={
    id:line,...counts,roadTests:0,railTests:0,roofTests:0,
    tunnelTests:0,tunnel:0,fixtureTests:0,fixtures:0,fixtureSamples:[] as number[][],
    road:0,rail:0,roof:0,columns:0,buildings:0,roots:0,failures:0,
    riprap:line==='cqloop'?rockMesh(plan):undefined,
  }
  const tram=line==='dl201' || line==='dl202'
  if(tram && (counts.walls || counts.casing || counts.supports))throw new Error(line+' 电车街出现了地铁隧道结构')
  const tube=tram?new Float64Array():new Float64Array(await Bun.file(join(source,line+'.tunnels')).arrayBuffer())
  if(!tube.length && !counts.tiles)return report
  const models=await readModels(join(drawn,line+'.rendered'),[0,2,3,4])
  const street=pavement(models)
  const ground=join(drawn,line+'.ground')
  const feet=vergeFeet(plan,ground,street)
  const fill=siteFill(plan,ground,street)
  const tunnel=streetInTunnel(tube,street,['cq2','cq3','cq3b'].includes(line),models)
  Object.assign(report,{vergeFeet:feet,siteFill:fill},tunnel)
  report.failures=tunnel.tunnel+tunnel.fixtures
  if(!counts.tiles)return report

  overlaps(street,bank.faces,(_i,_j,area,low,high)=>{
    report.roadTests++
    if(area>1e-5 && low<-.01 && high>-4.2)report.road++
  },1e-7)
  report.road+=wallsOverRoad(walls,street)
  for(const _hit of verticalRange(columns,2,street,4.2))report.columns++
  const blocked=new Set<number>()
  markRoots(points,blocked,street,4)
  const rows=new Float64Array(await Bun.file(join(source,line+'.corridor')).arrayBuffer())
  const {track,thresholds}=trackFaces(rows)
  overlaps(bank,track.faces,(i,_j,area,low,high)=>{
    report.railTests++
    if(area>1e-6 && low<5.94 && high>thresholds[i])report.rail++
  })
  markRoots(points,blocked,track,2.38)
  for(const _hit of verticalRange(columns,2,track,5.94))report.rail++
  overlaps(bank,archFaces(tube),(_i,_j,area,low,high)=>{
    report.roofTests++
    if(area>1e-5 && low<-.005 && high>-2.9)report.roof++
  },1e-8)
  const entries=await readJson<Plot[]>(join(source,line+'.sites.gz'))
  report.buildings=inspectPlots(entries,plan,mesh,blocked)
  report.roots=blocked.size
  report.failures+=report.road+report.rail+report.roof+report.columns+report.buildings+report.roots
  report.failures+=feet.uncovered+feet.exposed+feet.loose+fill.conflicts
  return report
}

if(import.meta.main){
  const {values:{help},positionals:[source,drawn,plans,reports,...lines]}=parseArgs({
    args:Bun.argv.slice(2),allowPositionals:true,options:{help:{type:'boolean',short:'h'}},
  })
  if(help || !lines.length){
    console.log('用法 bun portal-checks.ts 源数据目录 实绘目录 规划目录 新输出目录 线路编号 [线路编号 ...]')
    process.exit(help?0:1)
  }
  if(lines.some(line=>!/^[a-z0-9]+$/.test(line)))throw new Error('无效的线路编号')
  await mkdir(reports)
  let failures=0
  const checks=['road','rail','roof','tunnel','fixtures','columns','buildings','roots'] as const
  for(const line of lines){
    const result=await check(line,source,drawn,plans)
    failures+=result.failures
    await Bun.write(join(reports,line+'.json'),JSON.stringify(result))
    const issues=checks.filter(key=>result[key]).map(key=>key+'='+result[key])
    console.log(line,'坡面',result.soil,'支柱',result.piers,'植被',result.plants,'异常',result.failures,...issues)
    Bun.gc(true)
  }
  if(failures)throw new Error('发现 '+failures+' 处洞口地形问题，详见 '+reports)
}
