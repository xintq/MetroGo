/** 按各自路床复算站区道路的中心、左右轮迹、接缝以及纵横坡。 */
import { Vector2 } from 'three'
import { stationLevels } from '../../../src/world/station-roads'
import { groundAt, type GeoTile } from '../../../src/world/street-projection'
import { gridElevation } from '../../../src/world/terrain-grid'
import type { FaceIndex } from './faces'
import { segment } from './continuity'

type Tiles=Record<string,GeoTile>
type Mark=[string,number,number,number,boolean]
type Steep=[number,number,string,number,number]
interface Joint { degree:number; min:number; max:number }

export const rounded=(n:number,digits=6)=>Number(n.toFixed(digits))

export function levelHeight(tiles:GeoTile[],x:number,z:number){
  for(const tile of tiles) {
    const y=groundAt(tile,x,z)
    if(y!==undefined)return y
  }
  return NaN
}

// 只允许在渐隐区外取最近的边缘高度，近景缺图必须报错。
function edgeHeight(tiles:GeoTile[],x:number,z:number) {
  const height=levelHeight(tiles,x,z)
  if(Number.isFinite(height))return height
  if(Math.hypot(x,z)<=570)throw new Error('站区近景缺少实测路床 '+[x,z])
  const uv=new Vector2()
  let minimum=Infinity
  let estimate=NaN
  for(const tile of tiles){
    groundAt(tile,x,z,uv)
    const {c}=tile
    const u=Math.min(1,Math.max(0,uv.x)),v=Math.min(1,Math.max(0,1-uv.y))
    const dx=(c[0]+u*(c[2]-c[0]))*(1-v)+(c[4]+u*(c[6]-c[4]))*v-x
    const dz=(c[1]+u*(c[3]-c[1]))*(1-v)+(c[5]+u*(c[7]-c[5]))*v-z
    const distance=dx*dx+dz*dz
    if(distance<minimum){
      minimum=distance
      estimate=gridElevation(tile,u,v)
    }
  }
  return estimate
}

/** 裁掉地图边界以外的纵向里程。使用各四边形的并集，不能用包围盒拼接内部缺口。 */
function crop(tiles:GeoTile[],x:number,z:number,u:number,v:number) {
  const dx=u-x,dz=v-z
  const length=Math.hypot(dx,dz)
  const nearest=Math.max(0,Math.min(1,-(x*dx+z*dz)/(length*length)))
  if(Math.hypot(x+dx*nearest,z+dz*nearest)<570)throw new Error('站区近景轮迹越界 '+[x,z,u,v])
  const spans:[number,number][]=[]
  for(const {c} of tiles){
    let start=0,end=1
    for(const [a,b] of [[0,2],[2,6],[6,4],[4,0]]){
      const vx=c[b]-c[a],vz=c[b+1]-c[a+1]
      const left=vx*(z-c[a+1])-vz*(x-c[a])
      const right=vx*(v-c[a+1])-vz*(u-c[a])
      if(left<0 && right<0){end=-1;break}
      if(left<0)start=Math.max(start,left/(left-right))
      if(right<0)end=Math.min(end,left/(left-right))
    }
    if(end>start)spans.push([start,end])
  }
  if(!spans.length)return
  spans.sort((a,b)=>a[0]-b[0])
  const start=spans[0][0]
  let end=spans[0][1]
  for(const [a,b] of spans){
    if(a>end+1e-8)throw new Error('轮迹越过站区内部缺口 '+[x,z,u,v])
    end=Math.max(end,b)
  }
  const inset=(end-start)*1e-6
  return {x:x+(start+inset)*dx,z:z+(start+inset)*dz,u:x+(end-inset)*dx,v:z+(end-inset)*dz,
    missing:length*(1-(end-start))}
}

