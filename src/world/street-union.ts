import {cross,type Location} from './terrain-grid'

export interface StreetVertex extends Location {
  across:number
  along:number
  junction:number
  coverage?:number
}

export interface StreetPaint {
  half:number
  rank:number
  lanes:number
  priority?:number
}

interface Plot {
  outline:StreetVertex[]
  paint:StreetPaint
  priority:number
  left:number
  right:number
  top:number
  bottom:number
  visit:number
}

// 面积小于十分之一平方毫米的尖角无法在公里尺度的 Float32 地块中组成稳定三角面。
const epsilon=1.e-7

/** 曲线内缘可能短于原始地图的节点间距。退回四角的凸包，不画翻转的三角形。 */
export function streetHull(vertices:StreetVertex[]){
  const points=vertices.slice().sort((a,b)=>a.x-b.x || a.z-b.z)
  const hull:StreetVertex[]=[]
  function append(item:StreetVertex,base:number){
    while(hull.length>base+1 && cross(hull[hull.length-2],hull[hull.length-1],item)<=epsilon)hull.pop()
    hull.push(item)
  }
  for(const p of points)append(p,0)
  const start=hull.length-1
  for(let i=points.length-2;i>=0;i--)append(points[i],start)
  hull.pop()
  return hull
}

function separated(a:StreetVertex[],b:StreetVertex[]){
  let prev=a[a.length-1]
  for(const point of a){
    let inside=false
    for(const test of b){
      if(cross(prev,point,test)>epsilon){
        inside=true
        break
      }
    }
    if(!inside)return true
    prev=point
  }
  return false
}

function usable(vertices:StreetVertex[]){
  if(vertices.length<3)return false
  let area=0
  for(let i=2;i<vertices.length;i++)area+=cross(vertices[0],vertices[i-1],vertices[i])
  return area>epsilon
}

function push(polygon:StreetVertex[],p:StreetVertex){
  const last=polygon.at(-1)
  if(!last || Math.abs(last.x-p.x)+Math.abs(last.z-p.z)>1.e-9)polygon.push(p)
}

function close(polygon:StreetVertex[]){
  if(polygon.length<2)return
  const p=polygon[0],q=polygon[polygon.length-1]
  if(Math.abs(p.x-q.x)+Math.abs(p.z-q.z)<1.e-9)polygon.pop()
}

/** 两个凸多边形相减。每条边只留外侧，新交点的纹理坐标仍沿旧车道内插。 */
export function cutStreet(input:StreetVertex[],blocker:StreetVertex[],output:StreetVertex[][]){
  if(separated(input,blocker) || separated(blocker,input)){
    output.push(input)
    return false
  }
  let remaining=input
  let a=blocker[blocker.length-1]
  for(const b of blocker){
    const outside:StreetVertex[]=[],inside:StreetVertex[]=[]
    let previous=remaining[remaining.length-1]
    let from=cross(a,b,previous)
    for(const p of remaining){
      const to=cross(a,b,p)
      if((from<0)!==(to<0)){
        const t=from/(from-to)
        const point={
          x:previous.x+(p.x-previous.x)*t,z:previous.z+(p.z-previous.z)*t,
          across:previous.across+(p.across-previous.across)*t,
          along:previous.along+(p.along-previous.along)*t,
          junction:previous.junction+(p.junction-previous.junction)*t,
          coverage:(previous.coverage??1)*(1-t)+(p.coverage??1)*t,
        }
        push(outside,point)
        push(inside,point)
      }
      push(to<0?outside:inside,p)
      previous=p
      from=to
    }
    close(outside)
    close(inside)
    if(usable(outside))output.push(outside)
    if(!usable(inside))break
    remaining=inside
    a=b
  }
  return true
}

/** 在站区自己的坐标中统一铺装。路口只留一层，桥面不进入平面裁切索引。 */
export class StreetUnion {
  private plots:Plot[]=[]
  private index=new Map<number,Plot[]>()
  clips=0
  contained=0

  add(points:StreetVertex[],paint:StreetPaint,shoulder=false){
    const outline=streetHull(points)
    if(!usable(outline))return
    const priority=paint.priority??((shoulder?0:100)+(paint.rank>=0?40:0)+paint.half)
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity
    for(const p of outline){
      left=Math.min(left,p.x)
      right=Math.max(right,p.x)
      top=Math.min(top,p.z)
      bottom=Math.max(bottom,p.z)
    }
    this.plots.push({outline,paint,priority,left,right,top,bottom,visit:0})
  }

  draw(emit:(part:StreetVertex[],paint:StreetPaint)=>void){
    this.plots.sort((a,b)=>b.priority-a.priority)
    let stamp=0
    for(const current of this.plots){
      const {left,right,top,bottom,paint,outline}=current
      let pieces=[outline]
      stamp++
      for(let x=Math.floor(left/20);x<=Math.floor(right/20);x++){
        for(let z=Math.floor(top/20);z<=Math.floor(bottom/20);z++){
          const cell=x*4096+z
          let bucket=this.index.get(cell)
          if(!bucket)this.index.set(cell,bucket=[])
          for(const prior of bucket){
            if(prior.visit===stamp || !pieces.length)continue
            prior.visit=stamp
            if(prior.left>=right || prior.right<=left || prior.top>=bottom || prior.bottom<=top)continue
            const next:StreetVertex[][]=[]
            for(const patch of pieces){
              if(cutStreet(patch,prior.outline,next))this.clips++
            }
            pieces=next
          }
          bucket.push(current)
        }
      }
      if(!pieces.length)this.contained++
      for(const patch of pieces)emit(patch,paint)
    }
  }
}
