/** 在实绘地形和铺装上裁切路堤边线。每个裁切区间高差为线性函数，只需比较两端。 */
import Flatbush from 'flatbush'
import { expandRoadBanks, type StreetPlan } from '../../../src/world/road-plan'
import { groundTiles } from './audit-sites'
import { bankSignature } from './bank-signature'
import { candidates, patchGeometry } from './site-geometry'
import { clipSegment, compare, FaceIndex, heightAt, signedArea, type XYZ } from './faces'

type Segment=[number,number,number,number,number,number]
type Part=[number,number,number]
const round=(value:number)=>Number(value.toFixed(6))

function edge(vertices:XYZ,i:number,j:number):Segment {
  return [vertices[3*i],vertices[3*i+1],vertices[3*i+2],vertices[3*j],vertices[3*j+1],vertices[3*j+2]]
}

function clipEdge(segment:Segment,mesh:XYZ,face:number,parts:Part[]) {
  const [x,y,z,u,v,w]=segment
  const interval=clipSegment(mesh,face,x,z,u,w)
  if(!interval)return
  const [start,end]=interval
  const first=heightAt(mesh,face,x,z)-y
  const last=heightAt(mesh,face,u,w)-v
  const depth=first+Math.min(start*(last-first),end*(last-first))
  parts.push([start,end,depth])
}

function sweep(segments:Segment[],parts:Part[][],limit:number) {
  let intervals=0,uncovered=0,exposed=0,conflicts=0,minimum=Infinity,maximum=0
  for(const [i,row] of parts.entries()){
    intervals+=row.length
    const [x,,z,u,,w]=segments[i]
    const length=Math.hypot(u-x,w-z)
    let stop=0,gap=0,depth=Infinity
    for(const [first,last,cover] of row.sort(([a],[b])=>a-b)){
      depth=Math.min(depth,cover)
      if(last<=stop+1e-9)continue
      gap=Math.max(gap,first-stop)
      stop=last
    }
    const distance=Math.max(gap,1-stop)*length
    minimum=Math.min(minimum,depth)
    maximum=Math.max(maximum,distance)
    const missing=distance>.006 || !Number.isFinite(depth)
    if(missing)uncovered++
    if(depth<limit)exposed++
    if(missing || depth<limit)conflicts++
  }
  if(!intervals)throw new Error('路堤边线未落入任何地形面')
  return {intervals,uncovered,exposed,conflicts,minimum:round(minimum),maximum:round(maximum)}
}

export function groundTrace(file:string,segments:Segment[]) {
  const index=new Flatbush(segments.length)
  const parts:Part[][]=[]
  for(const [x,,z,u,,w] of segments){
    index.add(Math.min(x,u),Math.min(z,w),Math.max(x,u),Math.max(z,w))
    parts.push([])
  }
  index.finish()
  const face=new Float64Array(9)
  for(const {vertices,indices} of groundTiles(file)){
    for(let i=0;i<indices.length;i+=3){
      for(let j=0;j<3;j++){
        const start=indices[i+j]*3
        face[j*3]=vertices[start]
        face[j*3+1]=vertices[start+1]
        face[j*3+2]=vertices[start+2]
      }
      const left=Math.min(face[0],face[3],face[6]),right=Math.max(face[0],face[3],face[6])
      const top=Math.min(face[2],face[5],face[8]),bottom=Math.max(face[2],face[5],face[8])
      for(const row of index.search(left,top,right,bottom))clipEdge(segments[row],face,0,parts[row])
    }
  }
  return sweep(segments,parts,.10)
}

function shoulderTrace(street:FaceIndex,segments:Segment[]) {
  const parts:Part[][]=[]
  for(const segment of segments){
    const row:Part[]=[]
    const [x,,z,u,,w]=segment
    for(const i of street.query(Math.min(x,u),Math.min(z,w),Math.max(x,u),Math.max(z,w))){
      clipEdge(segment,street.faces,i,row)
    }
    parts.push(row)
  }
  return sweep(segments,parts,.12)
}

// 允许跨街区共用断面，树木归属可以不同，但其余九个坐标和草被权重必须完全一致。
function endKey(rows:number[],i:number) {
  return rows.slice(i,i+9).join(',')+','+(rows[i+9]&127)
}

