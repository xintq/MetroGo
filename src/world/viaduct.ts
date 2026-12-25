import type { Road } from './roads'
import type { Track, RailFrame } from './track'
import { groundAt,type GeoTile } from './street-projection'
import {stationWorks} from './station-roads'
import { dalianCrossings } from './short-bridges'
import { islandWidth,jinaoshanStation,liujiaBetween } from './paired-track'
import { crossingAt } from './river-city'
import type { CrossingRail } from './railway-bridges'

/** 道路点标志的低三位由路网导入器记录路口和尽头。其余标志由离线净空检查写入。 */
export const NEAR_RAIL=8
export const NO_OVERHEAD=16
export const NO_ROAD_PIER=32
export const RAISED_DECK=64
// 电车街重铺路段外侧已有步道，不能再露出旧车道的一小段护栏。
export const NO_ROADSIDE_FENCE=128
// 同名等宽的公路上跨桥与高架引桥直接相接，桥头不按平面路口断开护栏。
export const ROAD_BRIDGE_JOIN=256

interface Span {
  x:number
  z:number
  dx:number
  dz:number
  lengthSquared:number
  radius:number
  top:number
}

const gridKey=(x:number,z:number)=>Math.floor(x/32)*1_000_000+Math.floor(z/32)

/** 仅索引线路附近的路段。桥墩落点检查整个车行道和路肩，不依赖某一时刻是否恰好有车。 */
export class RoadSpace {
  private cells=new Map<number,Span[]>()

  private terrain:GeoTile[]
  private lastTile?:GeoTile

  constructor(readonly roads:readonly Road[],tiles?:Record<string,GeoTile>,crossingRails?:CrossingRail[],track?:Track){
    this.terrain=tiles?Object.values(tiles):[]
    const rails=crossingRails??this.terrain.flatMap(tile=>tile.railBridges??[])
    // 主线位于上层时，落墩需要避开整条下层梁，也要给通过的车辆留出侧向余量。
    for(const rail of rails){
      if(!rail.lower)continue
      const width=rail.gap+(rail.style==='beam'?3.92:4.84)
      for(let i=1;i<rail.points.length;i++){
        const [x,y,z]=rail.points[i-1]
        const [xx,yy,zz]=rail.points[i]
        this.add(x*.01,z*.01,(xx-x)*.01,(zz-z)*.01,width,Math.max(y,yy)*.01)
      }
    }
    // 门式墩的外侧柱可离轨道近 28 米，需要同时检查相邻街区的辅路。
    const nearby=new Set<number>()
    // 站端折返线超过第一站/末站的中心。这里的街道未必有旧版 NEAR_RAIL 标志。
    // 按两股道实际延伸位置补足索引，同时覆盖列车长度和前后各一块的预绘制距离。
    if(track){
      const from=Number.isFinite(track.railStart)?Math.max(-track.trainLength-320,track.railStart):-track.trainLength-120
      const to=Number.isFinite(track.railEnd)?Math.min(track.length+320,track.railEnd):track.length+144
      for(let d=from;d<=to;d+=24){
        for(const opposite of [false,true]){
          if(track.environment(d,opposite)==='tunnel')continue
          const point=track.frame(d,opposite)
          const cell=gridKey(point.x,point.z)
          for(let u=-2;u<=2;u++)for(let v=-2;v<=2;v++)nearby.add(cell+u*1_000_000+v)
        }
      }
    }
    for(const {points:p} of roads){
      for(let i=0;i<p.length;i+=5){
        if(!(p[i+4]&NEAR_RAIL))continue
        const base=gridKey(p[i]*.01,p[i+2]*.01)
        for(let u=-1;u<=1;u++)for(let v=-1;v<=1;v++)nearby.add(base+u*1_000_000+v)
      }
    }
    for(const road of roads){
      if(road.retired)continue
      const p=road.points
      for(let i=5;i<p.length;i+=5){
        const x=p[i-5]*.01,z=p[i-3]*.01
        const dx=p[i]*.01-x,dz=p[i+2]*.01-z
        const key=gridKey(x+dx*.5,z+dz*.5)
        if(!nearby.has(key))continue
        const top=Math.max(p[i-4],p[i+1])*.01
        const profile=road.transitions
        const width=profile?2*Math.max(profile[i/5-1]?.half??0,profile[i/5]?.half??0,road.width*.5):road.width
        this.add(x,z,dx,dz,width,top)
      }
    }
  }

