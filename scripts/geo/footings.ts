import { ShapeUtils,Vector2 } from 'three'
import { intersectTerrain } from './terrain-intersection.ts'
import type { Location } from '../../src/world/terrain-grid.ts'

type Terrain=ReturnType<typeof intersectTerrain>
export interface Plot {
  points:Location[]
  min:number
  max:number
  area:number
  coverage:number
  contacts:number
  adjusted:boolean
  rise:Location
}

export function asPoints(row:number[]) {
  const points:Location[]=[]
  for(let i=2;i<row.length;i+=2)points.push({x:row[i],z:row[i+1]})
  return points
}

/** 对整个轮廓做凹多边形三角化。极值可能落在边中间、房屋内部或另一个地形块。 */
export function measurePlot(points:Location[],overlap:Terrain):Plot {
  const contour=points.map(p=>new Vector2(p.x,p.z))
  const area=Math.abs(ShapeUtils.area(contour))
  const faces=ShapeUtils.triangulateShape(contour,[])
  let min=Infinity,max=-Infinity,coverage=0,contacts=0
  let lowX=0,lowZ=0,highX=0,highZ=0,adjusted=false
  for(const [a,b,c] of faces){
    coverage+=overlap([points[a],points[b],points[c]],p=>{
      if(p.y<min){
        min=p.y
        lowX=p.x
        lowZ=p.z
      }
      if(p.y>max){
        max=p.y
        highX=p.x
        highZ=p.z
      }
      if(!adjusted && (p.corners[0].adjusted || p.corners[1].adjusted || p.corners[2].adjusted))adjusted=true
      contacts++
    })
  }
  return {points,min,max,area,contacts,coverage,adjusted,rise:{x:highX-lowX,z:highZ-lowZ}}
}

function partition(points:Location[],distances:number[],cut:number,opening:number){
  const first:Location[]=[],second:Location[]=[],crossings:Location[]=[]
  for(let i=0;i<points.length;i++){
    const a=points[i],j=(i+1)%points.length,b=points[j]
    const from=distances[i]-cut,to=distances[j]-cut
    if(Math.abs(from)<.24)return
    if(from<0)first.push(a)
    else second.push(a)
    if((from<0)===(to<0))continue
    const t=from/(from-to)
    const p={x:a.x+(b.x-a.x)*t,z:a.z+(b.z-a.z)*t}
    crossings.push(p)
    first.push(p)
    second.push(p)
  }
  if(!crossings.length || crossings.length%2 || crossings.length>10)return
  // 沿分割线把进入与离开轮廓的交点一一配对。U 形楼的天井不会被填上。
  const [a,b]=crossings
  if(Math.abs(a.x-b.x)>Math.abs(a.z-b.z))crossings.sort((p,q)=>p.x-q.x)
  else crossings.sort((p,q)=>p.z-q.z)
  const links=new Map<Location,Location>()
  for(let i=0;i<crossings.length;i+=2){
    const from=crossings[i],to=crossings[i+1]
    if(Math.hypot(from.x-to.x,from.z-to.z)<opening)return
    links.set(from,to)
    links.set(to,from)
  }
  if(links.size===2)return [first,second]
  const result:Location[][]=[]
  for(const side of [first,second]){
    const next=new Map<Location,Location>()
    for(let i=0;i<side.length;i++){
      const here=side[i],after=side[(i+1)%side.length]
      const join=links.get(here)
      next.set(here,join && links.has(after)?join:after)
    }
    while(next.size){
      const start=next.keys().next().value!
      const piece:Location[]=[]
      let current=start
      do {
        piece.push(current)
        const after=next.get(current)
        if(!after)return
        next.delete(current)
        current=after
      } while(current!==start)
      if(piece.length<3)return
      result.push(piece)
    }
  }
  return result
}

