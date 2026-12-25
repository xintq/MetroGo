import type { Edge, Road } from './roads'
import { mix, randomSeed, smooth } from './primitives'

/** 与路面着色器一样，先在断面上缓变，再沿两断面间的实际距离插值。 */
export function roadOpacity(a:Edge,b:Edge,t=.5){
  return mix(smooth(a.coverage??1),smooth(b.coverage??1),t)
}

// 一次排程共 160 秒，间隔单位为 0.1 秒。低三位保存车型。
export const FLOW_TICKS=1600
export const roadVehicles=['car','suv','van','truck','bus','compact'] as const
export const COMPACT_ONLY=-1
export const NO_THROUGH_CAR=-2

/** 复用原折线和路肩收窄量，接头只保留一行坐标，里程在整个行车方向连续累加。 */
export function joinedRoad(roads:Road[],id:number,links:number[]){
  const first=roads[id]
  const points=first.points.slice()
  const road={...first,points}
  if(first.street)road.street={...first.street,trim:new Map(first.street.trim)}
  for(const next of links){
    const piece=roads[next]
    if(!piece || piece.one!==first.one || (first.through && !first.one) || piece.lanes!==first.lanes ||
        piece.width!==first.width || piece.speed!==first.speed || piece.retired)
      throw Error('车道设置不一致 '+next)
    const p=piece.points
    if(p[0]!==points.at(-5) || p[2]!==points.at(-3) || Math.abs(p[1]-points.at(-4)!)>2)
      throw Error('连续车道接头不齐 '+next)
    const offset=points.at(-2)!
    const shift=points.length/5-1
    if(road.street && piece.street?.trim){
      for(const [node,edges] of piece.street.trim)road.street.trim!.set(node+shift,edges)
    }
    for(let i=5;i<p.length;i+=5)points.push(p[i],p[i+1],p[i+2],p[i+3]+offset,p[i+4])
  }
  return road
}

/** 对连续车道只编排一次。地块仍按各自的局部段号加载，接头共用一个顶点和同一辆车。 */
export function throughLanes(roads:Road[]){
  const sections=new Map<number,{id:number;road:Road;shift:number}>()
  for(const [id,first] of roads.entries()){
    const links=first.through??first.street?.continuation
    if(!links)continue
    const road=joinedRoad(roads,id,links)
    let shift=0
    for(const next of [id,...links]){
      if(sections.has(next))throw Error('重复的连续车道路段 '+next)
      sections.set(next,{id,road,shift})
      shift+=roads[next].points.length/5-1
    }
  }
  return sections
}

export function laneSettings(id:number,road:Road,lane:number) {
  const {one,lanes,rank}=road
  const forward=one || lane>=lanes*.5 || lanes===1
  const random=randomSeed(id*7291+lane*102891+71)
  const speed=(.69+random()*.19+(one?.08*(1-lane/lanes):0))*road.speed/3.6
  const spacing=(rank<2?125:rank>=3?68:95)*(.81+.39*random())
  const offset=((lane+.5)/lanes-.5)*road.width
  const [reach,limit,from,to]=road.street?.guide?.[lane]??[0,4,0,0]
  const controls=road.street?.speeds?.[lane]
  const clock=controls?roadClock(controls):undefined
  return {speed,spacing,offset,forward,reach,limit,from,to,clock}
}

const clocks=new WeakMap<number[],RoadClock>()
function roadClock(controls:number[]){
  let clock=clocks.get(controls)
  if(!clock){
    clock=new RoadClock(controls)
    clocks.set(controls,clock)
  }
  return clock
}

/** 紧弯前后按匀加减速通过。离线排程和浏览器用同一条时间轴，车头跨过地块时不重置。 */
export class RoadClock {
  private points:{meters:number;speed:number;seconds:number}[]=[]
  readonly duration:number
  readonly slowest:number

  constructor(controls:number[]){
    let seconds=0
    let slowest=Infinity
    for(let i=0;i<controls.length;i+=2){
      const meters=controls[i]*.01,speed=controls[i+1]*.01
      const previous=this.points.at(-1)
      if(!(speed>0) || (previous?meters<=previous.meters:meters!==0))throw Error('弯道速度曲线不连续')
      if(previous)seconds+=2*(meters-previous.meters)/(speed+previous.speed)
      slowest=Math.min(slowest,speed)
      this.points.push({meters,speed,seconds})
    }
    if(this.points.length<2)throw Error('弯道缺少速度控制点')
    this.duration=seconds
    this.slowest=slowest
  }