  private add(x:number,z:number,dx:number,dz:number,width:number,top:number){
    const key=gridKey(x+dx*.5,z+dz*.5)
    const span={x,z,dx,dz,lengthSquared:dx*dx+dz*dz,radius:width*.5+.35,top}
    if(!this.cells.has(key))this.cells.set(key,[])
    this.cells.get(key)!.push(span)
  }

  /** 鸟瞰使用以车站为原点的道路和地表。路高跟随铺装，不把它当作上跨的立交。 */
  static forStation(tiles:Record<string,GeoTile>){
    const space=new RoadSpace([],tiles)
    stationWorks(tiles,(a,b,radius)=>space.add(a.x,a.z,b.x-a.x,b.z-a.z,2*radius,-Infinity))
    for(const tile of Object.values(tiles)){
      for(const [width,x,,z,endX,,endZ] of tile.r){
        const dx=endX-x,dz=endZ-z
        const steps=Math.max(1,Math.ceil(Math.hypot(dx,dz)/14))
        for(let i=0;i<steps;i++){
          space.add(x+dx*i/steps,z+dz*i/steps,dx/steps,dz/steps,width,-Infinity)
        }
      }
    }
    return space
  }

  elevation(x:number,z:number){
    const value=this.lastTile && groundAt(this.lastTile,x,z)
    if(value!==undefined)return value
    for(const tile of this.terrain){
      const h=groundAt(tile,x,z)
      if(h===undefined)continue
      this.lastTile=tile
      return h
    }
    return Infinity
  }

  /** 偏心墩和门式墩可能落在陡坡的两侧。柱脚埋到各自断面最低点以下。 */
  columnDepth(frame:RailFrame,x:number,topBelowRail:number,fallback:number){
    const center=frame.local(x,0)
    let low=this.elevation(center.x,center.z)
    for(const dx of [-1.25,1.25])for(const dz of [-1.08,1.08]){
      const foot=frame.local(x+dx,0,dz)
      low=Math.min(low,this.elevation(foot.x,foot.z))
    }
    if(!Number.isFinite(low))return fallback
    return Math.max(.52,frame.y-topBelowRail-low+1.23)
  }

  occupied(x:number,z:number,railHeight:number,radius=1.62){
    const base=gridKey(x,z)
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
      const rows=this.cells.get(base+i*1_000_000+j)
      if(!rows)continue
      for(const row of rows){
        if(row.top>railHeight+6)continue
        const a=x-row.x,b=z-row.z
        const t=Math.max(0,Math.min(1,(a*row.dx+b*row.dz)/Math.max(row.lengthSquared,.0001)))
        if((a-t*row.dx)**2+(b-t*row.dz)**2<(radius+row.radius)**2)return true
      }
    }
    return false
  }
}

/** 两侧优先选最近的路肩。小幅偏移可以由单根偏心墩承托。 */
export function pierColumns(blocked:(offset:number)=>boolean){
  if(!blocked(0))return [0]
  const clear=(sign:number)=>{
    for(let x=1.5;x<=28;x+=.5)if(!blocked(sign*x))return sign*x
  }
  const a=clear(-1),b=clear(1)
  const near=Math.abs(a??Infinity)<Math.abs(b??Infinity)?a:b
  if(near!==undefined && Math.abs(near)<=3.5)return [near]
  if(a!==undefined && b!==undefined)return [a,b]
  if(near!==undefined && Math.abs(near)<=7)return [near]
  return []
}

export interface PierSite {
  at:number
  frame:RailFrame
  gap:number
  center:number
  columns:number[]
  platform?:boolean
  /** 仅分幅桥具备股道编号。普通双线桥的盖梁共同承托两股轨道。 */
  returnRail?:boolean
  islandSide?:number
}

/** 以线路起点为桥墩里程基准。从区间站发车、换向都沿用原桥孔。 */
export function pierPhase(track:Track,spacing:number){
  const first=track.stops[0].at
  const direction=track.stops.at(-1)!.at>first?1:-1
  const phase=direction*(2-first)-track.trainLength*.5
  return ((phase%spacing)+spacing)%spacing
}

/** 钓五线和连鑫路各自有桥台，短跨内不重复放置等间隔高架墩。 */
export function regularPier(track:Track,d:number){
  if(d<track.railStart || d>track.railEnd)return false
  if(track.line.id==='dl13'){
    const at=track.chainage(d)
    if(dalianCrossings.some(span=>at>=span.from-7 && at<=span.to+7))return false
  }
  const first=track.environment(d)
  const second=track.environment(d,true)
  if(first===second)return first==='elevated'
  if(track.divided(d))return first==='elevated' || second==='elevated'
  // 斜交的桥台支承最后一跨。紧靠洞口的两幅梁仍共用盖梁。
  return first!=='ground' && second!=='ground'
}

