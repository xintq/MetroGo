import type { Road } from '../../../src/world/roads'
import type { StreetPlan } from '../../../src/world/road-plan'
import { type FaceIndex } from './faces'
import { joinedEnds, type End } from './street-joins'
import { continuous } from './continuity'
import { surfaceLevel } from './lane-audit'
import { trimCoverage } from './divider-checks'

function round(value:number,digits=6){return Number(value.toFixed(digits))}

/** 同一地图节点的两条来路，投影到共同位置后应命中同一层铺装。 */
export function junctions(records:number[][],begin:Uint32Array,xyz:Float64Array,paving:FaceIndex){
  let peak=0,failed=0
  const samples:number[][]=[]
  for(const record of records){
    const [,,,a,i,b,j,x,z]=record
    if(record.length!==9 || record[1]===record[2] || a===b || !record.every(Number.isSafeInteger))throw new Error('道路共点缺少两个独立来源')
    function project(road:number,segment:number){
      const offset=begin[road]+segment
      if(road<0 || road+1>=begin.length || segment<0 || offset+1>=begin[road+1])throw new Error('道路共点断面编号无效')
      const n=offset*3
      const dx=xyz[n+3]-xyz[n],dz=xyz[n+5]-xyz[n+2]
      const t=((x*.01-xyz[n])*dx+(z*.01-xyz[n+2])*dz)/Math.max(1e-6,dx*dx+dz*dz)
      const u=Math.max(0,Math.min(1,t))
      const px=xyz[n]+dx*u,pz=xyz[n+2]+dz*u
      if(Math.hypot(px-x*.01,pz-z*.01)>2.01)throw new Error('道路共点与地图偏移超过匹配范围')
      return {x:px,y:xyz[n+1]+(xyz[n+4]-xyz[n+1])*u,z:pz}
    }
    const p=project(a,i),q=project(b,j)
    const cx=(p.x+q.x)/2,cz=(p.z+q.z)/2
    const gap=Math.abs(surfaceLevel(paving,cx,p.y,cz)-surfaceLevel(paving,cx,q.y,cz))
    if(Number.isFinite(gap))peak=Math.max(peak,gap)
    if(!(gap<=.002)){
      failed++
      if(samples.length<16)samples.push(record)
    }
  }
  return {count:records.length,failed,peak:round(peak),samples}
}

export function centerlines(roads:Road[],plan:StreetPlan,paving:FaceIndex){
  const trimmed=new Map(plan.truncated)
  const enabled=Uint8Array.from(roads,r=>Number(!r.retired))
  for(const row of plan.omit)enabled[row]=0
  const begin=new Uint32Array(roads.length+1)
  const xyz=new Float64Array(3*plan.delta.length)
  const ends=new Map<string,End[]>()
  let count=0,segments=0
  for(const [row,{points,transitions}] of roads.entries()){
    const last=trimmed.get(row)??(points.length/5-1)
    if(!Number.isInteger(last) || last<1 || count+last>=plan.delta.length)throw new Error('道路断面数量错误')
    if(trimmed.has(row)){
      if(points.length!==10*(last+1))throw new Error('合并折返段的原始长度错误')
      for(let i=0;i<=last;i++)for(let d=0;d<3;d++){
        if(points[i*5+d]!==points[points.length-5-i*5+d])throw new Error('合并折返段的原始坐标并不重合')
      }
    }
    begin[row]=count
    for(let i=0;i<=last;i++,count++){
      const n=i*5
      xyz[count*3]=points[n]*.01
      xyz[count*3+1]=(transitions?.[i]?.y??points[n+1]*.01)+plan.delta[count]*.001
      xyz[count*3+2]=points[n+2]*.01
      if(!enabled[row] || (i!==0 && i!==last))continue
      const key=points[n]+','+points[n+2]
      const group=ends.get(key)??[]
      group.push({point:count,direction:i===0?1:-1,row})
      ends.set(key,group)
    }
    if(enabled[row])segments+=last
  }
  if(count!==plan.delta.length || roads.length!==plan.roads)throw new Error('道路中心线与铺装文件不匹配')
  begin[roads.length]=count
  const positions=new Float64Array(segments*6)
  const owner=new Uint32Array(segments),local=new Uint32Array(segments)
  const grades=new Float64Array(count),original=new Float64Array(count)
  let length=0,sloped=0,maximumGrade=0,over20=0,previousOver20=0
  let gradePairs=0,priorAbrupt=0,abrupt=0,priorPeak=0,peak=0,current=0
  for(let row=0;row<roads.length;row++){
    if(!enabled[row])continue
    let previousLength=0
    for(let i=begin[row];i+1<begin[row+1];i++){
      const n=3*i
      const run=Math.hypot(xyz[n+3]-xyz[n],xyz[n+5]-xyz[n+2])
      if(!(run>=.001))throw new Error('道路存在零长度的中心线段')
      const rise=xyz[n+4]-xyz[n+1]
      const grade=grades[i]=rise/run
      original[i]=(rise-(plan.delta[i+1]-plan.delta[i])*.001)/run
      positions.set(xyz.subarray(n,n+6),current*6)
      owner[current]=row
      local[current]=i-begin[row]
      current++
      length+=run
      maximumGrade=Math.max(maximumGrade,Math.abs(grade))
      if(Math.abs(grade)>.2)over20++
      if(Math.abs(original[i])>.2)previousOver20++
      if(Math.abs(grade)>=.002)sloped+=run
      if(previousLength>=1 && run>=1){
        gradePairs++
        const old=Math.abs(original[i]-original[i-1])
        const difference=Math.abs(grade-grades[i-1])
        if(old>.1)priorAbrupt++
        if(difference>.1)abrupt++
        priorPeak=Math.max(priorPeak,old)
        peak=Math.max(peak,difference)
      }
      previousLength=run
    }
  }
  const continuations={count:0,priorAbrupt:0,abrupt:0,priorPeak:0,peak:0,samples:[] as number[][]}
  for(const [a,b] of joinedEnds(ends,roads,i=>[xyz[3*i],xyz[3*i+1],xyz[3*i+2]])){
    const i=a.direction===1?a.point:a.point-1,j=b.direction===1?b.point:b.point-1
    const sign=a.direction*b.direction
    const before=Math.abs(original[i]+sign*original[j]),after=Math.abs(grades[i]+sign*grades[j])
    continuations.count++
    if(before>.1)continuations.priorAbrupt++
    if(after>.1){
      continuations.abrupt++
      if(continuations.samples.length<16)continuations.samples.push([a.row,b.row,round(after)])
    }
    continuations.peak=Math.max(continuations.peak,round(after))
    continuations.priorPeak=Math.max(continuations.priorPeak,round(before))
  }
  return {
    ...continuous(positions,owner,local,paving),roads:enabled.reduce((n,value)=>n+value,0),
    length:round(length,2),maximumGrade:round(maximumGrade),over20,previousOver20,kilometersWithGrade:round(sloped/1000,3),
    gradePairs,priorAbrupt,abrupt,priorPeak:round(priorPeak),peak:round(peak),continuations,
    junctionNodes:junctions(plan.junctionNodes??[],begin,xyz,paving),
    trim:trimCoverage(paving,plan,xyz,begin,enabled),
  }
}
