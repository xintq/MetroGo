import { intersection, type Pair } from 'polygon-clipping'
import { stationLevels } from '../../../src/world/station-roads'
import { stationTrams } from '../../../src/world/tram-paving'
import type { GeoTile } from '../../../src/world/street-projection'
import { plants, independent } from './audit-sites'
import { checkWalls, verticalRange } from './clearance'
import { continuous } from './continuity'
import { FaceIndex, signedArea, compare, heightAt, type XYZ } from './faces'
import { inspectLines, levelHeight, rounded } from './station-audit-lines'
import type { stationMesh } from './station-mesh'

type Mesh=ReturnType<typeof stationMesh>
type Tiles=Record<string,GeoTile>
type Layer={coords:number[];triangles:number[];classes?:number[]}
type Issue=[number|string,number[][]]|[string,number,number,number,number[]]

/** 用实际上传给 GPU 的单精度坐标。路面按用途取子集，竖墙不可提前略去。 */
function faces(layer:Layer,include?:(kind:number)=>boolean) {
  const {coords,triangles,classes}=layer
  const result=new Float32Array(triangles.length*3)
  let count=0
  for(let i=0;i<triangles.length;i+=3){
    if(include && !include(classes![i/3]))continue
    for(let n=i;n<i+3;n++){
      const index=triangles[n]*3
      result[count++]=coords[index]
      result[count++]=coords[index+1]
      result[count++]=coords[index+2]
    }
  }
  return result.subarray(0,count)
}

function drawing(parts:XYZ[]) {
  const data=new Float64Array(parts.reduce((sum,part)=>sum+part.length,0))
  let size=0
  for(const part of parts)for(let i=0;i<part.length;i+=9){
    if(Math.abs(signedArea(part,i/9))<=1e-8)continue
    for(let j=0;j<9;j++)data[size++]=part[i+j]
  }
  return new FaceIndex(data.subarray(0,size))
}

function center(f:XYZ,i:number) {
  const p=i*9
  return [0,1,2].map(k=>(f[p+k]+f[p+3+k]+f[p+6+k])/3)
}

/** 已按层次排列的路面只和比自己低序号的面片比较。 */
function hits(left:XYZ,right:FaceIndex,low:number,high:number,limit=right.count) {
  const samples:number[][]=[]
  let count=0
  for(let i=0;i<left.length;i+=9){
    if(Math.abs(signedArea(left,i/9))<=1e-8)continue
    const minX=Math.min(left[i],left[i+3],left[i+6])
    const maxX=Math.max(left[i],left[i+3],left[i+6])
    const minZ=Math.min(left[i+2],left[i+5],left[i+8])
    const maxZ=Math.max(left[i+2],left[i+5],left[i+8])
    for(const j of right.query(minX,minZ,maxX,maxZ)){
      if(j>=limit)continue
      const result=compare(left,i/9,right.faces,j)
      if(result.area<=.00008 || result.low>=high || result.high<=low)continue
      count++
      samples.push([...center(left,i/9),result.area,result.low,result.high].map(value=>rounded(value)))
    }
  }
  return {count,samples:samples.sort((a,b)=>b[3]-a[3]).slice(0,3)}
}

export function obstructions(parts:number[][],street:FaceIndex,limit=4.2) {
  const blocked:number[][]=[]
  for(const kind of [2,3,4]){
    const forms=parts.filter(row=>row[0]===kind)
    if(!forms.length)continue
    const matrices=new Float64Array(16*forms.length)
    for(const [i,row] of forms.entries())matrices.set(row.slice(1),16*i)
    let previous=-1
    for(const [i,face,low,high,area] of verticalRange(matrices,kind,street,limit)){
      if(previous===i)continue
      previous=i
      const offset=16*i
      const dimensions=[0,4,8].map(index=>Math.hypot(...matrices.subarray(offset+index,offset+index+3)))
      blocked.push([kind,...matrices.subarray(offset+12,offset+15),...dimensions,low,high,area,...center(street.faces,face)]
        .map(n=>rounded(n,5)))
    }
  }
  return blocked
}

function walkChecks(tiles:Tiles,mesh:Mesh) {
  const links=Object.values(tiles).flatMap(tile=>tile.walkAccess??[])
  if(!links.length)return
  const base=mesh.groups[0]
  const walk=drawing([faces(base,kind=>kind===-3)])
  const overlaps=hits(walk.faces,drawing([faces(base,kind=>kind!==-3)]),-.02,.02)
  const obstacles=obstructions([...mesh.railwork,...mesh.streetside],walk,2.45)
  const bed=Object.values(stationLevels(tiles)[0].tiles).reverse()
  const positions:number[]=[],owners:number[]=[],local:number[]=[]
  for(const [owner,link] of links.entries()){
    const points=link.center
    let index=0
    for(let j=2;j<points.length;j+=2){
      const x=points[j-2],z=points[j-1]
      const dx=points[j]-x,dz=points[j+1]-z
      const count=1+Math.floor(Math.hypot(dx,dz)/8)
      for(let k=0;k<count;k++){
        for(const t of [k/count,(k+1)/count]){
          const a=x+t*dx,b=z+t*dz
          const height=levelHeight(bed,a,b)
          if(!Number.isFinite(height))throw new Error('步道中心线不在路床内')
          positions.push(a,height+.12,b)
        }
        owners.push(owner)
        local.push(index++)
      }
    }
  }
  return {...continuous(Float64Array.from(positions),owners,local,walk,.20),
    surfaceFaces:walk.count,overlap:overlaps.count,conflicts:overlaps.samples,objects:obstacles.length,details:obstacles.slice(0,3)}
}

