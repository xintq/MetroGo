/** 按毫米和上传精度还原洞口、路堤和岸坡。垂直投影的面另外按边段检测净空。 */
import type { Pair, Ring } from 'polygon-clipping'
import { expandRoadBanks, type StreetPlan } from '../../../src/world/road-plan'
import { compare, FaceIndex, signedArea } from './faces'
import { candidates, polygonArea } from './site-geometry'
import { supportMatrices } from './audit-sites'

export function portalMesh(plan:StreetPlan) {
  const sites=Object.entries(plan.sites??{})
  const points:Pair[]=[],boxes:number[]=[],walls:number[]=[]
  let tiles=0,soil=0,wallCount=0,casing=0,piers=0
  for(const [,site] of sites){
    const ground=site.portalGround
    if(!ground)continue
    tiles++
    soil+=ground.soil.length/3
    for(const rows of ground.verges??[])soil+=8*(rows.length/10-1)
    wallCount+=ground.walls.length/3
    casing+=ground.casing.length/3
  }
  const bank=new Float64Array(9*(soil+wallCount+casing))
  let cursor=0
  for(const [tile,site] of sites){
    const raw=site.portalGround
    if(!raw)continue
    if(raw.xyz.length%6 || (!raw.xyz.length && !raw.verges?.length) || !raw.xyz.every(Number.isFinite)){
      throw new Error(tile+' 洞口顶点无效')
    }
    for(let i=4;i<raw.xyz.length;i+=6)if(raw.xyz[i]<0 || raw.xyz[i]>100)throw new Error(tile+' 洞口植被权重越界')
    for(const row of raw.verges??[])if(!row.every(Number.isInteger))throw new Error(tile+' 路堤断面无效')
    const data=expandRoadBanks(raw)
    const coords=new Float32Array(data.xyz.length/2)
    for(let i=0;i<coords.length;i+=3)for(let k=0;k<3;k++)coords[i+k]=data.xyz[2*i+k]*.001
    for(const name of ['soil','walls','casing','plants'] as const){
      const ids=data[name]
      if(name!=='plants' && ids.length%3)throw new Error(tile+' '+name+' 面索引不完整')
      for(let i=0;i<ids.length;i++){
        const vertex=ids[i]*3
        if(!Number.isInteger(ids[i]) || vertex<0 || vertex>=coords.length)throw new Error(tile+' '+name+' 的顶点索引无效')
        if(name==='plants'){
          points.push([coords[vertex],coords[vertex+2]])
          continue
        }
        bank[cursor++]=coords[vertex]
        bank[cursor++]=coords[vertex+1]
        bank[cursor++]=coords[vertex+2]
        if(i%3!==2)continue
        const area=signedArea(bank,cursor/9-1)
        if(name==='soil' && i>=raw.soil.length && area>=-1e-7)throw new Error(tile+' 路堤面反向或退化')
        if(Math.abs(area)<=1e-7){
          cursor-=9
          for(let k=0;k<9;k++)walls.push(bank[cursor+k])
        }
      }
    }
    for(const box of data.supports??[]){
      if(box.length!==8 || !box.every(Number.isFinite) || !(box[4]>0 && box[5]>0 && box[6]>0) ||
         ![0,1,2].includes(box[7]))throw new Error(tile+' 跨路支座尺寸或样式无效')
      boxes.push(...box)
      if(!box[7])piers++
    }
  }
  return {
    bank:new FaceIndex(bank.subarray(0,cursor)),points,walls,columns:supportMatrices(boxes),
    counts:{tiles,soil,walls:wallCount,casing,plants:points.length,supports:boxes.length/8,piers},
  }
}

