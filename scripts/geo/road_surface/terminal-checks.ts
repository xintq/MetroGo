#!/usr/bin/env bun
/** 以实绘地形和轮迹独立核查有轨电车终点外的道路接坡。 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { difference, union, type MultiPolygon, type Pair, type Ring } from 'polygon-clipping'
import type { GeoTile } from '../../../src/world/street-projection'
import type { StreetPlan } from '../../../src/world/road-plan'
import { groundTiles, plants } from './audit-sites'
import { instances } from './clearance'
import { intervals } from './continuity'
import { FaceIndex, compare, heightAt, pavement, readJson, readModels, signedArea, type Model, type XYZ } from './faces'
import { bounds, candidates, distanceToRing, nearRings, patchGeometry, polygonArea, triangle, type Box } from './site-geometry'

interface RoadMesh {xyz:number[];faces:number[];sides:number[];walls:number[]}
interface Link {ramp:RoadMesh;street:RoadMesh;stats:Record<string,number>[]}
type Plot=[string,number,number,number,number,number[]]

/** 接坡与原路面叠放，必须沿每一段边界分割轮迹后选择同层最高的铺装。 */
export function upperProfile(parts:ReturnType<typeof intervals>,length:number){
  const cuts=[0,1]
  for(const part of parts)cuts.push(part.start,part.end)
  cuts.sort((a,b)=>a-b)
  let first=0,last=0,gap=0,step=0,slope=0,start=0
  for(const stop of cuts){
    if(stop-start<1e-8)continue
    let left=-Infinity,right=-Infinity
    for(const piece of parts){
      const midpoint=(stop+start)/2
      if(piece.start>midpoint || piece.end<midpoint)continue
      const change=(piece.leave-piece.enter)/(piece.end-piece.start)
      left=Math.max(left,piece.enter+change*(start-piece.start))
      right=Math.max(right,piece.enter+change*(stop-piece.start))
    }
    const span=length*(stop-start)
    if(left===-Infinity)gap+=span
    else {
      if(start===0)first=left
      else step=Math.max(step,Math.abs(left-last))
      last=right
      if(span>.003)slope=Math.max(slope,Math.abs(right-left)/span)
    }
    start=stop
  }
  return {first,last,gap,step,slope}
}

export function profiles(axis:Float64Array,tires:Float64Array,surface:FaceIndex){
  let segments=0,pieces=0,gap=0,step=0,slope=0
  // 每个轴心位置，三款车各测四个轮胎的内外边，再加一条车道中心线。
  for(let n=0;n<25;n++){
    const coords=n===24?axis:tires
    const stride=n===24?6:24*3
    let last=NaN
    for(let i=n===24?0:n*3;i+stride<coords.length;i+=stride){
      const j=i+stride
      const parts=intervals(surface,coords[i],coords[i+1],coords[i+2],coords[j],coords[j+1],coords[j+2])
      const length=Math.hypot(coords[j]-coords[i],coords[j+2]-coords[i+2])
      const result=upperProfile(parts,length)
      gap=Math.max(gap,result.gap)
      step=Math.max(step,result.step)
      slope=Math.max(slope,result.slope)
      if(Number.isFinite(last))step=Math.max(step,Math.abs(last-result.first))
      last=result.last
      segments++
      pieces+=parts.length
    }
  }
  if(gap>.006 || step>.016 || slope>.265){
    throw new Error(`车道或轮迹不连续，缺口 ${gap.toFixed(5)} 米，台阶 ${step.toFixed(5)} 米，坡度 ${slope.toFixed(5)}`)
  }
  return {segments,pieces,gap,step,slope}
}

export function wheelHeight(tires:Float64Array,surface:FaceIndex){
  let low=Infinity,high=-Infinity,sum=0
  const {faces}=surface
  for(let i=0;i<tires.length;i+=3){
    const x=tires[i],y=tires[i+1],z=tires[i+2]
    let top=-Infinity
    candidates:for(const id of surface.query(x,z,x,z)){
      for(let k=0;k<3;k++){
        const a=id*9+k*3,b=id*9+(k+1)%3*3
        if((faces[b]-faces[a])*(z-faces[a+2])<(faces[b+2]-faces[a+2])*(x-faces[a]))continue candidates
      }
      const floor=heightAt(faces,id,x,z)
      if(Math.abs(floor-y)<1)top=Math.max(top,floor)
    }
    if(!Number.isFinite(top))throw new Error('车轮正下方缺少铺装')
    low=Math.min(low,y-top)
    high=Math.max(high,y-top)
    sum+=Math.abs(y-top)
  }
  const contacts=tires.length/3,mean=sum/contacts
  if(low<-.012 || high>.016 || mean>.003)throw new Error(`接坡车胎高度异常 ${low.toFixed(5)} 至 ${high.toFixed(5)} 米`)
  return {contacts,low,high,mean}
}