function tramClearance(tiles:Tiles,mesh:Mesh,motor:FaceIndex) {
  const arms=stationTrams(tiles)
  if(!arms.length)return
  const grooves=drawing([...mesh.groups,...mesh.tramPlates].filter(g=>g.classes).map(g=>faces(g,kind=>kind===9)))
  let deckFaces=0,conflicts=0
  const issues:Issue[]=[]
  for(const part of mesh.tramPlates){
    const deck=faces(part)
    deckFaces+=deck.length/9
    const result=hits(deck,motor,.045,4.2)
    conflicts+=result.count
    if(result.count)issues.push([part.name,result.samples])
  }
  const route:number[]=[],owner:number[]=[],local:number[]=[]
  let id=0
  for(const arm of arms){
    const layout=mesh.tracks.find(track=>track.line===arm.line)
    if(!layout || layout.rows.length!==arm.rows.length)throw new Error(arm.line+' 嵌轨与车站轨道断面不一致')
    for(const offset of [-2.968,-1.532,1.532,2.968]){
      for(let i=0;i<arm.rows.length-1;i++){
        for(const j of [i,i+1]){
          const [x,z,nx,nz]=arm.rows[j]
          route.push(x+nx*offset,layout.rows[j][1],z+nz*offset)
        }
        owner.push(id)
        local.push(i)
      }
      id++
    }
  }
  return {...continuous(Float64Array.from(route),owner,local,grooves,.08),deckFaces,hits:conflicts,collisions:issues}
}

/** 只取实际相交区域的道路极值，允许高于车道净空的跨街檐口。 */
function buildingOverlap(coords:number[],low:number,top:number,paving:FaceIndex) {
  const outline:Pair[]=[]
  let minX=Infinity,minZ=Infinity,maxX=-Infinity,maxZ=-Infinity
  for(let i=0;i<coords.length;i+=2){
    const x=coords[i],z=coords[i+1]
    outline.push([x,z])
    minX=Math.min(minX,x)
    minZ=Math.min(minZ,z)
    maxX=Math.max(maxX,x)
    maxZ=Math.max(maxZ,z)
  }
  let occupied=0
  for(const face of paving.query(minX,minZ,maxX,maxZ)){
    if(paving.hi[face*3+1]+4.4<=low || paving.lo[face*3+1]>=top+1.07)continue
    const triangle=[0,3,6].map(k=>[paving.faces[face*9+k],paving.faces[face*9+k+2]] as Pair)
    const clipped=intersection([outline],[triangle])
    let floor=Infinity,ceiling=-Infinity,area=0
    for(const poly of clipped)for(const ring of poly)for(let k=1;k<ring.length;k++){
      const [x,z]=ring[k],[a,b]=ring[k-1]
      area+=.5*((a-ring[0][0])*(z-ring[0][1])-(b-ring[0][1])*(x-ring[0][0]))
      const h=heightAt(paving.faces,face,x,z)
      floor=Math.min(floor,h)
      ceiling=Math.max(ceiling,h)
    }
    if(Math.abs(area)>1e-6 && ceiling+4.4>low && floor<top+1.07)occupied+=Math.abs(area)
  }
  return occupied
}

function distanceSquared(f:XYZ,face:number,x:number,z:number){
  let inside=true,best=Infinity
  for(let k=0;k<3;k++){
    const a=face*9+k*3,b=face*9+((k+1)%3)*3
    const dx=f[b]-f[a],dz=f[b+2]-f[a+2]
    const ox=x-f[a],oz=z-f[a+2]
    if(dx*oz-dz*ox<0)inside=false
    const t=Math.max(0,Math.min(1,(ox*dx+oz*dz)/(dx*dx+dz*dz)))
    best=Math.min(best,(ox-dx*t)**2+(oz-dz*t)**2)
  }
  return inside?0:best
}