/** 分幅段按正、反股道的顺序独立选址。岛式站台下方另设一列柱，不向两股道之间横跨四十米。 */
export function pierSites(track:Track,d:number,roads:RoadSpace,monorail:boolean):PierSite[]{
  if(!track.divided(d)){
    const site=pierPosition(track,d,roads,monorail)
    return site?[site]:[]
  }
  const sites:PierSite[]=[]
  for(const returnRail of [false,true]){
    const opposite=track.isReturn()!==returnRail
    if(track.environment(d,opposite)!=='elevated')continue
    const site=trackPier(track,d,roads,monorail,opposite)
    if(!site)continue
    site.returnRail=returnRail
    const s=track.chainage(site.at)
    const liujia=track.line.id==='cq6b' && Math.abs(s)<=71
    if(liujia || (track.line.id==='cq18' && Math.abs(s-jinaoshanStation)<=71)){
      const side=opposite?1:-1
      site.islandSide=side
      for(const inset of [2.28,3.8,5.2]){
        const x=side*((liujia?liujiaBetween-1.57:islandWidth+1.57)-inset)
        const pt=site.frame.local(x,0)
        if(roads.occupied(pt.x,pt.z,pt.y,1.96))continue
        site.columns.push(x)
        break
      }
    }
    sites.push(site)
  }
  return sites
}

/** 短距离沿线移墩。并行于车道时改用偏心支承或门式墩，横梁始终承托两根轨道梁。 */
export function pierPosition(track:Track,d:number,roads:RoadSpace,monorail:boolean):PierSite|undefined{
  const support=trackPier(track,d,roads,monorail)
  if(!support)return
  const {at,frame,center,columns}=support
  const stop=track.nearest(at)
  const beyond=Math.abs(at+track.trainLength*.5-stop.distance)-track.trainLength*.5
  if(!stop.right || beyond>8 || track.environment(at)!=='elevated')return support
  // 侧站台比区间箱梁宽。沿站台柱列将外侧站台的荷载送到同一座盖梁，
  // 下面有机动车道或下层铁路时保留悬臂，不能在路中央加柱。
  support.platform=true
  for(const side of [-1,1]){
    if(columns.some(x=>x*side>4.65))continue
    for(const width of [8.82,8.07,9.43,7.36]){
      const x=width*side
      const foot=frame.local(center+x,0)
      const soil=roads.elevation(foot.x,foot.z)
      if(!Number.isFinite(soil) || soil>foot.y-3.52)continue
      if(roads.occupied(foot.x,foot.z,foot.y,1.96))continue
      columns.push(x)
      break
    }
  }
  return support
}

function trackPier(track:Track,d:number,roads:RoadSpace,monorail:boolean,opposite?:boolean):PierSite|undefined{
  const radius=monorail?1.62:1.82
  const sign=track.stops[0].at>track.stops.at(-1)!.at?-1:1
  const allowed=(at:number)=>{
    if(opposite!==undefined)return track.divided(at) && track.environment(at,opposite)==='elevated'
    return !track.divided(at) && regularPier(track,at) && !crossingAt(track,at)
  }
  const site=(at:number)=>{
    const frame=opposite===undefined?track.deckFrame(at):track.frame(at,opposite)
    const gap=opposite===undefined?track.gap(at):0
    const center=-gap*.5
    const blocked=(offset:number)=>{
      const point=frame.local(center+offset,0)
      return roads.occupied(point.x,point.z,frame.y,radius)
    }
    return {frame,at,gap,center,blocked}
  }
  const base=site(d)
  if(!base.blocked(0))return {...base,columns:[0]}
  for(const shift of [2,-2,4,-4,6,-6]){
    const at=d+shift*sign
    if(!allowed(at))continue
    const spot=site(at)
    if(!spot.blocked(0))return {...spot,columns:[0]}
  }
  // 斜交时优先缩短横梁，避免在交叉路口中心横跨过宽的距离。
  let best:PierSite|undefined
  let cost=Infinity
  for(const shift of [0,4,-4,7,-7]){
    const spot=shift?site(d+shift*sign):base
    if(!allowed(spot.at))continue
    const columns=sign>0?pierColumns(spot.blocked):pierColumns(x=>spot.blocked(-x)).map(x=>-x)
    if(!columns.length)continue
    const score=Math.abs(shift)*.4+columns.reduce((v,x)=>v+Math.abs(x),0)
    if(score>=cost)continue
    best={...spot,columns}
    cost=score
  }
  // 路口没有落墩位置时由相邻跨支承，禁止把柱身插入车道。
  return best
}
