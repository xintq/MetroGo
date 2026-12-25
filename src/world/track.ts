import * as T from 'three'
import type { Environment, Line, Stop } from '../game/network'
import type { Train } from '../game/train'
import { Batch, mix, smooth } from './primitives'
import { dataset } from '../data/service'
import { dalianCrossings } from './short-bridges'
import { bishanCut,jinaoshanStation,liujiaMainAt,pairedGap,pairedLines,returnStructure,separateBeams,staggeredTunnels } from './paired-track'

import { carLength } from './vehicle-layout'
import {openRailEnds} from '../game/rail-limits'
export { CAR_LENGTH } from './vehicle-layout'
export const TRACK_GAP=4.5
export const PLATFORM_HEIGHT=1.08
export const PLATFORM_EDGE=1.57
// 李子坝站楼板净空。建筑网格、玻璃附着和飘落粒子共用同一组尺寸。
export const LIZIBA_SPAN={halfWidth:12.32,length:53.4,roof:6.899}
interface Survey {
  d:number[]
  at:number[]
  h?:number[]
  drop?:number[]
  sections:[number,number][]
  cuttings?:[number,number][]
  canopies?:[number,number][]
  water?:[number,number[][]][]
}
const surveys=await dataset<Record<string,Survey>>('tracks')
const geometryCache=new Map<string,Float64Array>()
const tramCurves=new Map<string,Float64Array>()

// 站距换算和扣除半车长的运算顺序随始发站改变。去掉双精度计算的尾差，
// 让恰好位于分界的点始终归到同一段。保留到米的小数点后八位。
function surveyMeters(value:number){
  return Math.round(value*1e8)/1e8
}

/** 地图的分界使用测绘里程。站区鸟瞰和行驶方向共用这张表，站台两端可以有不同的结构。 */
export function surveyAt(line:string,station:number) {
  return surveys[line].at[station]
}

export function roofAt(line:string,at:number){
  return surveys[line].canopies?.some(([a,b])=>at>=a && at<b)??false
}

export function trackStructure(line:string,at:number,returnRail=false):Environment {
  if(returnRail){
    const side=returnStructure(line,at)
    if(side)return side
  }
  if(line==='dl13' && dalianCrossings.some(span=>at>=span.from && at<span.to))return 'elevated'
  const {sections}=surveys[line]
  let active=sections[0][1]
  for(const [start,kind] of sections){
    if(start>at)break
    active=kind
  }
  return active===0?'tunnel':active===1?'elevated':'ground'
}

/** 驾驶和站外鸟瞰共用站台两端的分界。地面站房可以坐落在桥上。 */
export function stationStructure(kind:Environment,station:Environment,fromPlatform:number):Environment {
  if(kind===station || fromPlatform>52)return kind
  // 九龙园前是路堤，花石沟前从悦港北路下方穿过。把站房只延伸到站台端墙。
  if(kind==='ground' && station==='elevated' && fromPlatform>10)return kind
  if(kind==='tunnel' && station==='ground' && fromPlatform>18)return kind
  if(station==='elevated' && kind==='tunnel' && fromPlatform>24)return kind
  if(station==='ground' && kind==='elevated')return kind
  return station
}

/** 电车测绘点约每十米一个。用自然三次样条穿过每个原点，保证弯道的切线和曲率连续。 */
function tramCurve(id:string,coordinates:Float64Array){
  const cached=tramCurves.get(id)
  if(cached)return cached
  const second=new Float64Array(coordinates.length)
  const weights=new Float64Array(coordinates.length/2)
  // 等间隔采样对应的三对角方程。横纵坐标共用消元系数，始末端曲率为零。
  for(let i=2;i<coordinates.length-2;i+=2){
    const weight=1/(4-weights[i/2-1])
    weights[i/2]=weight
    for(let j=i;j<=i+1;j++){
      const difference=coordinates[j+2]-2*coordinates[j]+coordinates[j-2]
      second[j]=(6*difference-second[j-2])*weight
    }
  }
  for(let i=coordinates.length-4;i>=2;i-=2){
    second[i]-=weights[i/2]*second[i+2]
    second[i+1]-=weights[i/2]*second[i+3]
  }
  tramCurves.set(id,second)
  return second
}

