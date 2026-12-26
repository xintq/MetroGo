import Flatbush from 'flatbush'
import { intersection, type Ring, type Polygon, type MultiPolygon } from 'polygon-clipping'
import { join } from 'node:path'
import { type StreetPlan } from '../../../src/world/road-plan'
import { type GeoTile } from '../../../src/world/street-projection'
import { type FaceIndex, compare, heightAt, readModels, signedArea, type XYZ } from './faces'
import { candidates, triangle, polygonArea } from './site-geometry'
import { instances } from './clearance'
import { groundTiles } from './audit-sites'

type Water=[level:number,rings:number[][]]
type Overlap=(i:number,j:number,area:number,low:number,high:number)=>void

/** 只保留有面积的交叠。高度方向固定为路面减去被测物。 */
export function overlaps(paving:FaceIndex,other:XYZ,visit:Overlap,threshold=1e-6) {
  const {faces}=paving
  if(other.length%9)throw new Error('比较网格的顶点数量不正确')
  for(let n=0;n<other.length;n+=9){
    const i=n/9
    if(Math.abs(signedArea(other,i))<=threshold)continue
    for(const j of candidates(paving,other,i)){
      const {area,low,high}=compare(faces,j,other,i)
      if(area>1e-7)visit(i,j,area,low,high)
    }
  }
}

export function crossings(paving:FaceIndex,corridor:Float64Array){
  const {count,faces,lo,hi}=paving
  let degenerate=0,overlapsCount=0,overlapArea=0,tooClose=0,minSeparation=1000
  for(let i=0;i<count;i++){
    if(paving.area[i]<1e-8)degenerate++
    const k=3*i
    for(const j of paving.query(lo[k],lo[k+2],hi[k],hi[k+2])){
      if(j>=i)continue
      const {area,low,high}=compare(faces,i,faces,j)
      if(area<=1e-7)continue
      const clearance=Math.max(low,-high)
      minSeparation=Math.min(minSeparation,clearance)
      if(clearance<.01){
        overlapsCount++
        overlapArea+=area
      }else if(clearance<5.30)tooClose++
    }
  }
  if(corridor.length%12)throw new Error('轨道走廊长度无效')
  const track=new Float64Array(corridor.length/12*9)
  let corridorFaces=0,compared=0,rail=0,tramStreet=0
  let below=Infinity,above=Infinity
  const samples:number[][]=[]
  const bottom=[-6.85,-6.85,-.052,-.052,.01,.01]
  for(let i=0;i<corridor.length;i+=12){
    const offset=i/12*9
    for(let k=0;k<9;k++)track[offset+k]=corridor[i+3+k]
    if(Math.abs(signedArea(track,i/12))>1e-6)corridorFaces++
  }
  overlaps(paving,track,(i,j,_,low,high)=>{
    compared++
    const n=i*12,kind=corridor[n]
    if(kind<2 && high<0)below=Math.min(below,-high)
    if(kind<2 && low>0)above=Math.min(above,low)
    if(low>=8.15 || high<=bottom[kind])return
    if(kind<3)rail++
    else tramStreet++
    if(samples.length<12)samples.push([kind,corridor[n+1],corridor[n+2],j,low,high])
  })
  return {faces:count,degenerate,overlaps:overlapsCount,overlapArea:+overlapArea.toFixed(6),tooClose,
    minSeparation:+minSeparation.toFixed(4),minBelow:isFinite(below)?+below.toFixed(4):null,
    minAbove:isFinite(above)?+above.toFixed(4):null,corridorFaces,compared,rail,tramStreet,samples}
}

export async function railworks(paving:FaceIndex,file:string){
  const models=await readModels(file)
  let soilFaces=0,soil=0,structures=0
  const slopes:number[][]=[],issues:number[][]=[]
  for(const {kind,tile,data} of models){
    if(kind!==0)continue
    soilFaces+=data.length/9
    overlaps(paving,data,(_,j,area,low,high)=>{
      if(area>.0002 && low<-.04 && high>-4.2){
        soil++
        if(slopes.length<8)slopes.push([tile,j,-high,-low,area])
      }
    },.00001)
  }
  for(const kind of [2,3,4]){
    const result=instances(models,paving,kind,4.2)
    structures+=result.count
    issues.push(...result.issues)
  }
  issues.sort((a,b)=>a[2]-b[2])
  return {obstacles:issues.length,structures,soilFaces,soil,contacts:issues.slice(0,16),slopes}
}

