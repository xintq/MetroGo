import { intersection, type Ring } from 'polygon-clipping'
import Flatbush from 'flatbush'
import { heightAt, type FaceIndex, type Model, type XYZ } from './faces'
import { bounds, nearRings, polygonArea, triangle } from './site-geometry'
import { verticalRange } from './clearance'
import { supportMatrices } from './audit-sites'
import type { StreetPlan } from '../../../src/world/road-plan'
import type { GeoTile } from '../../../src/world/street-projection'

const dimension=(data:XYZ,n:number)=>Math.hypot(data[n],data[n+1],data[n+2])
const center=(data:XYZ,i:number)=>[data[i+12],data[i+13],data[i+14]]
const distance=(a:number[],b:number[])=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2])

/** 在实绘盖梁的斜交投影内，以交片的顶点分别量取上层桥面和下层的最小净空。 */
export function crossbeams(models:Model[],paving:FaceIndex,frames:number[]=[]){
  const records:{road:number;index:number;width:number;cover:number;headroom:number|null}[]=[]
  if(frames.length%9)throw new Error('门式桥墩的断面记录不完整')
  if(!frames.length)return {count:0,failures:0,records}
  const beams:Float32Array[]=[]
  for(const {kind,data} of models)if(kind===2)for(let k=0;k<data.length;k+=16){
    if(Math.abs(dimension(data,k+4)-.76)<.001 && Math.abs(dimension(data,k+8)-1.64)<.001)beams.push(data.subarray(k,k+16))
  }
  let failures=0
  for(let n=0;n<frames.length;n+=9){
    const [road,index,x0,z0,,x1,z1,,top]=frames.slice(n,n+9)
    const x=(x0+x1)*.0005,z=(z0+z1)*.0005,y=top*.001-.38
    const matches=beams.filter(b=>Math.max(Math.abs(x-b[12]),Math.abs(y-b[13]),Math.abs(z-b[14]))<.005)
    if(matches.length!==1)throw new Error(`未找到对应的唯一实绘盖梁 ${road}/${index}`)
    const m=matches[0]
    const span=Math.hypot(x1-x0,z1-z0)*.001
    const width=dimension(m,0)
    if(Math.abs(width-span-1.55)>.004)throw new Error('实绘盖梁与柱心间距不符')
    const dx=m[0]/width,dz=m[2]/width
    const crest=m[13]+m[5]*.5
    const shape:Ring=[]
    for(const [a,b] of [[-1,-1],[-1,1],[1,1],[1,-1]]){
      const along=a*(span*.5+.815),across=b*.895
      shape.push([m[12]+dx*along-dz*across,m[14]+dz*along+dx*across])
    }
    let deck=Infinity,floor=-Infinity
    for(const f of paving.query(...bounds(shape))){
      const cuts=intersection([shape],[triangle(paving.faces,f)])
      if(polygonArea(cuts)<=.00002)continue
      for(const polygon of cuts)for(const ring of polygon)for(const [u,v] of ring){
        const level=heightAt(paving.faces,f,u,v)
        if(level>crest-2)deck=Math.min(deck,level)
        else floor=Math.max(floor,level)
      }
    }
    if(!isFinite(deck))throw new Error('门式桥墩上方没有桥面')
    const cover=deck-crest,headroom=isFinite(floor)?crest-.76-floor:null
    if(cover<.12 || cover>.88 || (headroom!==null && headroom<4.2))failures++
    records.push({road,index,width:+width.toFixed(3),cover:+cover.toFixed(5),headroom:headroom===null?null:+headroom.toFixed(5)})
  }
  return {count:records.length,failures,records}
}