/** 厘米级差分编码，转为米。X 朝东，Z 朝南，坐标原点为线路首站。 */
function lineCoordinates(line:Line,geographic:boolean) {
  const {id}=line
  const survey=surveys[id]
  // 全地下线在公开站距与测绘路径不一致时沿实测切线按行车里程推进。
  // 否则相同车速下隧道内景会突然加快，车厢之间也会被拉开。
  // 小地图、跨出地面及闭合环线保留实际投影坐标。
  const underground=!geographic && !line.loop && survey.sections.every(([,kind])=>kind===0)
    && line.stations.every(s=>s.type==='tunnel')
  const key=underground?id+'-tunnel':id
  let coordinates=geometryCache.get(key)
  if(coordinates) return coordinates
  const {d}=survey
  const step=survey.at.at(-1)!/(d.length/2)
  coordinates=new Float64Array(d.length+2)
  for(let i=0;i<d.length;i+=2){
    const scale=underground?step/Math.hypot(d[i],d[i+1]):.01
    coordinates[i+2]=coordinates[i]+d[i]*scale
    coordinates[i+3]=coordinates[i+1]+d[i+1]*scale
  }
  geometryCache.set(key,coordinates)
  return coordinates
}

export class RailFrame {
  constructor(public x:number,public z:number,public yaw:number,public y=0,public pitch=0) {}
  local(x:number, y:number, z=0) {
    const longitudinal = z*Math.cos(this.pitch) + y*Math.sin(this.pitch)
    return new T.Vector3(
      this.x + Math.cos(this.yaw)*x + Math.sin(this.yaw)*longitudinal,
      this.y + y*Math.cos(this.pitch) - z*Math.sin(this.pitch),
      this.z + Math.cos(this.yaw)*longitudinal - Math.sin(this.yaw)*x,
    )
  }
  batch(b:Batch,scale=1) { b.at(this.x,this.y,this.z,this.yaw,scale,this.pitch) }
  place(object:T.Object3D, y=0) {
    object.position.set(this.x,this.y+y,this.z)
    object.rotation.set(this.pitch,this.yaw,0,'YXZ')
  }
}

/** 车站坐标、线路转弯和隧道端点来自 OpenStreetMap。站台中心对准列车中点。 */
export class Track {
  line: Line
  stops: Stop[]
  length: number
  trainLength:number
  carLength:number
  crowdSeed:number
  readonly coveredStation?:{center:RailFrame;distance:number}
  readonly tramBridgeEnds:number[]=[]
  readonly railStart:number=-Infinity
  readonly railEnd:number=Infinity
  private coords:Float64Array
  private curve?:Float64Array
  private scale:number
  private adjustMileage:boolean
  private sign:number
  private reverseBeam:boolean
  private profile:Survey
  private arcLengths=[new Map<number,number[]>(),new Map<number,number[]>()]

  constructor(train:Train,geographic=false) {
    this.line=train.line
    this.stops=train.stops
    this.length=train.end.distance
    this.carLength=carLength(train.line)
    this.trainLength=train.line.cars*this.carLength
    this.crowdSeed=train.crowdSeed
    this.coords=lineCoordinates(this.line,geographic)
    if(this.line.kind==='tram' && !geographic)this.curve=tramCurve(this.line.id,this.coords)
    this.profile=surveys[this.line.id]
    this.scale=(this.coords.length/2-1)/this.profile.at.at(-1)!
    this.adjustMileage=this.line.stations.some((station,i)=>station.at!==this.profile.at[i])
    this.sign=Math.sign(train.state.trip.to-train.state.trip.from)
    const limits=openRailEnds[this.line.id]
    if(limits && !this.line.loop){
      // 用整条线路的首、末站和本车实际长度反算。区间练习不会在中途站截断轨道。
      const start=this.distanceAt(0)
      const end=this.distanceAt(this.profile.at.at(-1)!)
      const [before,after]=this.sign>0?limits:[limits[1],limits[0]]
      if(before)this.railStart=4*Math.ceil((Math.min(start,end)-before)/4)
      if(after)this.railEnd=4*Math.floor((Math.max(start,end)+after)/4)
    }
    if(this.line.kind==='tram'){
      const sections=this.profile.sections
      for(let i=1;i<sections.length;i++){
        if((sections[i-1][1]===1)!==(sections[i][1]===1)){
          this.tramBridgeEnds.push(this.distanceAt(sections[i][0]))
        }
      }
      this.tramBridgeEnds.sort((a,b)=>a-b)
    }
    // 共用同一组地理股道。返程交换两轨，桥墩、下穿道路和隔声屏不随方向横移。
    const shared=!!this.profile.h && this.line.kind!=='tram'
    this.reverseBeam=this.sign<0 && (shared || this.line.id==='dl202')
    const stop=this.line.id==='cq2' && this.stops.find(s=>s.name==='李子坝')
    if(stop){
      const base=this.platformFrame(stop)
      const mid=base.local(-TRACK_GAP*.5,0,this.trainLength*.5)
      this.coveredStation={
        center:new RailFrame(mid.x,mid.z,base.yaw,mid.y),
        distance:stop.distance-this.trainLength*.5,
      }
    }
  }