export function vergeFeet(plan:StreetPlan,ground:string,street:FaceIndex) {
  const strips=Object.values(plan.sites??{}).flatMap(site=>site.portalGround?.verges??[])
  if(!strips.length)return {strips:0,edges:0,intervals:0,seams:0,uncovered:0,exposed:0,shoulders:0,shoulderIntervals:0,loose:0}
  const ends=new Map<string,number>()
  for(const rows of strips)for(const i of [0,rows.length-10]){
    const key=endKey(rows,i)
    const count=(ends.get(key)??0)+1
    if(count>2)throw new Error('高路堤存在重复地块')
    ends.set(key,count)
  }
  const lower:Segment[]=[],upper:Segment[]=[]
  for(const rows of strips){
    const expanded=expandRoadBanks({xyz:[],soil:[],walls:[],casing:[],plants:[],verges:[rows]})
    const vertices=new Float32Array(expanded.xyz.length/2)
    for(let i=0;i<vertices.length;i+=3)for(let k=0;k<3;k++)vertices[i+k]=expanded.xyz[2*i+k]*.001
    const n=vertices.length/3
    for(let i=5;i<n;i+=5){
      lower.push(edge(vertices,i-1,i+4))
      upper.push(edge(vertices,i-5,i))
    }
    for(const i of [0,n-5]){
      if(ends.get(endKey(rows,2*i))!==1)continue
      for(let k=i;k<i+4;k++)lower.push(edge(vertices,k,k+1))
    }
  }
  const feet=groundTrace(ground,lower)
  const shoulders=shoulderTrace(street,upper)
  return {
    strips:strips.length,meshSHA256:bankSignature(plan).meshSHA256,
    seams:[...ends.values()].filter(count=>count===2).length,
    edges:lower.length,intervals:feet.intervals,exposed:feet.exposed,uncovered:feet.uncovered,
    minimumEmbed:feet.minimum,maximumGap:feet.maximum,shoulders:upper.length,shoulderIntervals:shoulders.intervals,
    loose:shoulders.conflicts,minimumCover:shoulders.minimum,maximumShoulderGap:shoulders.maximum,
  }
}

export function siteFill(plan:StreetPlan,ground:string,street:FaceIndex) {
  const positions:number[]=[],triangles:number[]=[],indices:number[]=[]
  const seen=new Map<string,number>()
  for(const site of Object.values(plan.sites??{})){
    const data=site.portalGround
    if(!data?.siteFill)continue
    const [start,count]=data.siteFill
    if(start<0 || start%3 || count<=0 || count%3 || start+count>data.soil.length || data.soilStart===undefined){
      throw new Error('场地坡面索引不完整')
    }
    for(let i=start;i<start+count;i++){
      const index=data.soil[i]
      if(index<data.soilStart)throw new Error('场地接坡引用了其他坡面')
      const x=data.xyz[index*6],y=data.xyz[index*6+1],z=data.xyz[index*6+2]
      const key=x+','+z
      let k=seen.get(key)
      if(k===undefined){
        k=positions.length/3
        seen.set(key,k)
        positions.push(Math.fround(x*.001),Math.fround(y*.001),Math.fround(z*.001))
      }else if(positions[k*3+1]!==Math.fround(y*.001))throw new Error('场地接坡在同一位置出现两个高程')
      indices.push(k)
      triangles.push(positions[3*k],positions[3*k+1],positions[3*k+2])
    }
  }
  if(!indices.length)return {faces:0,edges:0,conflicts:0}
  const n=positions.length/3
  const edges=new Map<number,number>()
  for(let i=0;i<indices.length;i++){
    if(i%3===0 && signedArea(triangles,i/3)!==-.25)throw new Error('场地接坡的网格退化或翻面')
    const a=indices[i],b=indices[i%3===2?i-2:i+1]
    const k=Math.min(a,b)*n+Math.max(a,b)
    const count=(edges.get(k)??0)+1
    if(count>2)throw new Error('场地边坡重面')
    edges.set(k,count)
  }
  const border:Segment[]=[]
  for(const [key,count] of edges)if(count===1)border.push(edge(positions,Math.floor(key/n),key%n))
  const base=groundTrace(ground,border)
  const pads:number[]=[]
  for(const site of Object.values(plan.sites??{}))for(const item of site.grounds??[]){
    for(const patch of [item,...item.walks??[]]){
      for(const value of patchGeometry(patch).faces)pads.push(value)
    }
  }
  let contacts=0,conflicts=base.conflicts,minimum=Infinity
  const faces=triangles.length/9
  for(const model of [street,new FaceIndex(pads)]){
    for(let i=0;i<faces;i++)for(const j of candidates(model,triangles,i)){
      const {area,low}=compare(model.faces,j,triangles,i)
      if(area<=1e-7)continue
      contacts++
      minimum=Math.min(minimum,low)
      if(low<.1)conflicts++
    }
  }
  return {faces,area:faces*.125,edges:border.length,intervals:base.intervals,contacts,
    minimumCover:Number.isFinite(minimum)?round(minimum):null,minimumEmbed:base.minimum,conflicts}
}
