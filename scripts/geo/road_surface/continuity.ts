/** 按路面三角形的实际覆盖区间核查中心线、轮迹、步道和嵌轨。 */
import type { FaceIndex } from './faces'

export interface Interval {
  start:number
  end:number
  enter:number
  leave:number
}

export interface SegmentCheck {
  first:number
  last:number
  gap:number
  step:number
  grade:number
  pieces:number
}

function byStart(a:Interval,b:Interval) {
  return a.start-b.start
}

/** 在同一条线上求每段铺装的入口、出口和极端坡度。另一层桥面不能补齐当前层的空洞。 */
export function intervals(paving:FaceIndex,x0:number,y0:number,z0:number,x1:number,y1:number,z1:number) {
  const {faces}=paving
  const parts:Interval[]=[]
  const ids=paving.query(Math.min(x0,x1),Math.min(z0,z1),Math.max(x0,x1),Math.max(z0,z1))
  candidates:for(const id of ids){
    const i=id*9
    const x=faces[i],y=faces[i+1],z=faces[i+2]
    const dx=faces[i+3]-x,dy=faces[i+4]-y,dz=faces[i+5]-z
    const ux=faces[i+6]-x,uy=faces[i+7]-y,uz=faces[i+8]-z
    const det=dx*uz-dz*ux
    if(Math.abs(det)<1e-10)continue
    const s=((x0-x)*uz-(z0-z)*ux)/det
    const t=((z0-z)*dx-(x0-x)*dz)/det
    const u=((x1-x)*uz-(z1-z)*ux)/det
    const v=((z1-z)*dx-(x1-x)*dz)/det
    const first=y+dy*s+uy*t,last=y+dy*u+uy*v
    // 前三项为重心坐标，另两项要求铺装在轨迹标高上下 2.52 米以内。
    let start=0,end=1
    for(let k=0;k<5;k++){
      let left:number,right:number
      switch(k){
        case 0:left=s;right=u;break
        case 1:left=t;right=v;break
        case 2:left=1-s-t;right=1-u-v;break
        case 3:left=2.52+first-y0;right=2.52+last-y1;break
        default:left=2.52-first+y0;right=2.52-last+y1
      }
      if(left< -1e-9){
        if(right< -1e-9)continue candidates
        start=Math.max(start,left/(left-right))
      }else if(right< -1e-9)end=Math.min(end,left/(left-right))
      if(end-start<=1e-9)continue candidates
    }
    parts.push({start,end,enter:first+start*(last-first),leave:first+end*(last-first)})
  }
  return parts.sort(byStart)
}

export function segment(paving:FaceIndex,x0:number,y0:number,z0:number,x1:number,y1:number,z1:number):SegmentCheck {
  const length=Math.hypot(x1-x0,z1-z0)
  const parts=intervals(paving,x0,y0,z0,x1,y1,z1)
  let stop=0,last=NaN,gap=0,step=0,grade=0
  for(const part of parts){
    const {start,end,enter,leave}=part
    if(end<=stop+1e-9)continue
    if(stop>0){
      const meet=enter+(leave-enter)*Math.max(0,(stop-start)/(end-start))
      step=Math.max(step,Math.abs(meet-last))
    }
    gap=Math.max(gap,(start-stop)*length)
    const run=(end-start)*length
    if(run>.03)grade=Math.max(grade,Math.abs(leave-enter)/run)
    stop=end
    last=leave
  }
  return {first:parts[0]?.enter??NaN,last,gap:Math.max(gap,(1-stop)*length),step,grade,pieces:parts.length}
}

/** 逐段处理，不保存整条线路上所有相交的三角形。相邻路段的首尾也必须接平。 */
export function continuous(positions:Float64Array,owner:ArrayLike<number>,local:ArrayLike<number>,paving:FaceIndex,maxGrade=.265) {
  const segments=owner.length
  if(positions.length!==segments*6 || local.length!==segments)throw new Error('测线坐标和路段编号数量不符')
  const samples:number[][]=[]
  const maxima=[0,0,0]
  let pieces=0,missing=0,steps=0,sharp=0
  function measure(i:number,row:SegmentCheck) {
    pieces+=row.pieces
    const values=[row.gap,row.step,row.grade]
    for(let k=0;k<3;k++)maxima[k]=Math.max(maxima[k],values[k])
    const gap=row.gap>.006,step=row.step>.016,steep=row.grade>maxGrade
    if(gap)missing++
    if(step)steps++
    if(steep)sharp++
    if((gap||step||steep) && samples.length<36){
      samples.push([owner[i],local[i],...values.map(n=>Number(n.toFixed(5)))])
    }
  }
  let previous:SegmentCheck|undefined
  for(let i=0;i<segments;i++){
    const j=i*6
    const current=segment(paving,positions[j],positions[j+1],positions[j+2],positions[j+3],positions[j+4],positions[j+5])
    if(previous){
      if(owner[i-1]===owner[i] && local[i]===local[i-1]+1){
        const diff=Math.abs(previous.last-current.first)
        if(diff>previous.step)previous.step=diff
      }
      measure(i-1,previous)
    }
    previous=current
  }
  if(previous)measure(segments-1,previous)
  return {segments,pieces,missing,steps,sharp,maximum:maxima.map(n=>Number(n.toFixed(6))),samples}
}