function actualFaces(mesh:RoadMesh,walls=false) {
  const vertices=walls?mesh.sides:mesh.xyz
  const indices=walls?mesh.walls:mesh.faces
  if(vertices.length%3 || indices.length%3 || (!walls && !indices.length))throw new Error('接坡网格不完整')
  const result=new Float64Array(indices.length*3)
  let count=0
  for(let i=0;i<indices.length;i+=3){
    for(let k=0;k<3;k++){
      const index=indices[i+k]
      if(!Number.isInteger(index) || index<0 || index*3>=vertices.length)throw new Error('接坡索引越界')
      for(let j=0;j<3;j++)result[count*9+k*3+j]=vertices[index*3+j]
    }
    const area=signedArea(result,count)
    if(!walls && !(area<=-1e-7))throw new Error('接坡存在退化或反向的三角形')
    if(Math.abs(area)>1e-8)count++
  }
  return result.subarray(0,count*9)
}

function corridor(axis:Float64Array) {
  const vertices=new Float64Array(axis.length)
  for(let i=0;i<axis.length;i+=6){
    const dx=axis[i+3]*1.21,dy=Math.tan(axis[i+5])*1.21,dz=axis[i+4]*1.21
    vertices[i]=axis[i]+dx
    vertices[i+1]=axis[i+1]+dy
    vertices[i+2]=axis[i+2]+dz
    vertices[i+3]=axis[i]-dx
    vertices[i+4]=axis[i+1]-dy
    vertices[i+5]=axis[i+2]-dz
  }
  const result=new Float64Array((axis.length/6-1)*18)
  const order=[0,1,2,2,1,3]
  for(let i=0;i<axis.length-6;i+=6){
    for(const [k,v] of order.entries()){
      for(let j=0;j<3;j++)result[i*3+k*3+j]=vertices[i+v*3+j]
    }
  }
  return result
}

function guardWalls(paving:FaceIndex,walls:XYZ) {
  for(let i=0;i<walls.length/9;i++){
    if(Math.abs(signedArea(walls,i))<=1e-8)continue
    for(const j of candidates(paving,walls,i)){
      const {area,low,high}=compare(walls,i,paving.faces,j)
      if(area>.000025 && low<3.2 && high>.024)throw new Error(`路缘高出铺装 ${high.toFixed(4)} 米，第 ${i} 面`)
    }
  }
}

function nearbyTerrain(file:string,tiles:number,box:Box) {
  const data:number[]=[]
  let count=0
  const [x0,z0,x1,z1]=box
  for(const {vertices,indices} of groundTiles(file)){
    count++
    for(let i=0;i<indices.length;i+=3){
      const p=indices[i]*3,q=indices[i+1]*3,r=indices[i+2]*3
      if(Math.min(vertices[p],vertices[q],vertices[r])>x1 || Math.max(vertices[p],vertices[q],vertices[r])<x0 ||
         Math.min(vertices[p+2],vertices[q+2],vertices[r+2])>z1 || Math.max(vertices[p+2],vertices[q+2],vertices[r+2])<z0)continue
      data.push(vertices[p],vertices[p+1],vertices[p+2],vertices[q],vertices[q+1],vertices[q+2],vertices[r],vertices[r+1],vertices[r+2])
      if(Math.abs(signedArea(data,data.length/9-1))<=1e-8)data.length-=9
    }
  }
  if(count!==tiles || !data.length)throw new Error('地形面与地块总数不符')
  return new FaceIndex(data)
}

function projection(faces:XYZ) {
  const triangles:MultiPolygon=[]
  for(let i=0;i<faces.length/9;i++){
    if(Math.abs(signedArea(faces,i))>1e-8)triangles.push([triangle(faces,i)])
  }
  return union(triangles)
}

