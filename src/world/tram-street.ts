import type {Track} from './track'
import {mix,smooth} from './primitives'
import {frontAxle,rearAxle} from './vehicles'
import {avenueSection} from './tram-avenue'
import {terminalLanePoint,tramEnds,type TerminalModel} from './tram-terminals'
export {streetKey} from './tram-terminals'

/** 外侧钢轨所在股道的中心为零，左右两侧共用这些横断面尺寸。 */
export const motorLane=7.835
export const footwayRise=.194
export const curbStart=9.981
export const footwayWidth=3.13
export const walkingLines=[11.56,11.93,12.29]
export interface Driveway {from:number;to:number;drop:number} // 路口左右分别记录，里程和高度均为厘米
export const rampLength=240

/** 接街处随路缘降坡，外沿接入支路。在未接入支路的另一侧保持整条人行道。 */
export function drivewayAt(cuts:Driveway[],chainage:number,clearance=0){
  const at=chainage*100
  const buffer=clearance*100
  for(const {from,to,drop} of cuts){
    if(from-at>rampLength+buffer)break
    if(at-to>=rampLength+buffer)continue
    const gap=Math.max(0,from-at-buffer,at-to-buffer)/rampLength
    const ramp=1-gap*gap*(3-2*gap)
    return {ramp,drop:drop*.01}
  }
  return {ramp:0,drop:0}
}

/** 步道按 2 米一段铺设，沿铺装的两个断面插值。 */
export function streetPoint(track:Track,at:number,side:number,offset:number,rise:number){
  const d=Math.floor(at/2)*2
  const u=(at-d)*.5
  const first=avenueSection(track,d),last=avenueSection(track,d+2)
  const a=roadPoint(first,side,offset)
  const b=roadPoint(last,side,offset)
  const delta=last.yaw-first.yaw
  return {
    x:mix(a.x,b.x,u),y:mix(a.y,b.y,u)+rise,z:mix(a.z,b.z,u),
    yaw:first.yaw+Math.atan2(Math.sin(delta),Math.cos(delta))*u,
    pitch:mix(first.pitch,last.pitch,u),
  }
}

export function roadPoint(section:ReturnType<typeof avenueSection>,side:number,offset:number){
  const lateral=side*(section.half-10.05+offset)
  return {x:section.x+section.rightX*lateral,y:section.y,z:section.z+section.rightZ*lateral}
}

interface LanePoint {x:number;y:number;z:number;roll:number;meters:number;speed:number;seconds:number}

/** 内外弯与轨道的长度不同。按车道自身的实际米数行驶，弯中不挤车、不突然加速。 */
export class MotorLane {
  private points:LanePoint[]=[]
  private readonly terminals:ReturnType<typeof tramEnds>
  private readonly margin=352
  readonly cruise:number
  readonly interval:number
  readonly stagger:number

  constructor(track:Track,readonly direction:1|-1,terminals?:Record<string,TerminalModel>){
    this.cruise=direction>0?8.713:9.913
    this.interval=(direction>0?43.83:49.514)/this.cruise
    this.stagger=12/this.cruise
    let meters=0
    this.terminals=tramEnds(track,terminals)
    const {first,last}=this.terminals
    // 覆盖前后 330 米可见范围和最外侧车辆的车轴，停车标以外继续沿街铺设。
    for(let d=-this.margin;d<=track.length+this.margin;d+=2){
      const end=d<first.distance?first:d>last.distance?last:undefined
      const {x,y,z,roll}=end?terminalLanePoint(end,d,direction):
        {...roadPoint(avenueSection(track,d),direction,motorLane),roll:0}
      const previous=this.points.at(-1)
      if(previous)meters+=Math.hypot(x-previous.x,y-previous.y,z-previous.z)
      this.points.push({x,y,z,roll,meters,speed:this.cruise,seconds:0})
    }
    this.planSpeeds()
  }