/** 中坝江滩必须是一个无孔、无重面且共边闭合的连通域。用有向边消去内部共边。 */
export function rockMesh(plan:StreetPlan) {
  const vertices=new Map<string,number>(),points:Ring=[],heights:number[]=[],faces:number[]=[],ids:number[]=[]
  let tiles=0
  for(const [key,site] of Object.entries(plan.sites??{})){
    const ground=site.portalGround
    if(!ground?.riprap)continue
    const [first,count]=ground.riprap
    if(first<0 || first%3 || count<=0 || count%3 || first+count>ground.walls.length)throw new Error(key+' 江滩块石的索引范围无效')
    tiles++
    for(const index of ground.walls.slice(first,first+count)){
      const x=Math.fround(ground.xyz[index*6]*.001)
      const y=Math.fround(ground.xyz[index*6+1]*.001)
      const z=Math.fround(ground.xyz[index*6+2]*.001)
      const label=x+','+z
      let i=vertices.get(label)
      if(i===undefined){
        i=vertices.size
        vertices.set(label,i)
        points.push([x,z])
        heights.push(y)
      }else if(heights[i]!==y)throw new Error('江滩坡面接缝存在高差')
      ids.push(i)
      faces.push(x,y,z)
    }
  }
  if(!tiles)throw new Error('江滩接岸处缺少块石坡')
  const mesh=new FaceIndex(faces)
  const n=vertices.size
  const edges=new Set<number>()
  let sum=0
  for(let i=0;i<mesh.count;i++){
    const area=-signedArea(faces,i)
    if(!(area>1e-7))throw new Error('江滩地块存在退化或反向坡面')
    sum+=area/2
    for(let k=0;k<3;k++){
      const a=ids[3*i+k],b=ids[3*i+(k+1)%3]
      if(edges.has(a*n+b))throw new Error('江滩接坡三角形重边')
      edges.add(a*n+b)
    }
    for(const j of candidates(mesh,faces,i)){
      if(j<i && compare(faces,i,mesh.faces,j).area>0)throw new Error('江滩接坡三角形重叠')
    }
  }
  const exterior=new Map<number,number>()
  for(const key of edges){
    const a=Math.floor(key/n),b=key%n
    if(edges.has(b*n+a))continue
    if(exterior.has(a))throw new Error('江滩坡面未共边')
    exterior.set(a,b)
  }
  const start=exterior.keys().next().value
  if(start===undefined)throw new Error('江滩接坡缺少外边界')
  const ring:Ring=[]
  let current=start
  do{
    const next=exterior.get(current)
    if(next===undefined)throw new Error('江滩接坡边界断开')
    exterior.delete(current)
    ring.push(points[current])
    current=next
  }while(current!==start)
  if(exterior.size)throw new Error('江滩两岸和路堤没有接成完整的坡面')
  const area=polygonArea([[ring]])
  const error=Math.abs(area-sum)
  if(error>.0001)throw new Error('江滩接坡的投影面积不一致')
  return {
    tiles,triangles:mesh.count,vertices:n,area:Number(area.toFixed(3)),duplicateArea:Number(error.toFixed(7)),
    minY:Number(Math.min(...heights).toFixed(3)),maxY:Number(Math.max(...heights).toFixed(3)),
  }
}

/** 同一股道、相邻里程不足三米的断面才相连。两次采样复用同一投影和面顺序。 */
export function archFaces(tube:Float64Array,near=false,invert?:number) {
  if(tube.length%8)throw new Error('隧道横断面不完整')
  const result=new Float64Array(tube.length/8*44*9)
  const rows=[new Float64Array(69),new Float64Array(69)]
  const lateral=Array.from({length:23},(_,i)=>3.08*Math.sin((i-11)*Math.PI/22))
  const height=lateral.map((_,i)=>invert??2.86+3.076*Math.cos((i-11)*Math.PI/22))
  let last=-1,used=0,n=0
  for(let i=0;i<tube.length;i+=8){
    if(near && tube[i+4]>282)continue
    const current=rows[n%2],prior=rows[(n+1)%2]
    n++
    for(let p=0;p<23;p++){
      current[p*3]=tube[i]+tube[i+6]*lateral[p]
      current[p*3+1]=tube[i+1]+height[p]
      current[p*3+2]=tube[i+2]+tube[i+7]*lateral[p]
    }
    const gap=last<0?0:tube[i+3]-tube[last+3]
    if(gap>0 && gap<3 && tube[i+5]===tube[last+5]){
      for(let j=0;j<66;j+=3){
        for(const second of [false,true]){
          for(let k=0;k<3;k++){
            result[used+k]=prior[j+k+(second?3:0)]
            result[used+3+k]=current[j+k]
            result[used+6+k]=(second?current:prior)[j+3+k]
          }
          if(Math.abs(signedArea(result,used/9))>1e-8)used+=9
        }
      }
    }
    last=i
  }
  return result.subarray(0,used)
}