export function inspectLines(tiles:Tiles,pavement:FaceIndex){
  const layers=stationLevels(tiles)
  const beds=layers.map(layer=>Object.values(layer.tiles).reverse())
  const joints=new Map<string,Joint>()
  const counts={sampledSegments:0,observations:0,gradeOver20:0,crossfallOver20:0}
  const partial:Mark[]=[]
  const faults:(string|number)[][]=[]
  const steep=new Map<string,Steep[]>()
  let grade=0,crossfall=0
  let maximumGap=0,maximumStep=0,surfacePeak=0,steepSections=0,lines=0,intervals=0
  function contact(x:number,z:number,h:number){
    if(!Number.isFinite(h))return
    const id=x+','+z
    const joint=joints.get(id)
    if(joint){
      joint.degree++
      joint.min=Math.min(joint.min,h)
      joint.max=Math.max(joint.max,h)
    }else joints.set(id,{degree:1,min:h,max:h})
  }
  for(const [key,tile] of Object.entries(tiles)){
    const skip=new Set(tile.stationDeckLinks)
    for(const deck of tile.stationDecks??[]){
      if(!layers.some(layer=>layer.plan?.rows?.[key]?.includes(deck.rows[0])))for(const row of deck.rows)skip.add(row)
    }
    const owner=layers[0].owner?.get(key)
    for(const [i,[original,x,,z,u,,v,lanes]] of tile.r.entries()){
      if(!lanes || skip.has(i))continue
      const length=Math.hypot(u-x,v-z)
      if(length<.1)continue
      const level=owner?.[i]??0
      const view=beds[level]
      const width=layers[level].plan?.widths?.[key]?.[i]??original
      const nx=-(v-z)*width/length,nz=(u-x)*width/length
      // 每一段九个断面，中心线量纵坡，两肩量横坡。
      let previous=0,along=0,across=0
      for(let j=0;j<=8;j++){
        const a=x+(u-x)*(j/8),b=z+(v-z)*(j/8)
        const center=edgeHeight(view,a,b)
        if(j)along=Math.max(along,Math.abs(center-previous)*8/length)
        previous=center
        const first=edgeHeight(view,a-nx*.5,b-nz*.5)
        const second=edgeHeight(view,a+nx*.5,b+nz*.5)
        across=Math.max(across,Math.abs(first-second)/width)
      }
      counts.sampledSegments++
      counts.observations+=27
      if(along>.20)counts.gradeOver20++
      if(across>.20)counts.crossfallOver20++
      grade=Math.max(grade,along)
      crossfall=Math.max(crossfall,across)
      for(const lateral of [0,.28,-.28]){
        let a=x+lateral*nx,b=z+lateral*nz,c=u+lateral*nx,d=v+lateral*nz
        let first=levelHeight(view,a,b),last=levelHeight(view,c,d)
        if(!Number.isFinite(first+last)){
          const span=crop(view,a,b,c,d)
          if(!span){
            partial.push([key,i,lateral,rounded(length),false])
            continue
          }
          if(span.missing>1e-6)partial.push([key,i,lateral,rounded(span.missing),true])
          a=span.x;b=span.z;c=span.u;d=span.v
          first=levelHeight(view,a,b)
          last=levelHeight(view,c,d)
          if(!Number.isFinite(first+last))throw new Error('边界测点仍在站区外')
        }
        const check=segment(pavement,a,first+.12,b,c,last+.12,d)
        intervals+=check.pieces
        lines++
        maximumGap=Math.max(maximumGap,check.gap)
        maximumStep=Math.max(maximumStep,check.step)
        surfacePeak=Math.max(surfacePeak,check.grade)
        if(lateral===0){
          contact(a,b,check.first)
          contact(c,d,check.last)
        }
        if(check.grade>.20){
          steepSections++
          const group=level+','+lateral
          const entries=steep.get(group)??[]
          entries.push([rounded(check.grade),level,key,i,lateral])
          steep.set(group,entries)
        }
        if(check.gap>.006 || check.step>.016){
          faults.push([level,key,i,lateral,rounded(check.gap),rounded(check.step),...[a,b,c,d].map(n=>rounded(n,2))])
        }
      }
    }
  }
  let roadJoints=0,maximumJointStep=0
  for(const [key,{degree,min,max}] of joints){
    if(degree<=1)continue
    roadJoints++
    maximumJointStep=Math.max(maximumJointStep,max-min)
    if(max-min>.016)faults.push(['公共路口',...key.split(',').map(Number),rounded(max-min)])
  }
  const order=(a:Steep,b:Steep)=>b[0]-a[0]
  const steepSamples=Array.from(steep.values()).flatMap(entries=>entries.sort(order).slice(0,3)).sort(order).slice(0,6)
  return {
    checks:{lines,intervals,roadJoints,maximumJointStep:rounded(maximumJointStep),maximumGap:rounded(maximumGap),
      maximumStep:rounded(maximumStep),surfacePeak:rounded(surfacePeak),steepSections,steepSamples,
      endsAtMapBorder:partial,interruptions:faults.length,samples:faults.slice(0,15)},
    counts,maxima:{grade:rounded(grade),crossfall:rounded(crossfall)},
  }
}