export function bents(models:Model[],paving:FaceIndex,groups:StreetPlan['bents']=[]){
  const boxes=groups.flatMap(([, ,parts])=>parts)
  const result={count:groups.length,members:boxes.length,missing:boxes.length,conflicts:0}
  if(!boxes.length)return result
  if(groups.some(([, ,parts])=>!parts.some(part=>part.at(-1)===0)))throw new Error('桥隧交叉断面缺少落地柱')
  const expected=supportMatrices(boxes.flat())
  const found=new Set<number>()
  const actual:number[]=[]
  for(const {kind,data} of models)if(kind===2)for(let k=0;k<data.length;k+=16){
    for(let i=0;i<expected.length;i+=16){
      if(found.has(i) || Math.abs(expected[i+12]-data[k+12])>=.00001)continue
      const matrix=data.subarray(k,k+16)
      if(!matrix.every((value,d)=>Math.abs(expected[i+d]-value)<.00001))continue
      found.add(i)
      actual.push(...matrix)
      break
    }
  }
  result.missing-=found.size
  for(const _hit of verticalRange(actual,2,paving,4.2))result.conflicts++
  return result
}

interface Foundation {a:number[];b:number[];top:number}

/** 两线距离不足 13.3 米时同时保护双线中间的空间，错开洞口的断面分别保护。 */
function blockedByTunnel(samples:Float64Array,feet:Foundation[]){
  if(samples.length%8)throw new Error('隧道采样断面不完整')
  if(!samples.length)return 0
  const forward=new Map<number,number>()
  const paired=new Map<number,number>()
  for(let i=0;i<samples.length;i+=8){
    if(samples[i+5]===0)forward.set(samples[i+3],i)
    else{
      const k=forward.get(samples[i+3])
      if(k!==undefined && Math.hypot(samples[k]-samples[i],samples[k+2]-samples[i+2])<13.3){
        paired.set(i,k)
        paired.set(k,i)
      }
    }
  }
  const spans=new Flatbush(samples.length/8-paired.size/2)
  const segments:{edge:Ring;floor:number;roof:number}[]=[]
  for(let i=0;i<samples.length;i+=8){
    const j=paired.get(i)??i
    if(j<i)continue
    const edge:Ring=[[samples[i],samples[i+2]],[samples[j],samples[j+2]]]
    spans.add(...bounds(edge))
    segments.push({edge,floor:Math.min(samples[i+1],samples[j+1])-2.15,roof:Math.max(samples[i+1],samples[j+1])+6.48})
  }
  spans.finish()
  let blocked=0
  for(const {a,b,top} of feet){
    const rim:Ring=[[a[0],a[2]],[b[0],b[2]]]
    for(const id of spans.search(...bounds(rim,4.12))){
      const {edge,floor,roof}=segments[id]
      if(top<=floor || Math.min(a[1],b[1])>=roof || !nearRings(rim,edge,4.12))continue
      blocked++
      break
    }
  }
  return blocked
}

/** 从最终单精度侧墙恢复桥台，后续取七个落地点复核埋深。 */
export function foundations(models:Model[],tiles:Record<string,GeoTile>,plan:StreetPlan,tunnels:Float64Array){
  const stats={abutments:0,wallFeet:0,vertices:0,gaps:0,tunnel:0,failures:0}
  const feet:Foundation[]=[]
  const batches=new Map<number,Float32Array>()
  for(const batch of models)if(batch.kind===1 && !batches.has(batch.tile))batches.set(batch.tile,batch.data)
  for(const [tile,key] of Object.keys(tiles).entries()){
    const patch=plan.sites?.[key]
    let n=0
    for(const field of ['abutments','wallFeet'] as const){
      const data=patch?.[field]??[]
      if(data.length%8)throw new Error(key+' 桥台记录长度错误')
      stats[field]+=data.length/8
      for(let k=0;k<data.length;k+=8){
        const batch=batches.get(tile)
        if(!batch || batch.length<n+18)throw new Error(key+' 桥台没有随道路载入')
        const order=[0,1,2,4,5,6,0,3,2,0,3,2,4,5,6,4,7,6]
        if(order.some((idx,j)=>Math.abs(batch[n+j]-Math.fround(data[k+idx]*.001))>.00002)){
          throw new Error(key+' 桥台或墙脚与图层不一致')
        }
        feet.push({a:Array.from(batch.subarray(n+9,n+12)),b:Array.from(batch.subarray(n+15,n+18)),top:Math.max(batch[n+1],batch[n+4])})
        n+=18
      }
    }
  }
  const probes:number[][]=[]
  for(const {a,b} of feet)for(let i=0;i<=6;i++)probes.push(a.map((value,k)=>value+(b[k]-value)*i/6))
  stats.vertices=probes.length
  if(feet.length)stats.tunnel=blockedByTunnel(tunnels,feet)
  function check(levels:Float64Array) {
    let embedment=Infinity
    for(let i=0;i<probes.length;i++){
      if(!Number.isFinite(levels[i]))throw new Error('桥台墙脚缺少地面')
      const depth=levels[i]-probes[i][1]
      embedment=Math.min(embedment,depth)
      if(depth<.12)stats.gaps++
    }
    stats.failures=stats.gaps+stats.tunnel
    return {...stats,embedment:isFinite(embedment)?+embedment.toFixed(4):undefined}
  }
  return {probes,check}
}