/** 缺失区域只有能容纳指定半径的圆时才算缺面。按到边界的距离上界剪去不可能的子区。 */
export function uncovered(missing:MultiPolygon,margin:number) {
  for(const polygon of missing){
    const box=bounds(polygon[0])
    const cells=[box]
    while(cells.length){
      const [x0,z0,x1,z1]=cells.pop()!
      if(Math.min(x1-x0,z1-z0)<=2*margin && x0===box[0] && z0===box[1] && x1===box[2] && z1===box[3])continue
      const x=(x0+x1)/2,z=(z0+z1)/2
      let nearest=Infinity,inside=false
      for(const ring of polygon)for(let i=0,j=ring.length-1;i<ring.length;j=i++){
        const [ax,az]=ring[j],[bx,bz]=ring[i]
        if((az>z)!==(bz>z) && x<(bx-ax)*(z-az)/(bz-az)+ax)inside=!inside
        const u=bx-ax,v=bz-az
        const t=Math.max(0,Math.min(1,((x-ax)*u+(z-az)*v)/(u*u+v*v || 1)))
        nearest=Math.min(nearest,Math.hypot(x-ax-t*u,z-az-t*v))
      }
      const d=inside?nearest:-nearest
      if(d>margin)return true
      const radius=Math.hypot(x1-x,z1-z)
      if(d+radius<=margin || radius<1e-7)continue
      cells.push([x0,z0,x,z],[x,z0,x1,z],[x0,z,x,z1],[x,z,x1,z1])
    }
  }
  return false
}

function checkRamp(link:FaceIndex,street:Float64Array,terrain:FaceIndex,roads:FaceIndex) {
  const boundary=projection(link.faces)
  if(boundary.length!==1 || boundary[0].length!==1)throw new Error('接线的内部存在缺面')
  const area=polygonArea(boundary)
  if(link.area.reduce((s,n)=>s+n,0)-area>1e-5)throw new Error('接线内部的三角形互相覆盖')
  const joined=projection([...link.faces,...street])
  if(joined.length!==1 || joined[0].length!==1)throw new Error('电车街与接坡之间有缺口')

  function clearance(base:FaceIndex,label:string,threshold:number){
    const patches:MultiPolygon=[]
    const ids=new Set<number>()
    let minimum=Infinity
    for(let i=0;i<link.count;i++)for(const j of candidates(base,link.faces,i)){
      ids.add(j)
      const overlap=compare(link.faces,i,base.faces,j)
      if(overlap.area>1e-7)minimum=Math.min(minimum,overlap.low)
    }
    if(!(Number.isFinite(minimum) && minimum>=threshold))throw new Error(`接线与${label}高差不足 ${minimum.toFixed(5)} 米`)
    if(base===terrain){
      for(const j of ids)patches.push([triangle(base.faces,j)])
      if(uncovered(difference(boundary,patches),.0005))throw new Error('接坡下方路基未铺满')
    }
    return minimum
  }
  return {faces:link.count,area,ground:clearance(terrain,'地形',.035),originalStreet:clearance(roads,'道路',.007)}
}

function obstacles(index:FaceIndex,models:Model[],limit:number,trees:Pair[],houses:Ring[],grounds:Ring[]) {
  for(const kind of [2,3,4]){
    const {issues}=instances(models,index,kind,limit)
    if(issues.length)throw new Error('道路或车身被街边设施挡住 '+JSON.stringify(issues.slice(0,2)))
  }
  const margin=limit===4.2?.12:0
  for(const tree of trees){
    const [x,z]=tree
    for(const id of index.query(x-margin,z-margin,x+margin,z+margin)){
      if(distanceToRing(tree,triangle(index.faces,id))<=margin)throw new Error('道路或车身接触树木')
    }
  }
  for(const layer of [houses,grounds]){
    const distance=layer===houses?margin:Math.min(.01,margin)
    for(const ring of layer)for(const id of index.query(...bounds(ring,distance))){
      if(nearRings(ring,triangle(index.faces,id),distance))throw new Error(layer===houses?'道路或车身接触楼体':'道路或车身接触场地')
    }
  }
}