  /** 街道转弯按舒适横向加速度 0.9 m/s² 规划，先算需要提前多远制动，再算出弯加速。 */
  private planSpeeds(){
    const points=this.points
    for(let i=1;i<points.length-1;i++){
      const a=points[i-1],b=points[i],c=points[i+1]
      const before=b.meters-a.meters,after=c.meters-b.meters
      const turnX=(c.x-b.x)/after-(b.x-a.x)/before
      const turnZ=(c.z-b.z)/after-(b.z-a.z)/before
      const curvature=2*Math.hypot(turnX,turnZ)/(before+after)
      if(curvature>0)b.speed=Math.min(this.cruise,Math.sqrt(.9/curvature))
    }
    // v² = v₀² + 2as。即使选择反向开行，也以汽车自身的前进方向判断制动与提速。
    const last=points.length-1
    for(const step of [-this.direction,this.direction]){
      const acceleration=step===this.direction?1.35:1.9
      for(let i=step>0?1:last-1;i>=0 && i<=last;i+=step){
        const here=points[i],prior=points[i-step]
        const distance=Math.abs(here.meters-prior.meters)
        const limit=Math.sqrt(prior.speed**2+2*acceleration*distance)
        here.speed=Math.min(here.speed,limit)
      }
    }
    for(let i=1;i<points.length;i++){
      const a=points[i-1],b=points[i]
      b.seconds=a.seconds+2*(b.meters-a.meters)/(a.speed+b.speed)
    }
    const {seconds,meters}=points[this.margin/2]
    for(const point of points){
      point.meters-=meters
      point.seconds-=seconds
    }
  }

  /** 将轨道上的可见边界换算为机动车道的里程和通行时间。 */
  atTrack(trackPosition:number){
    const index=(trackPosition+this.margin)*.5
    const i=Math.max(0,Math.min(this.points.length-2,Math.floor(index)))
    const a=this.points[i],b=this.points[i+1]
    const meters=mix(a.meters,b.meters,index-i)
    const speed=Math.sqrt(mix(a.speed**2,b.speed**2,index-i))
    return {meters,speed,seconds:a.seconds+2*(meters-a.meters)/(a.speed+speed)}
  }

  private segment(target:number,field:'meters'|'seconds'){
    let left=0,right=this.points.length-1
    while(left+1<right){
      const middle=(left+right)>>1
      if(this.points[middle][field]<=target)left=middle
      else right=middle
    }
    return left
  }

  motionAt(seconds:number){
    const i=this.segment(seconds,'seconds')
    const a=this.points[i],b=this.points[i+1]
    const elapsed=seconds-a.seconds
    const speed=mix(a.speed,b.speed,elapsed/(b.seconds-a.seconds))
    // 前后各取一个断面，轻微的路面起伏不会触发短促的亮灭。
    const from=this.points[Math.max(0,i-1)],to=this.points[Math.min(i+2,this.points.length-1)]
    const braking=smooth((this.direction*(from.speed-to.speed)/(to.seconds-from.seconds)-.11)/.66)
    return {meters:a.meters+elapsed*(a.speed+speed)*.5,speed,braking}
  }

  metersAt(seconds:number){
    return this.motionAt(seconds).meters
  }

  private point(distance:number){
    const i=this.segment(distance,'meters')
    const a=this.points[i],b=this.points[i+1]
    const u=(distance-a.meters)/(b.meters-a.meters)
    // 站外坡道和弯道按半米间距记录。保持调速曲线的时间轴，车轴单独读取更细的断面。
    const d=(i+u)*2-this.margin
    const {first,last}=this.terminals
    if(d<first.distance)return terminalLanePoint(first,d,this.direction)
    if(d>last.distance)return terminalLanePoint(last,d,this.direction)
    return {x:mix(a.x,b.x,u),y:mix(a.y,b.y,u),z:mix(a.z,b.z,u),roll:mix(a.roll,b.roll,u)}
  }

  /** 让前后轴各自沿路面起伏。车身局部的正 Z 轴指向车头。 */
  pose(distance:number,length:number){
    const rear=this.point(distance+this.direction*length*rearAxle)
    const front=this.point(distance+this.direction*length*frontAxle)
    const deltaX=front.x-rear.x,deltaZ=front.z-rear.z
    const center=-rearAxle/(frontAxle-rearAxle)
    return {
      x:mix(rear.x,front.x,center),
      y:mix(rear.y,front.y,center)+.0015,
      z:mix(rear.z,front.z,center),
      yaw:Math.atan2(deltaX,deltaZ),
      pitch:Math.atan2(rear.y-front.y,Math.hypot(deltaX,deltaZ)),
      roll:(rear.roll+front.roll)*.5,
      twist:Math.tan((front.roll-rear.roll)*.5),
    }
  }
}