export function signs(models:Model[],paving:FaceIndex,plan:StreetPlan){
  const markers=Object.values(plan.sites??{}).flatMap(item=>item.signs??[])
  const parkingSigns=markers.filter(row=>row.kind==='parking_aisle').length
  const constructionSigns=markers.filter(row=>row.works).length
  const mounted=markers.filter(row=>row.bracket!==undefined).length
  const report={parkingSigns,constructionSigns,deadEndSigns:markers.length-parkingSigns-constructionSigns,mounted,conflicts:0}
  const probes:number[][]=[]
  if(new Set(markers.map(item=>item.row+':'+item.end)).size!==markers.length)throw new Error('同一支路尽端重复设牌')
  const bases:number[][]=[],arms:number[][]=[],contacts:number[][]=[]
  const bracket=1.03
  if(markers.length)for(const {kind,data} of models){
    if(kind!==2 && kind!==3)continue
    const dims=kind===2?[.284,.152,bracket+.18]:[.159,.36,.159]
    for(let i=0;i<data.length;i+=16){
      if(!dims.every((d,k)=>Math.abs(d-dimension(data,i+4*k))<.0001))continue
      const foot=center(data,i)
      if(kind===3)bases.push(foot)
      else{
        const axis=[0,1,2].map(j=>data[i+8+j]/(bracket+.18))
        const pole=foot.map((value,j)=>value-axis[j]*(bracket*.5-.09)+(j===1?.11:0))
        arms.push(pole)
        contacts.push(pole.map((value,j)=>value+axis[j]*bracket))
      }
    }
  }
  if(mounted && arms.length!==mounted)throw new Error('桥缘标志托臂数量与实际模型不一致')
  if(mounted){
    const pending=new Set(contacts)
    for(const {sides,points} of Object.values(plan.tiles))for(let i=0;i<sides.length && pending.size;i+=5){
      if(!(sides[i+4]&5) || (sides[i+4]&2))continue
      for(const vertex of [sides[i],sides[i+1]]){
        const k=vertex*7
        const p=[points[k]/256,points[k+1]*.001,points[k+2]/256]
        for(const target of pending)if(distance(p,target)<=.004)pending.delete(target)
      }
    }
    if(pending.size)throw new Error('标志托臂没有连接实际护栏外缘')
  }
  for(const marker of markers){
    if(!marker.sign)throw new Error('路牌缺少柱脚')
    const [x,y,z]=marker.sign
    if(marker.bracket===undefined)probes.push([x,y,z])
    else if(!arms.some(arm=>distance(arm,[x,y,z])<=.004))throw new Error('立柱未落在托臂上')
    if(!bases.some(foot=>distance(foot,[x,y+.126,z])<=.003))throw new Error('路牌未随对应地块载入')
    const ring:Ring=Array.from({length:24},(_,i)=>[x+.54*Math.cos(i*Math.PI/12),z+.54*Math.sin(i*Math.PI/12)])
    if(paving.query(...bounds(ring)).some(i=>nearRings(ring,triangle(paving.faces,i))))report.conflicts++
  }
  function check(levels:Float64Array){
    for(const [i,p] of probes.entries()){
      if(!(Math.abs(levels[i]-p[1])<=.001))throw new Error('路牌底座不在地面上')
    }
    return report
  }
  return {probes,check}
}