function scenery(api:string,no:number,tiles:Tiles,mesh:Mesh,roads:XYZ[]) {
  const traffic=drawing([...roads,faces(mesh.groups[0],kind=>kind===-3),...mesh.tramPlates.filter(g=>g.classes).map(g=>faces(g))])
  const modified=new Set<string>(),buildings=new Set<string>()
  const rows=mesh.footprints??[]
  let occupied=0,aprons=0,sectionCount=0
  const samples:(string|number)[][]=[]
  for(const row of rows){
    const [label,building,piece,low,top,outline]=row as [string,number,number,number,number,number[]]
    const area=buildingOverlap(outline,low,top,traffic)
    if(!area)continue
    modified.add(label)
    occupied+=area
    if(piece<0)aprons++
    else{
      buildings.add(label+','+building)
      sectionCount++
    }
    if(samples.length<12)samples.push([label,building,piece,rounded(area,3)])
  }
  const lots={pieces:rows.length,buildings:buildings.size,sectionCount,aprons,occupied:rounded(occupied,3),samples}
  let checked=0
  const adjusted:Record<string,number>={}
  for(const plant of plants(api,String(no),tiles)){
    checked++
    const {x,y,z,group,label,height}=plant
    const radius=Math.min(.71,Math.max(.22,.11+height*.041))
    for(const face of traffic.query(x-radius,z-radius,x+radius,z+radius)){
      if(y+height+.28<=traffic.lo[face*3+1]-.96 || y>=traffic.hi[face*3+1]+4.48)continue
      if(distanceSquared(traffic.faces,face,x,z)>=radius*radius)continue
      modified.add(label)
      adjusted[group]=(adjusted[group]??0)+1
      break
    }
  }
  return {scenery:{lots,trees:{checked,adjusted}},sceneryConflicts:modified.size}
}

export function verifyGeometry(api:string,no:number,tiles:Tiles,mesh:Mesh) {
  const independentDecks=independent(tiles,mesh.decks)
  const extras=[...independentDecks,...mesh.ramps.map(g=>faces(g))]
  const groups=[...mesh.groups.map(g=>faces(g)),...extras]
  const roads=[...mesh.groups.map(g=>faces(g,kind=>kind>=0)),...extras]
  const street=drawing(groups),motor=drawing(roads)
  const {checks,counts,maxima}=inspectLines(tiles,street)
  const walking=walkChecks(tiles,mesh)
  if(walking)checks.interruptions+=walking.missing+walking.steps+walking.sharp+walking.overlap+walking.objects
  let crossings=0,roadFaces=0,offset=0
  const layerIssues:Issue[]=[]
  for(const [level,part] of groups.entries()){
    roadFaces+=part.length/9
    if(offset){
      const overlap=hits(part,street,-5.13,5.13,offset)
      crossings+=overlap.count
      if(overlap.count)layerIssues.push([level,overlap.samples])
    }
    for(let i=0;i<part.length/9;i++)if(Math.abs(signedArea(part,i))>1e-8)offset++
  }
  const members=obstructions(mesh.members,street)
  const railway=obstructions(mesh.railwork,motor)
  const streetIssues=obstructions(mesh.streetside,motor)
  const edges:Issue[]=[]
  let wallFaces=0,wallPairs=0,wallConflicts=0,edgeConflicts=0,edgeFaces=0,outsideSurfaces=0
  // 侧墙投影可能是一条线，所以同时检查投影交片及三维车道净空。
  for(const name of ['sides','boundaries','tramPlates'] as const){
    for(const [index,part] of mesh[name].entries()){
      const wall=faces(part)
      if(name!=='tramPlates'){
        const overlap=hits(wall,name==='sides'?street:motor,.045,4.2)
        edgeConflicts+=overlap.count
        if(overlap.count)edges.push(['name' in part?String(part.name):index,overlap.samples])
        if(name==='sides')edgeFaces+=wall.length/9
        else outsideSurfaces+=wall.length/9
      }
      const result=checkWalls(wall,motor)
      wallFaces+=wall.length/9
      wallPairs+=result.tests
      wallConflicts+=result.hits.length
      if(result.hits.length){
        const [source,target,...limits]=result.hits[0]
        edges.push([name,index,source,target,limits])
      }
    }
  }
  edgeConflicts+=wallConflicts
  const trams=tramClearance(tiles,mesh,motor)
  if(trams){
    crossings+=trams.hits
    checks.interruptions+=trams.steps+trams.missing+trams.sharp
  }
  const report={...checks,walking:walking??{},roadFaces,layers:groups.length,crossings,layerIssues,edgeFaces,
    wallFaces,wallPairs,wallConflicts,edgeConflicts,edges:edges.slice(0,5),objects:mesh.members.length,
    intrusions:members.length,members:members.slice(0,10),railObjects:mesh.railwork.length,railConflicts:railway.length,
    railway:railway.slice(0,12),outsideSurfaces,streetObjects:mesh.streetside.length,streetConflicts:streetIssues.length,
    streetIssues:streetIssues.slice(0,12),trams:trams??{},...scenery(api,no,tiles,mesh,roads)}
  return {report,counts,maxima,walking,trams}
}
