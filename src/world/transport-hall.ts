import { Vector2 } from 'three'
import type { Batch } from './primitives'

/** 沿最长檐边裁成共边的蓝灰屋面。不同颜色直接分面，避免在屋顶叠放彩色薄板。 */
export function panelRoof(points:Vector2[]){
  let axis=new Vector2()
  for(let i=0;i<points.length;i++){
    const edge=points[(i+1)%points.length].clone().sub(points[i])
    if(edge.lengthSq()>axis.lengthSq())axis=edge
  }
  const normal=new Vector2(-axis.y,axis.x).normalize()
  if(normal.y<0)normal.negate()
  const ds=points.map(p=>p.dot(normal))
  const low=Math.min(...ds),span=Math.max(...ds)-low
  function half(poly:Vector2[],height:number,above:boolean){
    const selected:Vector2[]=[]
    for(let i=0;i<poly.length;i++){
      const a=poly[i],b=poly[(i+1)%poly.length]
      const left=a.dot(normal)-height,right=b.dot(normal)-height
      if(above?left>=0:left<=0)selected.push(a)
      if(left*right<0)selected.push(a.clone().lerp(b,left/(left-right)))
    }
    return selected
  }
  const first=low+.44*span,second=low+.72*span
  const upper=half(points,first,false),rest=half(points,first,true)
  return [
    {corners:upper,color:0x4688af},
    {corners:half(rest,second,false),color:0xc2cbcd},
    {corners:half(rest,second,true),color:0x477fa6},
  ]
}

/** 唐家沱车辆段两座库房。长库在西南端收车，短库在东北端收车。 */
export function depotWall(trim:Batch,a:Vector2,b:Vector2,base:number,height:number,clockwise:boolean,low:boolean,night:boolean,railDoors=true){
  const width=a.distanceTo(b)
  const yaw=Math.atan2(a.y-b.y,b.x-a.x)
  const side=clockwise?1:-1
  trim.at((a.x+b.x)*.5,base,(a.y+b.y)*.5,yaw)
  // 外侧钢板与墙脚齐平，突出部分只包括压条、雨棚和门框。
  trim.box(0xd5dbdc,0,height*.5,-.117*side,width+.14,height,.234)
  trim.box(0x567c8c,0,.62,.045*side,width+.16,1.24,.11)
  trim.box(0x276782,0,height-.58,.12*side,width+.3,.83,.31)
  trim.box(0xb9c6c7,0,height,.18*side,width+.47,.34,.62)
  if(width<.6)return
  const glass=night?trim.m.flat:trim.m.metal
  trim.box(night?0xeed494:0x507684,0,height-3.57,.087*side,width-.54,2.38,.14,glass)
  if(!low){
    const bays=Math.max(1,Math.round(width/5.75))
    for(let i=0;i<=bays;i++){
      const x=(width-.26)*(i/bays-.5)
      trim.box(0x98aab1,x,height*.49,.14*side,.23,height*.98,.29,trim.m.metal)
    }
    trim.box(0xc9d2d7,0,height-3.57,.184*side,width,.112,.12)
  }
  if(!railDoors)return
  const long=width>72 && width<79
  if(!long && width>42)return
  const direction=long?-side:side
  if(Math.sin(yaw)*direction<=0 || Math.cos(yaw)*direction>=0)return
  // 长库按 1085235031 至 1085235044 与西南外墙的交点，从西北角量起。
  // 短库按 1085235051、53、54、55 相对端墙中点的偏距。
  const gates=long
    ?[2.93,7.62,12.07,16.76,24.3,29.18,33.92,39.26,43.99,51.52,57,62.17,67.21,72.01].map(d=>d-width*.5)
    :[13.7,7.3,-3.8,-10.7]
  const opening=long?4.05:5.25
  for(const offset of gates){
    const x=offset*side
    trim.box(0x214766,x,3.025,.18*side,opening,6.05,.38)
    trim.box(0x49778b,x,2.75,.4*side,opening-.63,5.5,.1)
    trim.box(0xf0cd75,x,5.88,.44*side,opening-.23,.16,.18)
    if(low)continue
    for(let i=1;i<6;i++)trim.box(0x335365,x,.91*i,.47*side,opening-.64,.086,.092)
    trim.box(0xb6cbd0,x,6.32,.56*side,opening+.25,.19,1.25,trim.m.metal)
  }
}

