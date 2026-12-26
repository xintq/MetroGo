/** 离线场地与洞口的平面运算。平面采用 X、Z，网格采用 XYZ。 */
import type { Pair, Ring, MultiPolygon } from 'polygon-clipping'
import { FaceIndex, signedArea, type XYZ } from './faces'
import type { StreetGround } from '../../../src/world/street-grounds'

export type GroundPatch = StreetGround | NonNullable<StreetGround['walks']>[number]
export type Box=[number,number,number,number]

export function bounds(points:Ring,margin=0):Box {
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity
  for(const [x,z] of points){
    left=Math.min(left,x)
    top=Math.min(top,z)
    right=Math.max(right,x)
    bottom=Math.max(bottom,z)
  }
  return [left-margin,top-margin,right+margin,bottom+margin]
}

export function triangle(f:XYZ,i:number):Ring {
  const j=i*9
  return [[f[j],f[j+2]],[f[j+3],f[j+5]],[f[j+6],f[j+8]]]
}

export function candidates(index:FaceIndex,faces:XYZ,i:number,margin=0) {
  const p=i*9
  return index.query(
    Math.min(faces[p],faces[p+3],faces[p+6])-margin,
    Math.min(faces[p+2],faces[p+5],faces[p+8])-margin,
    Math.max(faces[p],faces[p+3],faces[p+6])+margin,
    Math.max(faces[p+2],faces[p+5],faces[p+8])+margin,
  )
}

export function polygonArea(regions:MultiPolygon) {
  let area=0
  for(const polygon of regions)for(const [i,ring] of polygon.entries()){
    const [x,z]=ring[0]
    let sum=0
    for(let k=2;k<ring.length;k++){
      const a=ring[k-1],b=ring[k]
      sum+=(a[0]-x)*(b[1]-z)-(b[0]-x)*(a[1]-z)
    }
    area+=(i===0?1:-1)*Math.abs(sum)*.5
  }
  return area
}

function distance(x:number,z:number,u:number,v:number,a:number,b:number) {
  const dx=a-u,dz=b-v
  const factor=Math.min(1,Math.max(0,((x-u)*dx+(z-v)*dz)/(dx*dx+dz*dz||1)))
  return Math.hypot(x-u-factor*dx,z-v-factor*dz)
}

/** 见于不规则楼基、泊位和圆形树池，点落在多边形内或边上时返回零。 */
export function distanceToRing([x,z]:Pair,ring:Ring) {
  let odd=false,dist=Infinity
  for(let i=0,k=ring.length-1;i<ring.length;k=i++){
    const [u,v]=ring[k],[a,b]=ring[i]
    if((v>z)!==(b>z) && x<(a-u)*(z-v)/(b-v)+u)odd=!odd
    dist=Math.min(dist,distance(x,z,u,v,a,b))
  }
  return odd?0:dist
}

export function nearRings(first:Ring,second:Ring,margin=0) {
  if(first.some(p=>distanceToRing(p,second)<=margin) || second.some(p=>distanceToRing(p,first)<=margin))return true
  // 互相穿过的细长多边形可能没有顶点落在对方的内部。
  for(let i=0;i<first.length;i++){
    const a=first[i],b=first[(i+1)%first.length]
    for(let j=0;j<second.length;j++){
      const c=second[j],d=second[(j+1)%second.length]
      const x=b[0]-a[0],z=b[1]-a[1],u=d[0]-c[0],v=d[1]-c[1]
      const det=x*v-z*u
      if(!det)continue
      const t=((c[0]-a[0])*v-(c[1]-a[1])*u)/det
      const s=((c[0]-a[0])*z-(c[1]-a[1])*x)/det
      if(t>=0 && t<=1 && s>=0 && s<=1)return true
    }
  }
  return false
}

export function patchGeometry(patch:GroundPatch) {
  if(!patch.vertices.length || patch.vertices.length%3 || !patch.faces.length || patch.faces.length%3)throw new Error('场地顶点或索引数量无效')
  const vertices=new Float32Array(patch.vertices.length)
  const seen=new Set<string>()
  for(let i=0;i<vertices.length;i+=3){
    vertices[i]=patch.vertices[i]/256
    vertices[i+1]=patch.vertices[i+1]*.001+.032
    vertices[i+2]=patch.vertices[i+2]/256
    seen.add(vertices[i]+','+vertices[i+2])
  }
  if(seen.size!==vertices.length/3)throw new Error('场地包含重复边界')
  const faces=new Float32Array(patch.faces.length*3)
  for(const [i,index] of patch.faces.entries()){
    if(!Number.isInteger(index) || index<0 || index*3>=vertices.length)throw new Error('场地顶点索引无效')
    for(let k=0;k<3;k++)faces[i*3+k]=vertices[index*3+k]
  }
  for(let i=0;i<faces.length/9;i++){
    if(!(signedArea(faces,i)<=-1e-8))throw new Error('场地三角面退化或翻面')
  }
  return {vertices,faces}
}