async function inspect(api:string,root:string,plans:string,line:string) {
  const drawn=join(root,'drawn')
  const models=await readModels(join(drawn,line+'.rendered'))
  const roads=pavement(models)
  const {tiles}=await readJson<{tiles:Record<string,GeoTile>}>(join(api,'scenes',line+'.gz'))
  const plan=await readJson<StreetPlan>(join(plans,line+'.gz'))
  for(const [name,data] of Object.entries(plan.sites??{}))tiles[name].streetSites=data
  const trees:Pair[]=[]
  for(const {x,z} of plants(api,line,tiles))trees.push([x,z])
  const plots=await readJson<Plot[]>(join(drawn,line+'.sites.gz'))
  const houses=plots.map(row=>{
    const coords=row[5]
    const ring:Ring=[]
    for(let i=0;i<coords.length;i+=2)ring.push([coords[i],coords[i+1]])
    return ring
  })
  const grounds:Ring[]=[]
  for(const tile of Object.values(tiles))for(const patch of tile.streetSites?.grounds??[]){
    for(const item of [patch,...patch.walks??[]]){
      const {faces}=patchGeometry(item)
      for(let i=0;i<faces.length/9;i++)grounds.push(triangle(faces,i))
    }
  }
  const records:Record<string,unknown>={}
  for(const tail of ['+0','-0','+1','-1']){
    const key=line+tail
    const data=await readJson<Link>(join(drawn,key+'.link'))
    const link=new FaceIndex(actualFaces(data.ramp))
    const street=actualFaces(data.street)
    const tracks=[]
    const bands:number[]=[]
    for(const direction of [-1,1]){
      const prefix=join(drawn,key+'.'+direction)
      const axis=new Float64Array(await Bun.file(prefix+'.axis').arrayBuffer())
      const tires=new Float64Array(await Bun.file(prefix+'.tires').arrayBuffer())
      if(axis.length%6 || axis.length/6<1100 || tires.length!==axis.length*12)throw new Error(key+' 轮迹数量有误')
      tracks.push({axis,tires})
      const strip=corridor(axis)
      for(const value of strip)bands.push(value)
    }
    const band=new FaceIndex(bands)
    const neighborhood=bounds(Array.from({length:bands.length/3},(_,i)=>[bands[i*3],bands[i*3+2]]),24)
    const terrain=nearbyTerrain(join(drawn,line+'.ground'),Object.keys(tiles).length,neighborhood)
    const ramp=checkRamp(link,street,terrain,roads)
    obstacles(link,models,4.2,trees,houses,grounds)
    obstacles(band,models,3.1,trees,houses,grounds)
    const nearby:number[]=[]
    for(const id of roads.query(...neighborhood)){
      if(roads.area[id]>5e-9)for(let k=0;k<9;k++)nearby.push(roads.faces[9*id+k])
    }
    const paved=new FaceIndex([...nearby,...link.faces,...street])
    const missing=difference(projection(band.faces),projection(paved.faces))
    if(uncovered(missing,.002))throw new Error(key+' 车身下有缺面 '+polygonArea(missing).toFixed(6)+' 平方米')
    const strip=new FaceIndex([...link.faces,...bands])
    for(const model of models)if(model.kind===1)guardWalls(strip,model.data)
    guardWalls(band,actualFaces(data.ramp,true))
    guardWalls(band,actualFaces(data.street,true))
    const lanes=tracks.map(({axis,tires},index)=>({
      ...data.stats[index],...profiles(axis,tires,paved),...wheelHeight(tires,paved),
    }))
    console.log(key,'轮迹片段',lanes.map(lane=>lane.pieces),'接地',lanes.map(lane=>lane.contacts))
    records[key]={...ramp,lanes}
  }
  return records
}

export async function terminalChecks(api:string,root:string,plans:string,lines:string[]) {
  const records:Record<string,unknown>={}
  for(const line of lines)Object.assign(records,await inspect(api,root,plans,line))
  await writeFile(join(root,'terminal-checks.json'),JSON.stringify(records,null,2)+'\n')
}

if(import.meta.main) {
  const [api,root,plans,...lines]=Bun.argv.slice(2)
  if(!plans || !lines.length)throw new Error('用法 bun terminal-checks.ts 数据目录 检查根目录 铺装目录 线路...')
  await terminalChecks(api,root,plans,lines)
}
