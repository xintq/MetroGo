#!/usr/bin/env bun
/** 直接读取路中线和最终铺装，量取相向车道分幅、收窄和共面处理结果。 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { intersection, type Pair, type Ring } from 'polygon-clipping'
import { ON_BRIDGE, REPLACED, STREET_GRID, type StreetPlan } from '../../../src/world/road-plan'
import type { Road } from '../../../src/world/roads'
import { RAISED_DECK } from '../../../src/world/viaduct'
import { SpatialGrid } from '../chongqing/clearance'
import { heightAt, readJson, type FaceIndex } from './faces'

function nearest(x:number,z:number,ax:number,az:number,bx:number,bz:number){
  const dx=bx-ax,dz=bz-az
  return Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/Math.max(1e-6,dx*dx+dz*dz)))
}

function distance(x:number,z:number,ax:number,az:number,bx:number,bz:number){
  const t=nearest(x,z,ax,az,bx,bz)
  return Math.hypot(x-ax-t*(bx-ax),z-az-t*(bz-az))
}

/** 每个收窄点必须在同层实铺面上。网格投影允许半个网格对角线的取整误差。 */
export function trimCoverage(paving:FaceIndex,plan:StreetPlan,xyz:Float64Array,begin:Uint32Array,enabled:Uint8Array){
  const limit=Math.SQRT2*.5/STREET_GRID+1e-7
  const samples:number[][]=[]
  const {faces}=paving
  let count=0,failed=0,maximum=0
  for(let i=0;i<plan.trim.length;i+=4){
    const row=plan.trim[i],point=plan.trim[i+1]
    if(!enabled[row])continue
    count++
    const start=(begin[row]+point)*3
    const x=xyz[start],y=xyz[start+1],z=xyz[start+2]
    let gap=Infinity
    for(const j of paving.query(x-.02,z-.02,x+.02,z+.02)){
      if(!(Math.abs(heightAt(faces,j,x,z)-y)<=1.5))continue
      let inside=true,nearestEdge=Infinity
      for(let k=0;k<3;k++){
        const a=j*9+k*3,b=j*9+((k+1)%3)*3
        const ax=faces[a],az=faces[a+2],bx=faces[b],bz=faces[b+2]
        if((bx-ax)*(z-az)<(bz-az)*(x-ax))inside=false
        nearestEdge=Math.min(nearestEdge,distance(x,z,ax,az,bx,bz))
      }
      if(inside){
        gap=0
        break
      }
      if(nearestEdge<=.02)gap=Math.min(gap,nearestEdge)
    }
    maximum=Math.max(maximum,gap)
    if(gap>limit){
      failed++
      if(samples.length<12)samples.push([row,point])
    }
  }
  return {count,failed,maximum:Number(maximum.toFixed(8)),samples}
}

interface Edge {
  x:number
  z:number
  y:number
  nx:number
  nz:number
  trimLeft:number
  trimRight:number
}
interface Section {
  row:number
  local:number
  first:Edge
  last:Edge
  dx:number
  dz:number
  length:number
  label:string
  half:number
  lane:number
  merged:boolean
}

const snap=(x:number)=>Math.floor(x*STREET_GRID+.5)/STREET_GRID
const cross=(a:Pair,b:Pair,c:Pair)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])

function outline(segment:Section,trim:boolean):Ring {
  const {first,last,half}=segment
  function vertex(edge:Edge,right:boolean):Pair {
    const reduction=right?edge.trimRight:edge.trimLeft
    const offset=(right?1:-1)*(half-(trim?reduction:0))
    return [snap(edge.x+edge.nx*offset),snap(edge.z+edge.nz*offset)]
  }
  const points=[vertex(first,false),vertex(first,true),vertex(last,true),vertex(last,false)]
  const [a,b,c,d]=points
  function crosses(p:Pair,q:Pair,r:Pair,s:Pair){
    return cross(p,q,r)*cross(p,q,s)<0 && cross(r,s,p)*cross(r,s,q)<0
  }
  if(!crosses(a,b,c,d) && !crosses(b,c,d,a))return points
  // 折返时两断面可能交叉，按四个端点的凸包复核。
  const cx=(a[0]+b[0]+c[0]+d[0])/4,cz=(a[1]+b[1]+c[1]+d[1])/4
  return points.sort((p,q)=>Math.atan2(p[1]-cz,p[0]-cx)-Math.atan2(q[1]-cz,q[0]-cx))
}