/** 逐地块检查挖方后的地形，同时在实际提交的三角形上量取墙脚、路牌底座标高。 */
export function terrain(file:string,tiles:Record<string,GeoTile>,plan:StreetPlan,paving:FaceIndex,probes:number[][]) {
  const levels=new Float64Array(probes.length).fill(NaN)
  const locations=probes.length?new Flatbush(probes.length):undefined
  for(const [x,,z] of probes)locations!.add(x,z,x,z)
  locations?.finish()
  const names=Object.keys(tiles)
  let tile=0,triangles=0,newFaces=0,inverted=0,contacts=0,buried=0,minimum=100
  const samples:(string|number)[][]=[]
  const face=new Float64Array(9)
  for(const {vertices,indices} of groundTiles(file)){
    const name=names[tile++]
    const added=(plan.cuts[name]?.faces?.length??0)/3
    if(added>indices.length/3)throw new Error(name+' 挖方地形面数量不符')
    newFaces+=added
    triangles+=indices.length/3
    for(let n=0;n<indices.length;n+=3){
      for(let j=0;j<3;j++){
        const a=indices[n+j]*3
        if(a+2>=vertices.length)throw new Error(name+' 地形顶点索引无效')
        face[j*3]=vertices[a]
        face[j*3+1]=vertices[a+1]
        face[j*3+2]=vertices[a+2]
      }
      const area=signedArea(face,0)
      if(n>=indices.length-3*added && area>=0)inverted++
      if(Math.abs(area)<1e-10)continue
      const x=Math.min(face[0],face[3],face[6]),z=Math.min(face[2],face[5],face[8])
      const u=Math.max(face[0],face[3],face[6]),v=Math.max(face[2],face[5],face[8])
      const top=Math.max(face[1],face[4],face[7])
      if(locations && Math.abs(area)>1e-8)for(const p of locations.search(x,z,u,v)){
        const dx=probes[p][0]-face[0],dz=probes[p][2]-face[2]
        const s=(dx*(face[8]-face[2])-dz*(face[6]-face[0]))/area
        const t=(dz*(face[3]-face[0])-dx*(face[5]-face[2]))/area
        if(s>=-1e-9 && t>=-1e-9 && s+t<=1+1e-9)levels[p]=heightAt(face,0,probes[p][0],probes[p][2])
      }
      for(const road of paving.query(x,z,u,v)){
        if(top+.15<=paving.lo[road*3+1])continue
        const patch=compare(paving.faces,road,face,0)
        if(patch.area<=5e-6)continue
        contacts++
        minimum=Math.min(minimum,patch.low)
        if(patch.low<.035){
          buried++
          if(samples.length<12)samples.push([name,road,n/3,patch.area,patch.low])
        }
      }
    }
  }
  if(tile!==names.length)throw new Error('实际地形与原地图的瓦片数量不一致')
  return {levels,report:{triangles,newFaces,inverted,contacts,buried,minimum:+minimum.toFixed(6),samples}}
}

/** 岸线或岛洞穿过路面时，在裁切后的每个顶点求净空。 */
export function waterHeights(paving:FaceIndex,level:number,rings:number[][]){
  const water:Polygon=[]
  const edges:number[][]=[]
  let x0=Infinity,z0=Infinity,x1=-Infinity,z1=-Infinity
  for(const coordinates of rings){
    const ring:Ring=[]
    for(let i=0;i<coordinates.length;i+=2){
      const x=coordinates[i],z=coordinates[i+1]
      ring.push([x,z])
      x0=Math.min(x0,x)
      z0=Math.min(z0,z)
      x1=Math.max(x1,x)
      z1=Math.max(z1,z)
    }
    water.push(ring)
    for(let i=0;i<ring.length;i++)edges.push([...ring[i],...ring[(i+1)%ring.length]])
  }
  const boundary=new Flatbush(edges.length)
  for(const [x,z,u,v] of edges)boundary.add(Math.min(x,u),Math.min(z,v),Math.max(x,u),Math.max(z,v))
  boundary.finish()
  let faces=0,vertices=0,area=0,minimum=Infinity,low=0
  let closest:number[]=[]
  const {lo,hi}=paving
  for(const id of paving.query(x0,z0,x1,z1)){
    const i=3*id
    const ring=triangle(paving.faces,id)
    const patch=[ring]
    ring.push(ring[0])
    let cut:MultiPolygon
    if(boundary.search(lo[i],lo[i+2],hi[i],hi[i+2]).length){
      cut=intersection(patch,water)
    }else{
      const [x,z]=patch[0][0]
      let inside=false
      for(const idx of boundary.search(x,z,x1,z)){
        const [u,v,a,b]=edges[idx]
        if((v>z)!==(b>z) && x<u+(z-v)*(a-u)/(b-v))inside=!inside
      }
      if(!inside)continue
      cut=[patch]
    }
    const size=polygonArea(cut)
    if(size<=1e-6)continue
    area+=size
    faces++
    for(const polygon of cut)for(const ring of polygon)for(const [x,z] of ring){
      const height=heightAt(paving.faces,id,x,z)-level
      vertices++
      if(height<.125)low++
      if(height<minimum){
        minimum=height
        closest=[+x.toFixed(3),+z.toFixed(3)]
      }
    }
  }
  return faces?{level,faces,vertices,area:+area.toFixed(3),minimum:+minimum.toFixed(5),closest,low}:undefined
}

export async function waterfront(paving:FaceIndex,plan:StreetPlan,waters:Water[],drawn:string,id:string){
  const pieces=[]
  let failures=0
  for(const [region,[level,rings]] of waters.entries()){
    const data=waterHeights(paving,level,rings)
    if(data){
      pieces.push({region,...data})
      failures+=data.low
    }
  }
  let dock=null
  if(plan.quays?.length){
    const plates=new Float32Array(await Bun.file(join(drawn,id+'.quay')).arrayBuffer())
    for(let i=0;i<plates.length/9;i++){
      if(Math.abs(signedArea(plates,i))<1e-6)throw new Error(id+' 高桩承台顶面无效')
    }
    let pairs=0,area=0,minimum=Infinity,maximum=-Infinity,buried=0,detached=0
    overlaps(paving,plates,(_,__,size,low,high)=>{
      pairs++
      area+=size
      minimum=Math.min(minimum,low)
      maximum=Math.max(maximum,high)
      if(low<.035)buried++
      if(high>.93)detached++
    })
    if(!pairs)throw new Error(id+' 承台上没有道路铺装')
    dock={plateFaces:plates.length/9,pairs,area:+area.toFixed(3),minimum:+minimum.toFixed(6),maximum:+maximum.toFixed(6),buried,detached}
    failures+=buried+detached
  }
  return {regions:waters.length,pieces,dock,failures}
}