  get rivers() {return this.profile.water??[]}

  /** 顶盖和挡墙与桥面分开标注。国博线跨后河的桥上也有顶盖。 */
  canopy(d:number,opposite=false){
    if(!this.profile.canopies)return false
    const at=this.chainage(d)
    if(!roofAt(this.line.id,at))return false
    // 花石沟前共用梁已出洞，晚出洞的一股有单独延长的顶盖。
    if(this.line.id==='cq9' && at>=39384)return opposite===this.reverseBeam
    return true
  }

  /** 同一物理股道在返程驾驶时由对面换到脚下。 */
  isReturn(opposite=false){
    return opposite!==this.reverseBeam
  }

  divided(d:number){
    return separateBeams(this.line.id,this.chainage(d))
  }

  singlePortal(d:number){
    const ends=staggeredTunnels[this.line.id]
    if(!ends)return false
    const at=this.chainage(d)
    return ends.some(({first,back})=>Math.abs(at-first)<6 || Math.abs(at-back)<6)
  }

  cutting(d:number,opposite=false){
    if(this.line.id==='cqbt' && this.isReturn(opposite)){
      const at=this.chainage(d)
      if(at>=bishanCut[0] && at<bishanCut[1])return bishanCut
    }
    const ranges=this.profile.cuttings
    if(!ranges)return false
    const s=this.chainage(d)
    return ranges.find(([a,b])=>s>=a && s<b)
  }

  sheltered(d:number){
    if(this.coveredStation && Math.abs(d-this.coveredStation.distance)<LIZIBA_SPAN.length*.5)return true
    return this.canopy(d) || this.environment(d)==='tunnel'
  }

  /** 车头能看见洞外的程度。按固定里程取样，连续短隧道之间的露天段也能被发现。 */
  daylight(d:number){
    if(this.environment(d)!=='tunnel')return 1
    // 采样与 4 米长的隧道衬砌对齐。前窗看得较远，进洞后身后光照消退更快。
    const anchor=Math.floor(d/4)*4
    let light=0
    for(let at=anchor+4;at<d+260;at+=4){
      if(this.environment(at)!=='tunnel'){
        light=1-(at-d)/260
        break
      }
    }
    for(let at=anchor;at>d-160*(1-light);at-=4){
      if(this.environment(at)!=='tunnel'){
        light=1-(d-at)/160
        break
      }
    }
    return smooth(light)
  }

  chainage(d:number) {
    const meters=this.stops[0].at+this.sign*(d+this.trainLength*.5)
    if(this.line.loop){
      const length=this.profile.at.at(-1)!
      const wrapped=surveyMeters((meters%length+length)%length)
      return wrapped===length?0:wrapped
    }
    if(!this.adjustMileage)return surveyMeters(meters)
    // 公开区间里程与测绘轴线可能在某一站起发生偏移，按相邻站配准，不把差值均摊给全线。
    const stations=this.line.stations
    let low=0,high=stations.length-1
    while(low+1<high){
      const middle=(low+high)>>1
      if(meters<stations[middle].at)high=middle
      else low=middle
    }
    const ratio=(meters-stations[low].at)/(stations[high].at-stations[low].at)
    return surveyMeters(mix(this.profile.at[low],this.profile.at[high],ratio))
  }

  /** 由测绘坐标反算本趟车头的行车距离。环线的起终点分别按 0 和全长表示。 */
  distanceAt(at:number){
    let meters=at
    if(this.adjustMileage && !this.line.loop){
      const points=this.profile.at
      let low=0,high=points.length-1
      while(low+1<high){
        const middle=(low+high)>>1
        if(at<points[middle])high=middle
        else low=middle
      }
      const ratio=(at-points[low])/(points[high]-points[low])
      meters=mix(this.line.stations[low].at,this.line.stations[high].at,ratio)
    }
    return this.sign*(meters-this.stops[0].at)-this.trainLength*.5
  }