function areaOfOverlap(a:Ring,b:Ring){
  let area=0
  for(const [ring] of intersection([a],[b])){
    for(let i=2;i<ring.length;i++)area+=cross(ring[0],ring[i-1],ring[i])*.5
  }
  return Math.abs(area)
}

function distanceTo(a:Ring,b:Ring){
  let gap=Infinity
  for(const [x,z] of a){
    let u=b.at(-1)!
    for(const v of b){
      gap=Math.min(gap,distance(x,z,u[0],u[1],v[0],v[1]))
      u=v
    }
  }
  return gap
}

function sections(roads:Road[],plan:StreetPlan) {
  const omit=new Set(plan.omit)
  const truncated=new Map(plan.truncated)
  const quays=new Map(plan.quays?.map(q=>[q.row,q.first]))
  const trim=new Map<number,Map<number,[number,number]>>()
  for(let i=0;i<plan.trim.length;i+=4){
    const row=plan.trim[i]
    if(!trim.has(row))trim.set(row,new Map())
    trim.get(row)!.set(plan.trim[i+1],[plan.trim[i+2]*.001,plan.trim[i+3]*.001])
  }
  const items:Section[]=[]
  let offset=0
  for(const [row,road] of roads.entries()){
    const points=road.points
    const end=truncated.get(row)??(points.length/5-1)
    const head=offset
    offset+=end+1
    const label=road.name || road.ref
    if(!label || !road.one || road.lanes<2 || road.rank<2 || road.dirt || omit.has(row))continue
    if(road.retired || road.bridge || road.through?.length || road.waterBridge || road.underpass ||
      (road.transitions && Object.keys(road.transitions).length))continue
    const rim:Edge[]=[]
    for(let j=0;j<=end;j++){
      const left=Math.max(j-1,0)*5,right=Math.min(end,j+1)*5
      const dx=points[right]*.01-points[left]*.01,dz=points[right+2]*.01-points[left+2]*.01
      const length=Math.max(1e-5,Math.hypot(dx,dz))
      const [trimLeft,trimRight]=trim.get(row)?.get(j)??[0,0]
      rim.push({
        x:points[j*5]*.01,z:points[j*5+2]*.01,y:points[j*5+1]*.01+plan.delta[head+j]*.001,
        nx:-dz/length,nz:dx/length,trimLeft,trimRight,
      })
    }
    const width=(edge:Edge)=>(road.width-edge.trimLeft-edge.trimRight)/road.lanes
    for(let j=0;j<(quays.get(row)??end);j++){
      const flags=plan.flags[head+j]
      if(flags&ON_BRIDGE || (points[5*j+4]|points[5*j+9])&RAISED_DECK)continue
      const first=rim[j],last=rim[j+1]
      const dx=last.x-first.x,dz=last.z-first.z
      const length=Math.hypot(dx,dz)
      if(!length)continue
      items.push({row,local:j,first,last,label,dx:dx/length,dz:dz/length,length,half:road.width/2,
        lane:Math.min(width(first),width(last)),merged:!!(flags&REPLACED)})
    }
  }
  if(offset!==plan.delta.length || offset!==plan.flags.length)throw new Error('路面断面与铺装文件不匹配')
  return items
}

function opposite(a:Section,b:Section,x:number,z:number){
  if(a.row>=b.row || a.label!==b.label || a.dx*b.dx+a.dz*b.dz>=-.986)return
  const t=nearest(x,z,b.first.x,b.first.z,b.last.x,b.last.z)
  const dx=b.first.x+t*(b.last.x-b.first.x)-x,dz=b.first.z+t*(b.last.z-b.first.z)-z
  const across=-dx*a.first.nx-dz*a.first.nz
  const width=a.half+b.half
  const height=Math.abs(b.first.y+t*(b.last.y-b.first.y)-(a.first.y+a.last.y)*.5)
  const separation=Math.hypot(dx,dz)
  if(separation>29 || height>=1.15 || across<=.52*width || across>=width-.01 || separation-across>=.5)return
  if(areaOfOverlap(outline(a,false),outline(b,false))<=1e-8)return
  const first=outline(a,true),second=outline(b,true)
  const overlap=areaOfOverlap(first,second)
  const gap=overlap>0?0:Math.min(distanceTo(first,second),distanceTo(second,first))
  return {b,gap,overlap,before:width-across}
}