  private segment(value:number,field:'meters'|'seconds'){
    let low=0,high=this.points.length-1
    while(low+1<high){
      const middle=(low+high)>>1
      if(this.points[middle][field]<=value)low=middle
      else high=middle
    }
    return low
  }

  at(meters:number){
    const i=this.segment(meters,'meters')
    const a=this.points[i],b=this.points[i+1]
    const speed=Math.sqrt(mix(a.speed*a.speed,b.speed*b.speed,(meters-a.meters)/(b.meters-a.meters)))
    return {speed,seconds:a.seconds+2*(meters-a.meters)/(a.speed+speed)}
  }

  motion(seconds:number,forward=true){
    const i=this.segment(seconds,'seconds')
    const a=this.points[i],b=this.points[i+1]
    const elapsed=seconds-a.seconds
    const speed=mix(a.speed,b.speed,elapsed/(b.seconds-a.seconds))
    const slowing=(forward?a.speed-b.speed:b.speed-a.speed)/(b.seconds-a.seconds)
    const brake=Math.min(1,Math.max(0,(slowing-.12)*1.25))
    return {meters:a.meters+elapsed*(a.speed+speed)*.5,speed,brake}
  }
}

/** 转弯处以车道前后两点的连线作为车身方向。选择半距时已经逐段检查过
 * 前后悬和两侧车轮，车头与车尾不会沿路口一条过长的切线探到路缘上。 */
export function vehiclePose(road:Road,meters:number,offset:number,reach:number,from=0,to=road.points.length/5-1){
  if(!reach)return roadPose(road,meters,offset,from,to)
  // 前后断面可以属于相邻图块。始末端逐渐收短半距，避免外推到来路或房屋内。
  const half=Math.min(reach,meters,road.points.at(-2)!*.01-meters)
  if(half<.05)return roadPose(road,meters,offset,from,to)
  const a=roadPose(road,meters-half,offset)
  const b=roadPose(road,meters+half,offset)
  const dx=b.x-a.x,dz=b.z-a.z
  const length=Math.hypot(dx,dz)
  if(length<.01)return roadPose(road,meters,offset,from,to)
  return {
    x:(a.x+b.x)*.5,y:(a.y+b.y)*.5,z:(a.z+b.z)*.5,
    dx:dx/length,dz:dz/length,pitch:-Math.atan2(b.y-a.y,length),
  }
}

/** 车身沿道路中线的切向随坡度旋转。离线排程和浏览器使用同一套车道曲线。 */
export function roadPose(road:Road,meters:number,offset:number,from=0,to=road.points.length/5-1) {
  const p=road.points
  const cm=meters*100
  while(from+1<to) {
    const middle=(from+to)>>1
    if(p[middle*5+3]>cm)to=middle
    else from=middle
  }
  const i=from*5,j=to*5
  const blend=(cm-p[i+3])/Math.max(1,p[j+3]-p[i+3])
  const prior=Math.max(0,i-5),next=Math.min(j+5,p.length-5)
  let dx=mix(p[j]-p[prior],p[next]-p[i],blend)
  let dz=mix(p[j+2]-p[prior+2],p[next+2]-p[i+2],blend)
  const dy=mix(p[j+1]-p[prior+1],p[next+1]-p[i+1],blend)
  const size=Math.max(1,Math.hypot(dx,dz))
  dx/=size
  dz/=size
  const trim=road.street?.trim
  if(trim){
    const a=trim.get(from),b=trim.get(to)
    if(a || b){
      const left=mix(a?.[0]??0,b?.[0]??0,blend)
      const right=mix(a?.[1]??0,b?.[1]??0,blend)
      offset=(left-right)*.5+offset*(1-(left+right)/road.width)
    }
  }
  return {
    x:mix(p[i],p[j],blend)*.01-dz*offset,
    y:mix(p[i+1],p[j+1],blend)*.01,
    z:mix(p[i+2],p[j+2],blend)*.01+dx*offset,
    pitch:-Math.atan2(dy,size),dx,dz,
  }
}