  private value(d:number,field:0|1) {
    if(this.line.loop){
      const length=this.profile.at.at(-1)!
      d=(d%length+length)%length
    }
    const t=d*this.scale
    const i=Math.max(0,Math.min(this.coords.length/2-2,Math.floor(t)))
    const j=2*i+field
    const u=t-i
    let linear=mix(this.coords[j],this.coords[j+2],u)
    // 金鳌山站内的十米采样经厘米取整后，短切线误差会被整列车的长度放大。
    // 用站台两端共用的长弦校直，端墙外再平滑接回实测弯道。
    const branch=this.line.id==='cq6b'
    const center=this.line.id==='cq18'?jinaoshanStation:this.line.id==='cq6'?liujiaMainAt:branch?0:Infinity
    // 刘家坪是支线零公里，负里程的站台后半段直接延伸首段长弦。
    const offset=branch?Math.max(0,d):Math.abs(d-center)
    if(offset<100){
      const start=Math.max(0,Math.floor((center-80)*this.scale))
      const end=Math.ceil((center+80)*this.scale)
      const chord=mix(this.coords[start*2+field],this.coords[end*2+field],(t-start)/(end-start))
      linear=mix(linear,chord,smooth((100-offset)/21))
    }
    if(!this.curve)return linear
    const a=this.curve[j],b=this.curve[j+2]
    // 始末站外的街道沿端点切线延长，不能将三次多项式外推几百米。
    if(u<0)return linear-u*b/6
    if(u>1)return linear+(u-1)*a/6
    return linear-u*(1-u)*((2-u)*a+(1+u)*b)/6
  }

  private sample(series:number[]|undefined,d:number,factor:number) {
    if (!series) return 0
    if(this.line.loop){
      const length=this.profile.at.at(-1)!
      d=(d%length+length)%length
    }
    const t=Math.max(0,Math.min(series.length-1,d*this.scale))
    const i=Math.min(series.length-2,Math.floor(t))
    return mix(series[i],series[i+1],t-i)*factor
  }

  drop(distance:number) {
    return this.sample(this.profile.drop,this.chainage(distance),.1)
  }

  frame(distance:number,opposite=false) {
    const s=this.chainage(distance)
    const x=this.value(s,0), z=this.value(s,1)
    const reach=this.curve ? .5 : 7
    const dx=this.value(s+reach,0)-this.value(s-reach,0)
    const dz=this.value(s+reach,1)-this.value(s-reach,1)
    const yaw=Math.atan2(-dx*this.sign,-dz*this.sign)
    const y=this.sample(this.profile.h,s,.01)
    const gradient=(this.sample(this.profile.h,s+8,.01)-this.sample(this.profile.h,s-8,.01))*this.sign
    const pitch=Math.atan2(gradient,16)
    if(opposite===this.reverseBeam)return new RailFrame(x,z,yaw,y,pitch)
    const direction=this.reverseBeam?-1:1
    const gap=this.gap(distance)*direction
    // 弯道外股更长。两线相距数十米时分别计算切线和坡度，钢轨、车轮和桥梁使用同一方向。
    if(pairedGap(this.line.id,s)!==undefined){
      const point=(at:number)=>{
        const tx=this.value(at+reach,0)-this.value(at-reach,0)
        const tz=this.value(at+reach,1)-this.value(at-reach,1)
        // 分幅段可以止于岛式站台中心。切线跨出实测区时仍按该站实际宽度取点。
        const k=(pairedGap(this.line.id,at)??this.gap(this.distanceAt(at)))/Math.hypot(tx,tz)
        return {x:this.value(at,0)+tz*k,z:this.value(at,1)-tx*k}
      }
      const a=point(s-1.5*this.sign),b=point(s+1.5*this.sign)
      const heading=Math.atan2(a.x-b.x,a.z-b.z)
      const slope=Math.atan2(gradient*3/16,Math.hypot(b.x-a.x,b.z-a.z))
      return new RailFrame(x-Math.cos(yaw)*gap,z+Math.sin(yaw)*gap,heading,y,slope)
    }
    const delta=(this.gap(distance+1)-this.gap(distance-1))*.5*direction
    return new RailFrame(x-Math.cos(yaw)*gap,z+Math.sin(yaw)*gap,yaw+Math.atan(delta),y,pitch)
  }

  /** 走行方向沿各自的钢轨，桥墩的横梁则始终垂直于测绘轴。
   * 岛式站台前两轨逐渐分开，这时不能拿另一股轨道的切线反算桥心。 */
  deckFrame(distance:number){
    const frame=this.frame(distance)
    if(this.reverseBeam)frame.yaw=this.frame(distance,true).yaw
    return frame
  }

  /** 区间里程表和地理投影可能有出入，轨段按相邻实际坐标延展。 */
  span(d:number,meters=4,opposite=false) {
    const a=this.frame(d-meters*.5,opposite)
    const b=this.frame(d+meters*.5,opposite)
    return Math.hypot(a.x-b.x,a.z-b.z,a.y-b.y)
  }

