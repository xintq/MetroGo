#!/usr/bin/env bun
/** 直接核对路端用地与实绘道路、开挖地形和轨道的高差及边界。 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { difference, union, type MultiPolygon, type Pair, type Ring } from 'polygon-clipping'
import { placeKey, type Line } from '../../../src/game/network'
import type { SurfaceSite } from '../../../src/world/overground'
import { streetTerrain, type StreetPlan } from '../../../src/world/road-plan'
import type { StreetGround } from '../../../src/world/street-grounds'
import type { GeoTile } from '../../../src/world/street-projection'
import { groundTiles, independent, plants } from './audit-sites'
import { FaceIndex, clipSegment, compare, heightAt, readJson, readModels, signedArea, type XYZ } from './faces'
import { bounds, candidates, distanceToRing, nearRings, patchGeometry, polygonArea, triangle, type Box, type GroundPatch } from './site-geometry'
import { stationMesh } from './station-mesh'

const xueyuan=925497434
const rounded=(n:number)=>Number(n.toFixed(6))
type Counts=Record<string,number>
interface Link {way:number;kind:string;destination?:number;endpoints:number[];meters:number;peak:number}
interface Report {counts:Counts;maximum:Counts;links:Link[]}

function add(target:Counts,values:Counts,maximum=false){
  for(const [key,value] of Object.entries(values)){
    target[key]=maximum?Math.max(target[key]??0,value):(target[key]??0)+value
  }
}

function inside(f:XYZ,i:number,box:Box) {
  const p=9*i
  return Math.max(f[p],f[p+3],f[p+6])>=box[0] && Math.min(f[p],f[p+3],f[p+6])<=box[2] &&
    Math.max(f[p+2],f[p+5],f[p+8])>=box[1] && Math.min(f[p+2],f[p+5],f[p+8])<=box[3]
}

function store(target:number[],faces:XYZ,box:Box,minArea:number){
  for(let i=0;i<faces.length/9;i++){
    if(!inside(faces,i,box) || Math.abs(signedArea(faces,i))<minArea)continue
    for(let k=0;k<9;k++)target.push(faces[i*9+k])
  }
}

function indexFaces(vertices:XYZ,indices:number[]|Uint32Array,terrain=false) {
  const data=terrain?new Float32Array(indices.length*3):new Float64Array(indices.length*3)
  for(let i=0;i<indices.length;i++)for(let k=0;k<3;k++)data[i*3+k]=vertices[indices[i]*3+k]
  return data
}

function* stationTiles(tiles:Record<string,GeoTile>){
  for(const tile of Object.values(tiles)){
    const {positions,indices}=streetTerrain(tile)
    yield {vertices:positions,indices}
  }
}

function level(surface:FaceIndex,x:number,z:number){
  for(const i of surface.query(x,z,x,z)){
    if(clipSegment(surface.faces,i,x,z,x,z))return heightAt(surface.faces,i,x,z)
  }
  return NaN
}

// 覆盖不足时再求差集。只有各分块都窄于一毫米的缝隙可以忽略。
function narrowGaps(gaps:MultiPolygon) {
  return gaps.every(([ring])=>{
    for(let k=1;k<ring.length;k++){
      const [x,z]=ring[k-1],dx=ring[k][0]-x,dz=ring[k][1]-z
      if(!dx && !dz)continue
      let min=Infinity,max=-Infinity
      for(const [u,v] of ring){
        const cross=(u-x)*dz-(v-z)*dx
        min=Math.min(min,cross)
        max=Math.max(max,cross)
      }
      if(max-min<=.001*Math.hypot(dx,dz))return true
    }
    return false
  })
}

export function checkPiece(patch:GroundPatch,kind:string,street:FaceIndex,earth:FaceIndex) {
  const terrace='terrace' in patch && patch.terrace
  if(terrace && (kind!=='parking' || patch.way!==-xueyuan || patch.street!==xueyuan || !patch.plane?.length || !patch.rim?.length)){
    throw new Error('停车台地缺少支承或来源')
  }
  const grounded=kind==='parking' && !terrace
  const {vertices,faces}=patchGeometry(patch)
  const field=new FaceIndex(faces)
  const upper=grounded ? .043 : 2.59
  const rings:Ring[]=[],floor:number[]=[]
  function checkFloor(x:number,y:number,z:number) {
    const base=level(earth,x,z)
    if(!(y-base>=.023 && y-base<=upper))throw new Error('用地穿过地表、缺少支承或过高')
    return base
  }
  for(let i=0;i<vertices.length;i+=3)floor.push(checkFloor(vertices[i],vertices[i+1],vertices[i+2]))
  for(let i=0;i<field.count;i++){
    const a=9*i
    checkFloor((faces[a]+faces[a+3]+faces[a+6])/3,(faces[a+1]+faces[a+4]+faces[a+7])/3,(faces[a+2]+faces[a+5]+faces[a+8])/3)
    const ring=triangle(faces,i)
    rings.push(ring)
    for(const j of candidates(street,faces,i,.01)){
      if(nearRings(ring,triangle(street.faces,j),.01))throw new Error('路端场地或步道侵入车道')
    }
    const cells=candidates(earth,faces,i)
    let coverage=0
    for(const j of cells){
      const {area,low,high}=compare(faces,i,earth.faces,j)
      if(low<.023 || high>upper)throw new Error('场地与地形的交叠区域高差异常')
      coverage+=area
    }
    if(field.area[i]-coverage>1e-8){
      if(!cells.length || !narrowGaps(difference([ring],...cells.map(j=>[triangle(earth.faces,j)]))))throw new Error('场地下方地形未铺满')
    }
  }
  const outline=union([rings[0]],...rings.slice(1).map(ring=>[ring]))
  const total=field.area.reduce((sum,value)=>sum+value,0)
  if(total-polygonArea(outline)>.0001)throw new Error('场地内部三角面叠放')

  const edges=new Map<number,number>()
  const size=floor.length
  let peak=0
  for(let i=0;i<patch.faces.length;i++){
    const a=patch.faces[i],b=patch.faces[i%3===2?i-2:i+1]
    const edge=Math.min(a,b)*size+Math.max(a,b)
    edges.set(edge,(edges.get(edge)??0)+1)
    const run=Math.hypot(vertices[3*a]-vertices[3*b],vertices[3*a+2]-vertices[3*b+2])
    if(run>.11)peak=Math.max(peak,Math.abs(vertices[3*a+1]-vertices[3*b+1])/run)
  }
  if(!grounded){
    const rim=patch.rim??[]
    let j=0
    for(const [edge,count] of [...edges].sort(([a],[b])=>a-b)){
      if(count===2)continue
      const a=Math.floor(edge/size),b=edge%size
      if(count>2 || rim[j]!==a || rim[j+1]!==b)throw new Error('存在重复墙或未封口的场地')
      if(Math.max(Math.abs(floor[a]-rim[j+2]*.001),Math.abs(floor[b]-rim[j+3]*.001))>.009)throw new Error('侧墙没有落在地面上')
      j+=4
    }
    if(rim.length!==j)throw new Error('场地封边数不符')
  }
  const limit=grounded ? .195 : kind==='walk' ? .158 : .035
  if(peak>limit)throw new Error(kind+' 边坡超限 '+peak)
  return {field,outline,peak,rings}
}

export function checkParking(mark:StreetGround,outline:MultiPolygon) {
  const {bays=[],parked=[],frame:[ox,oz,u,v]}=mark
  if(!bays.length || bays.some(b=>![1,2].includes(Math.abs(b[2]))))throw new Error('停车区缺少完整泊位或方向无效')
  const ids=new Set(parked.map(p=>p[0]))
  if(ids.size!==parked.length || [...ids].some(i=>!Number.isInteger(i) || i<0 || i>=bays.length))throw new Error('车辆未对应唯一车位')
  const stalls:Ring[]=[],passages:Ring[]=[],localStalls:Box[]=[],localPassages:Box[]=[]
  let parallel=0
  for(const [s,t,side] of bays){
    const along=Math.abs(side)===2
    const half=along?3.1:1.3,depth=along?1.3:2.6,ahead=along?3:5
    if(along)parallel++
    function rect(start:number,stop:number):Ring {
      return [[-half,start],[half,start],[half,stop],[-half,stop]].map(([x,z])=>{
        const a=s*.001+x,b=t*.001+z
        return [ox+a*u-b*v,oz+a*v+b*u]
      })
    }
    stalls.push(rect(-depth,depth))
    passages.push(rect(depth*Math.sign(side),(depth+ahead)*Math.sign(side)))
    localStalls.push([s*.001-half,t*.001-depth,s*.001+half,t*.001+depth])
    const center=t*.001+(depth+ahead*.5)*Math.sign(side)
    localPassages.push([s*.001-half,center-ahead*.5,s*.001+half,center+ahead*.5])
  }
  const rectangles=[...localStalls,...localPassages]
  for(const [i,ring] of [...stalls,...passages].entries()){
    if(polygonArea(difference([ring],outline))>1e-9)throw new Error('泊位或出入通道越过路缘、树池或场地外界')
    // 同一组泊位共用刚性旋转，先在局部坐标中算交片再按行列式换算世界面积，避免共边舍入误差。
    const [x0,z0,x1,z1]=rectangles[i]
    for(let j=0;j<stalls.length;j++){
      if(j===i%stalls.length)continue
      const [a,b,c,d]=localStalls[j]
      const width=Math.min(x1,c)-Math.max(x0,a),depth=Math.min(z1,d)-Math.max(z0,b)
      if(width>0 && depth>0 && width*depth*(u*u+v*v)>.00001)throw new Error('车位之间或车位与通道相互遮挡')
    }
  }
  for(const walk of mark.walks??[]){
    const end=walk.ends.slice(-2) as Pair
    if(stalls.some(stall=>distanceToRing(end,stall)<=1.44))throw new Error('步行接道被车位封堵')
  }
  return {bays:bays.length,parallel,parked:parked.length}
}

// 沿线段求投影被三角面和其周边 42 毫米缓冲带覆盖的区间。圆角按顶点圆与线段的交点计算。
function uncovered(walk:FaceIndex,x:number,z:number,u:number,v:number) {
  const radius=.042
  const dx=u-x,dz=v-z,length=Math.hypot(dx,dz)
  if(!length)return 0
  const spans:Pair[]=[]
  const f=walk.faces
  for(const i of walk.query(Math.min(x,u)-radius,Math.min(z,v)-radius,Math.max(x,u)+radius,Math.max(z,v)+radius)){
    const span=clipSegment(f,i,x,z,u,v)
    if(span)spans.push(span)
    for(let k=0;k<3;k++){
      const a=i*9+k*3,b=i*9+(k+1)%3*3
      const sx=f[a]-x,sz=f[a+2]-z,ex=f[b]-f[a],ez=f[b+2]-f[a+2]
      const along=(sx*dx+sz*dz)/length
      const left=(sx*dz-sz*dx)/length
      if(Math.abs(left)<=radius){
        const half=Math.sqrt(Math.max(0,radius*radius-left*left))
        spans.push([(along-half)/length,(along+half)/length])
      }
      const width=Math.hypot(ex,ez)*radius
      let start=0,end=1
      for(const [first,step,low,high] of [
        [-sx*ex-sz*ez,dx*ex+dz*ez,0,ex*ex+ez*ez],
        [sx*ez-sz*ex,dz*ex-dx*ez,-width,width],
      ]){
        if(!step){
          if(first<low || first>high)end=-1
          continue
        }
        const t=(low-first)/step,q=(high-first)/step
        start=Math.max(start,Math.min(t,q))
        end=Math.min(end,Math.max(t,q))
      }
      if(end>start)spans.push([start,end])
    }
  }
  let covered=0,stop=0
  for(const [first,last] of spans.sort(([a],[b])=>a-b)){
    const right=Math.min(last,1)
    covered+=Math.max(0,right-Math.max(first,stop))
    stop=Math.max(stop,right)
  }
  return length*(1-covered)
}

function checkLink(ends:number[],field:FaceIndex,street:FaceIndex,walk:FaceIndex) {
  if(ends.length<4 || ends.length%2)throw new Error('步道中心线无效')
  let miss=0,peak=0
  for(let i=2;i<ends.length;i+=2)miss+=uncovered(walk,ends[i-2],ends[i-1],ends[i],ends[i+1])
  if(miss>.005)throw new Error('步道中心未铺通 '+miss)
  const n=ends.length
  for(const [i,j,base] of [[0,2,street],[n-2,n-4,field]] as const){
    const x=ends[i],z=ends[i+1],dx=ends[j]-x,dz=ends[j+1]-z
    const dist=Math.hypot(dx,dz)
    const approach=level(base,x-dx*.065/dist,z-dz*.065/dist)
    const landing=level(walk,x+dx*.069/dist,z+dz*.069/dist)
    const gap=Math.abs(approach-landing)
    if(!(gap<=.163))throw new Error('步道端高差 '+gap)
    peak=Math.max(peak,gap)
  }
  return peak
}

interface Corridor {track:FaceIndex;meters:number[]}

function checkWallAndTrack(way:number,field:FaceIndex,border?:FaceIndex,corridor?:Corridor) {
  for(let i=0;i<field.count;i++){
    if(border)for(const j of candidates(border,field.faces,i)){
      const {area,low,high}=compare(border.faces,j,field.faces,i)
      if(area>.000025 && low<2.15 && high>.024)throw new Error('步道 '+way+' 与路缘重叠，局部高差 '+high.toFixed(4)+' 米')
    }
    if(corridor)for(const j of candidates(corridor.track,field.faces,i)){
      const {area,low,high}=compare(field.faces,i,corridor.track.faces,j)
      if(area>.000001 && low<4.65 && high> -1.35){
        throw new Error('地物 '+way+' 侵入 '+corridor.meters[j].toFixed(1)+' 米处的轨道或电车街')
      }
    }
  }
}

async function surfaces(api:string,key:string,data:StreetPlan|SurfaceSite,box:Box,drawn?:string) {
  const road:number[]=[],edges:number[]=[],terrain:number[]=[]
  let tiles:Record<string,GeoTile>,corridor:Corridor|undefined
  if(drawn){
    tiles=(await readJson<SurfaceSite>(join(api,'scenes',key+'.gz'))).tiles
    for(const [label,site] of Object.entries((data as StreetPlan).sites??{}))tiles[label].streetSites=site
    const models=await readModels(join(drawn,key+'.rendered'),[0,1])
    for(const model of models)if(model.kind<2)store(model.kind===0?road:edges,model.data,box,1e-8)
    const raw=new Float64Array(await Bun.file(resolve(drawn,'../source',key+'.corridor')).arrayBuffer())
    if(raw.length%12)throw new Error(key+' 轨道限界不完整')
    const rows:number[]=[],meters:number[]=[]
    for(let i=0;i<raw.length;i+=12){
      const face=Float32Array.from(raw.subarray(i+3,i+12))
      if(!inside(face,0,box) || Math.abs(signedArea(face,0))<=1e-8)continue
      rows.push(...face)
      meters.push(raw[i+2])
    }
    corridor={track:new FaceIndex(rows),meters}
  }else{
    tiles=(data as SurfaceSite).tiles
    const mesh=stationMesh(data as SurfaceSite,{models:true,railwork:true})
    for(const {coords,triangles} of [...mesh.groups,...mesh.ramps,...mesh.tramPlates]){
      store(road,indexFaces(coords,triangles),box,1e-8)
    }
    for(const deck of independent(tiles,mesh.decks))store(road,deck,box,1e-8)
    for(const {coords,triangles} of [...mesh.sides,...mesh.boundaries]){
      store(edges,indexFaces(coords,triangles),box,1e-8)
    }
  }
  let count=0
  for(const {vertices,indices} of drawn?groundTiles(join(drawn,key+'.ground')):stationTiles(tiles)){
    store(terrain,indexFaces(vertices,indices,true),box,1e-8)
    count++
  }
  if(count!==Object.keys(tiles).length)throw new Error(key+' 地形面与地块总数不符')
  return {tiles,street:new FaceIndex(road),border:new FaceIndex(edges),earth:new FaceIndex(terrain),corridor}
}

async function inspect(api:string,key:string,plans:string,drawn?:string):Promise<Report|undefined> {
  const data=await readJson<StreetPlan|SurfaceSite>(join(plans,key+'.gz'))
  const marks=drawn ? Object.values((data as StreetPlan).sites??{}).flatMap(t=>t.grounds??[]) :
    Object.values((data as SurfaceSite).tiles).flatMap(t=>t.streetSites?.grounds??[])
  if(!marks.length){
    if(['462','463','dl202'].includes(key))throw new Error('北河口服务路周边球场缺失')
    return
  }
  const points:Ring=[]
  for(const mark of marks)for(const patch of [mark,...mark.walks??[]]){
    for(let i=0;i<patch.vertices.length;i+=3)points.push([patch.vertices[i]/256,patch.vertices[i+2]/256])
  }
  const box=bounds(points,42)
  const {tiles,street,border,earth,corridor}=await surfaces(api,key,data,box,drawn)
  const vegetation:Ring=[]
  const buildings:{ring:Ring;box:Box}[]=[]
  for(const {x,z} of plants(api,key,tiles)){
    if(x>=box[0] && z>=box[1] && x<=box[2] && z<=box[3])vegetation.push([x,z])
  }
  for(const tile of Object.values(tiles))for(const building of tile.b){
    const ring:Ring=[]
    for(let i=2;i<building.length;i+=2)ring.push([building[i],building[i+1]])
    const rect=bounds(ring)
    if(rect[2]>=box[0] && rect[3]>=box[1] && rect[0]<=box[2] && rect[1]<=box[3])buildings.push({ring,box:rect})
  }
  const visited:MultiPolygon[]=[]
  const counts:Counts={walkClearance:0},maximum:Counts={},links:Link[]=[]
  if(drawn)counts.corridorFaces=0
  const access=new Map<number,number>()
  function inspectPiece(patch:GroundPatch,kind:string,addition=false) {
    const {outline,rings,field,peak}=checkPiece(patch,kind,street,earth)
    if(kind==='walk')counts.walkClearance++
    if(drawn)counts.corridorFaces+=field.count
    checkWallAndTrack(patch.way,field,kind==='walk'?border:undefined,corridor)
    const [x0,z0,x1,z1]=bounds(rings.flat(),.12)
    for(const {ring,box:[left,top,right,bottom]} of buildings){
      if(left>x1 || right<x0 || top>z1 || bottom<z0)continue
      if(rings.some(face=>nearRings(face,ring,addition?0:.08)))throw new Error('建筑进入路端场地或接道')
    }
    for(const point of vegetation){
      const [x,z]=point
      if(x<x0 || z<z0 || x>x1 || z>z1)continue
      if(rings.some(face=>distanceToRing(point,face)<=(addition?0:.12)))throw new Error('树干进入路端场地或接道')
    }
    visited.push(outline)
    add(maximum,{[kind]:peak},true)
    return {outline,field,peak}
  }
  for(const mark of marks){
    const {kind,way,goals}=mark
    try {
      const {outline,field,peak}=inspectPiece(mark,kind)
      if(kind==='walk'){
        const ends=mark.ends!
        const gap=checkLink(ends,street,street,field)
        links.push({way,kind:'street',endpoints:[...ends.slice(0,2),...ends.slice(-2)],meters:rounded(gap),peak:rounded(peak)})
        add(maximum,{curbMeters:gap},true)
        add(counts,{streetPaths:1,streetPathFaces:field.count})
        continue
      }
      add(counts,{grounds:1,parking:Number(kind==='parking'),sports:Number(kind!=='parking'),groundFaces:field.count})
      if(kind==='parking')add(counts,checkParking(mark,outline))
      if(goals?.length){
        if(goals.length!==12)throw new Error('球门锚点数量有误')
        for(let i=0;i<12;i+=3){
          const y=level(field,goals[i],goals[i+2])
          if(!(Math.abs(y-goals[i+1]-.032)<.0025))throw new Error('球门未落在球场上')
        }
        add(counts,{goals:2})
      }
      for(const walk of mark.walks??[]){
        const result=inspectPiece(walk,'walk',true)
        const gap=checkLink(walk.ends,field,street,result.field)
        links.push({way:walk.way,kind,destination:way,endpoints:walk.ends,meters:rounded(gap),peak:rounded(result.peak)})
        add(maximum,{curbMeters:gap},true)
        add(counts,{access:1,accessFaces:result.field.count})
        access.set(way,walk.way)
      }
    } catch(error) {
      throw new Error('地物 '+way+' '+(error instanceof Error?error.message:String(error)),{cause:error})
    }
  }
  const total=visited.reduce((sum,shape)=>sum+polygonArea(shape),0)
  if(total-polygonArea(union(visited[0],...visited.slice(1)))>.0002)throw new Error('场地彼此重叠')
  if(['462','463','dl202'].includes(key) && (access.get(989299067)!==989299066 || access.get(989299063)!==989299062)){
    throw new Error('北河口两条服务路未接回相应球场')
  }
  if(['456','dl202'].includes(key) && access.get(-xueyuan)!==xueyuan)throw new Error('学苑广场路端步道未接回停车区')
  for(const name of Object.keys(maximum))maximum[name]=rounded(maximum[name])
  return {counts,maximum,links}
}

async function stationKeys(api:string){
  const network=await readJson<Line[]>(join(api,'network.json'))
  const {places}=await readJson<{places:Record<string,{point:number}>}>(join(api,'places.json'))
  const result=new Set<number>()
  for(const line of network)for(const station of line.stations){
    if(station.type!=='tunnel')result.add(places[placeKey(line,station.name)].point)
  }
  return [...result].sort((a,b)=>a-b).map(String)
}

if(import.meta.main) {
  const {values:{drawn,help},positionals:[api,plans,output,...selected]}=parseArgs({
    args:Bun.argv.slice(2),allowPositionals:true,options:{drawn:{type:'string'},help:{type:'boolean',short:'h'}},
  })
  if(help || !output){
    console.log('用法 bun end-checks.ts API目录 数据目录 新输出目录 [线路或站点 ...] [--drawn 实绘目录]')
    process.exit(help?0:1)
  }
  const keys=selected.length?selected:drawn?
    [...new Bun.Glob('*.gz').scanSync({cwd:plans,onlyFiles:true})].sort().map(f=>f.slice(0,-3)):await stationKeys(api)
  if(!keys.length || keys.some(k=>!(/^[a-z0-9]+$/).test(k)))throw new Error('缺少有效的路端编号')
  await mkdir(output)
  const details:Record<string,Report>={},totals:Counts={},maximum:Counts={}
  let failed=0
  for(const key of keys){
    try {
      const item=await inspect(api,key,plans,drawn)
      if(!item)continue
      details[key]=item
      add(totals,item.counts)
      add(maximum,item.maximum,true)
    } catch(error) {
      console.error('复核失败',key,error instanceof Error?error.message:error)
      failed++
    }
  }
  if(failed)throw new Error(failed+' 处路端用地未通过复核')
  const result={scanned:keys.length,totals,maximum,details}
  await writeFile(join(output,'destinations.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'})
  console.log('路端用地复核',keys.length,totals,maximum)
}