/** 单层交通建筑共用玻璃幕墙、浅色檐口和铝合金框。墙边只向外探出 5 厘米。 */
export function hallWall(trim:Batch,a:Vector2,b:Vector2,top:number,height:number,clockwise:boolean,low:boolean) {
  const width=a.distanceTo(b)
  if(width<.2)return
  const side=clockwise?1:-1
  const yaw=Math.atan2(a.y-b.y,b.x-a.x)
  trim.at((a.x+b.x)*.5,top,(a.y+b.y)*.5,yaw)
  trim.box(0xd0dadd,0,.02,0,width,.46,.085)
  trim.box(0x256780,0,-.335,0,width,.25,.082)
  trim.box(0xa6b8bf,0,-height+.22,0,width,.44,.07)
  if(low)return
  const bays=Math.max(1,Math.round(width/2.5))
  for(let i=0;i<bays;i++){
    const x=width*((i+.5)/bays-.5)
    trim.box(0x304f60,x,-height*.5,.027*side,.093,height-.88,.036,trim.m.metal)
  }
  trim.box(0x476271,0,-1.31,.024*side,width,.062,.025)
}

/** 在横条的两侧及中间每个折角的两边求交集。仅中心线在屋面内时，不能放置整块天窗。 */
export function roofBands(points:Vector2[],center:number,half:number) {
  const levels=[center-half,center+half]
  for(const p of points){
    if(Math.abs(p.y-center)<half)levels.push(p.y-.00001,p.y+.00001)
  }
  let spans=[[-Infinity,Infinity]]
  for(const z of levels){
    const cuts:number[]=[]
    for(let i=0;i<points.length;i++){
      const a=points[i],b=points[(i+1)%points.length]
      if((a.y>z)===(b.y>z))continue
      cuts.push(a.x+(z-a.y)*(b.x-a.x)/(b.y-a.y))
    }
    cuts.sort((x,y)=>x-y)
    const kept:number[][]=[]
    for(const [from,to] of spans){
      for(let j=1;j<cuts.length;j+=2){
        const left=Math.max(from,cuts[j-1]),right=Math.min(to,cuts[j])
        if(right-left>.4)kept.push([left,right])
      }
    }
    spans=kept
  }
  return spans
}

/** 按最长檐边定向，沿真实屋面轮廓铺设接缝和玻璃采光带。 */
export function hallRoof(trim:Batch,points:Vector2[],top:number,night:boolean,panels=false) {
  const edgeLength=(i:number)=>points[i].distanceTo(points[(i+1)%points.length])
  let start=0
  for(let i=1;i<points.length;i++){
    if(edgeLength(i)>edgeLength(start))start=i
  }
  const a=points[start],b=points[(start+1)%points.length]
  const yaw=Math.atan2(a.y-b.y,b.x-a.x)
  trim.at(a.x,top,a.y,yaw)
  const origin=new Vector2()
  const frame=points.map(p=>p.clone().sub(a).rotateAround(origin,yaw))
  const low=Math.min(...frame.map(p=>p.y))
  const high=Math.max(...frame.map(p=>p.y))
  if(panels){
    // 深色板阵沿檐线分排，整排留在屋顶内，不给转角处加悬空的板。
    for(let z=low+3.6;z<high-3.1;z+=5.4){
      for(const [a,b] of roofBands(frame,z,2.2)){
        if(b-a<6)continue
        const n=Math.ceil((b-a-2)/11)
        const width=(b-a-2)/n
        for(let i=0;i<n;i++)trim.box(0x324a60,a+1+(i+.5)*width,.16,z,width-.24,.22,4.2,trim.m.metal)
      }
    }
    return
  }
  for(let z=low+1;z<high-.45;z+=1.36){
    for(const [a,b] of roofBands(frame,z,.06)){
      trim.box(0x6a8993,(a+b)*.5,.047,z,b-a-.38,.084,.093,trim.m.metal)
    }
    if(Math.round((z-low-1)/1.36)%6!==3)continue
    for(const [left,right] of roofBands(frame,z,.54)){
      const width=right-left
      if(width<12)continue
      const middle=(left+right)*.5
      const length=Math.min(13,width*.58)
      trim.box(0x486573,middle,.154,z,length,.302,.99,trim.m.metal)
      trim.box(night?0xffdb95:0x9dc2c7,middle,.334,z,length-.22,.085,.8,night?trim.m.flat:trim.m.metal)
      for(let dx=1.6;dx<length-.4;dx+=1.6){
        trim.box(0x4c6372,middle+dx-length*.5,.386,z,.057,.032,.87)
      }
      break
    }
  }
}