  /** 运营里程和贴合地形后的轨道长度可以不同。两列车都按自己所在股道的三维弧长排布。
   * 以车尾方向为正，使用本趟行车距离取样。过环线零点和站距校准点时仍然单调。 */
  carCenter(nose:number,index:number,opposite=false){
    const tail=(index+.5)*this.carLength
    const sign=opposite?1:-1
    if(!this.profile.h || this.line.cars===1)return nose+sign*tail
    // 外股道由测绘轴偏移得到，宽间距山弯内的速度变化更快。每 25 厘米取一个断面。
    const density=this.isReturn(opposite) && pairedLines.has(this.line.id)?4:1
    const at=nose*sign*density
    const start=Math.floor(at/256)*256
    const cache=this.arcLengths[Number(opposite)]
    let lengths=cache.get(start)
    if(!lengths){
      // 相邻块按整数米重叠。预留一整列车的实际长度，避免在短投影区间中途切回运营里程。
      lengths=[0]
      let prev=this.frame(sign*start/density,opposite)
      for(let i=1;i<=256 || lengths[i-1]-lengths[256]<this.trainLength;i++){
        const f=this.frame(sign*(start+i)/density,opposite)
        const step=Math.hypot(f.x-prev.x,f.y-prev.y,f.z-prev.z)
        lengths.push(lengths[i-1]+step)
        prev=f
      }
      if(cache.size===4)cache.delete(cache.keys().next().value!)
      cache.set(start,lengths)
    }
    let low=Math.floor(at-start),high=lengths.length-1
    const target=mix(lengths[low],lengths[low+1],at-start-low)+tail
    while(low+1<high){
      const mid=(low+high)>>1
      if(lengths[mid]<target)low=mid
      else high=mid
    }
    return sign*(start+low+(target-lengths[low])/(lengths[high]-lengths[low]))/density
  }

  /** 站台及屏蔽门是一整段直线。用停稳时的首尾车厢对齐，避免把桥头局部坡度放大到整座站台。 */
  platformFrame(stop:Stop){
    if(!this.profile.h || this.line.kind==='tram' || this.line.cars===1)return this.frame(stop.distance)
    const first=this.frame(this.carCenter(stop.distance,0))
    const last=this.frame(this.carCenter(stop.distance,this.line.cars-1))
    const dx=last.x-first.x,dz=last.z-first.z
    first.yaw=Math.atan2(dx,dz)
    first.pitch=Math.atan2(first.y-last.y,Math.hypot(dx,dz))
    const nose=first.local(0,0,-this.carLength*.5)
    return new RailFrame(nose.x,nose.z,first.yaw,nose.y,first.pitch)
  }

  /** 返回右侧站台的平行轨距，或岛式站台渐变的两轨中心距。 */
  gap(d:number) {
    if(pairedLines.has(this.line.id)){
      const measured=pairedGap(this.line.id,this.chainage(d))
      if(measured!==undefined)return measured
    }
    const stop=this.nearest(d)
    if (stop.right) return TRACK_GAP
    const offset=this.reverseBeam?stop.distance-d-this.trainLength:d-stop.distance
    const width=smooth((offset+this.trainLength+190)/155)*smooth((195-offset)/155)
    return TRACK_GAP + (12.2-TRACK_GAP)*width
  }

  nearest(d:number):Stop {
    let a=0,b=this.stops.length-1
    while(a+1<b) {
      const i=(a+b)>>1
      if (this.stops[i].distance<=d) a=i
      else b=i
    }
    const offset=d+this.trainLength*.5
    return Math.abs(this.stops[a].distance-offset)<Math.abs(this.stops[b].distance-offset) ? this.stops[a] : this.stops[b]
  }

  platform(d:number, extra=0) {
    const stop=this.nearest(d)
    const rel=d-stop.distance
    return rel>=-this.trainLength-11-extra && rel<=18+extra ? stop : null
  }

  environment(d:number,opposite=false):Environment {
    const kind=trackStructure(this.line.id,this.chainage(d),this.isReturn(opposite))
    const station=this.nearest(d)
    // 站台在车头前留 18 米、车尾后留 11 米。结构界线以站心为准，避免换向后桥头横移 7 米。
    const fromPlatform=Math.abs(d+this.trainLength*.5-station.distance)-this.trainLength*.5
    return stationStructure(kind,station.type,fromPlatform)
  }
}