/** 保留原建筑占地。坡度大时沿主墙正交方向寻找合适的错层接缝。 */
export function makeTerraces(plot:Plot,height:number,overlap:Terrain,depth=0,oblique=false,highBankAt=7.5):Plot[] {
  const spread=plot.max-plot.min
  const steep=(plot.adjusted || oblique) && spread>5.1
  const highBank=steep && spread>highBankAt
  const threshold=steep?5.1:Math.max(3.25,Math.min(6.4,height*.52))
  const minimumArea=highBank?28:steep?80:179
  if(depth>=(highBank?7:steep?6:4) || spread<threshold || plot.area<minimumArea)return [plot]
  const {points}=plot
  let length=0,dx=0,dz=0
  for(let i=0;i<points.length;i++){
    const p=points[i],q=points[(i+1)%points.length]
    const span=Math.hypot(q.x-p.x,q.z-p.z)
    if(span>length) {
      length=span
      dx=(q.x-p.x)/length
      dz=(q.z-p.z)/length
    }
  }
  let best:Plot[]|undefined
  let score=spread*(steep?.947:.865)
  const cuts=[[dx,dz],[-dz,dx]]
  // 急坡上的窄楼可能与等高线斜交。允许沿实际最高点和最低点方向错层，保留原始外轮廓。
  const run=Math.hypot(plot.rise.x,plot.rise.z)
  if(steep && run>5)cuts.push([plot.rise.x/run,plot.rise.z/run])
  // 沿山横跨多个台阶的窄楼，在低侧墙脚超过两层楼时允许拆到一个开间。
  const room=highBank?2.45:steep?4.3:6.8
  if(highBank && oblique){
    // 陡坡可能只穿过转角。沿多个方向试切，并按整栋墙脚高差选择分界。
    for(let i=1;i<24;i++){
      if(i===12)continue
      const angle=Math.PI*i/24
      const a=Math.cos(angle),b=Math.sin(angle)
      cuts.push([dx*a-dz*b,dx*b+dz*a])
    }
  }
  const ratios=[.5,.4,.6,.31,.69,.235,.765,.455,.545]
  if(highBank)ratios.push(.16,.84,.105,.895,.275,.725,.35,.65)
  for(const [u,v] of cuts){
    const distances=points.map(p=>u*p.x+v*p.z)
    const start=Math.min(...distances),width=Math.max(...distances)-start
    if(width<(steep?room*2:14))continue
    for(const ratio of ratios){
      if(width*Math.min(ratio,1-ratio)<room)continue
      const rings=partition(points,distances,start+width*ratio,highBank?2.25:3.1)
      if(!rings)continue
      const parts=rings.map(p=>measurePlot(p,overlap))
      const smallest=highBank?Math.min(44,Math.max(12,plot.area*.03)):
        steep?Math.min(68,Math.max(32,plot.area*.055)):Math.min(132,Math.max(44,plot.area*.086))
      if(parts.some(p=>p.area<smallest || Math.abs(p.coverage-p.area)>.001))continue
      if(Math.abs(plot.area-parts.reduce((sum,p)=>sum+p.area,0))>.001)continue
      const floors=parts.map(p=>p.max)
      if(Math.max(...floors)-Math.min(...floors)<(highBank?.46:1.28))continue
      const mean=parts.reduce((sum,p)=>sum+(p.max-p.min)*p.area,0)/plot.area
      const worst=Math.max(...parts.map(p=>p.max-p.min))
      const averageWeight=highBank && oblique?.21:steep?.42:.64
      let cost=averageWeight*mean+(1-averageWeight)*worst+.31*Math.abs(.5-ratio)+.14*(parts.length-2)
      if(highBank){
        // 过窄的长条会继续横跨陡坡。相近方案优先保留沿长边分段的完整开间。
        let elongation=0
        for(const piece of parts){
          const ring=piece.points
          const perimeter=ring.reduce((sum,p,i)=>{
            const q=ring[(i+1)%ring.length]
            return sum+Math.hypot(q.x-p.x,q.z-p.z)
          },0)
          elongation=Math.max(elongation,perimeter*perimeter/(16*piece.area))
        }
        cost+=Math.min(.78,Math.max(0,elongation-1.6)*.14)
      }
      if(cost>=score)continue
      score=cost
      best=parts
    }
  }
  if(!best)return [plot]
  return best.flatMap(p=>makeTerraces(p,height,overlap,depth+1,oblique,highBankAt))
}

export const rangeCm=(p:Plot)=>[Math.floor(p.min*100),Math.ceil(p.max*100)]