interface Detail {
  roads:number[]
  name:string
  segments:number
  length:number
  minLane:number
  minGap:number
  overlapBefore:number
}

export function dividedRoads(roads:Road[],plan:StreetPlan,line:string){
  const items=sections(roads,plan)
  const grid=new SpatialGrid<Section>(24)
  for(const entry of items){
    grid.insert(entry,entry.first.x,entry.first.z,entry.last.x,entry.last.z,29)
  }
  const pairs=new Map<string,Detail>()
  let length=0,separated=0,merged=0,conflicts=0,checked=0
  for(const a of items){
    const x=(a.first.x+a.last.x)*.5,z=(a.first.z+a.last.z)*.5
    let best:ReturnType<typeof opposite>
    for(const candidate of grid.at(x,z)??[]){
      const m=opposite(a,candidate,x,z)
      if(!m)continue
      if(!best || m.overlap>best.overlap || (m.overlap===best.overlap && m.gap<best.gap))best=m
    }
    if(!best)continue
    checked++
    const {b,gap,overlap,before}=best
    if(a.first.trimLeft+b.first.trimLeft>.001 && gap>=.01){
      const key=a.row+'-'+b.row
      let detail=pairs.get(key)
      if(!detail){
        detail={roads:[a.row,b.row],name:a.label,segments:0,length:0,minLane:Infinity,minGap:Infinity,overlapBefore:0}
        pairs.set(key,detail)
      }
      detail.segments++
      detail.length+=a.length
      detail.minLane=Math.min(detail.minLane,a.lane,b.lane)
      detail.minGap=Math.min(detail.minGap,gap)
      detail.overlapBefore=Math.max(detail.overlapBefore,before)
      separated++
      length+=a.length
    }else if(a.merged && b.merged){
      merged++
    }else if(overlap>1e-8){
      if(conflicts<5)console.error(line,'未合并的重叠路面',a.row,b.row,a.local,gap)
      conflicts++
    }
  }
  const details=[...pairs.values()].sort((a,b)=>a.roads[0]-b.roads[0] || a.roads[1]-b.roads[1])
  for(const entry of details){
    entry.length=Number(entry.length.toFixed(2))
    entry.minLane=Number(entry.minLane.toFixed(4))
    entry.minGap=Number(entry.minGap.toFixed(4))
    entry.overlapBefore=Number(entry.overlapBefore.toFixed(4))
  }
  if(line==='dl3'){
    const entry=pairs.get('2548-2549')
    if(!entry || entry.name!=='黄海东路' || entry.length<=355 || entry.minGap<=.3)throw new Error('黄海东路分幅断面检查失败')
  }
  return {line,checked,pairs:details.length,separated,length:Number(length.toFixed(2)),merged,conflicts,details}
}

export async function dividerChecks(api:string,plans:string,output:string,lines:string[]) {
  const files=new Bun.Glob('*.gz')
  const selected=lines.length?lines:[...files.scanSync({cwd:join(api,'scenes'),onlyFiles:true})].map(name=>name.slice(0,-3)).sort()
  const records:ReturnType<typeof dividedRoads>[]=[]
  const totals={checked:0,pairs:0,separated:0,length:0,merged:0,conflicts:0}
  for(const id of selected){
    const {roads}=await readJson<{roads:Road[]}>(join(api,'scenes',id+'.gz'))
    const plan=await readJson<StreetPlan>(join(plans,id+'.gz'))
    const result=dividedRoads(roads,plan,id)
    for(const key of Object.keys(totals) as (keyof typeof totals)[])totals[key]+=result[key]
    records.push(result)
    console.log(id,result.pairs,'对分幅路',result.separated,'段',result.conflicts,'处异常')
  }
  totals.length=Number(totals.length.toFixed(2))
  await writeFile(output,JSON.stringify({totals,records},null,2)+'\n',{flag:'wx'})
  console.log(totals)
  if(totals.conflicts)throw new Error('仍有相向车道重叠且未共同铺装的路段')
}

if(import.meta.main) {
  const [api,plans,output,...lines]=Bun.argv.slice(2)
  if(!output)throw new Error('用法 bun divider-checks.ts 数据目录 铺装目录 报告文件 [线路...]')
  await dividerChecks(api,plans,output,lines)
}
