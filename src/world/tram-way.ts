import * as T from 'three'
import { Batch, type Materials, paint, text, PI, randomSeed, release, smooth } from './primitives'
import type { Stop } from '../game/network'
import type { Track } from './track'
import { trafficInstances,uploadCars,rollWheels,vehicleMetrics,type VehicleKind } from './vehicles'
import { type Edge,Pavement,TRAM_ROAD_RANK } from './roads'
import { Passenger } from './passengers'
import { commuters,elders } from './ridership'
import { curbStart,drivewayAt,footwayRise,footwayWidth,MotorLane,streetPoint,type Driveway } from './tram-street'
import { avenueSection,detachedRails,tramSections } from './tram-avenue'
import { independentTramway } from './tram-bridge'
import { clearWalk,streetPlan } from './tram-routes'
import {overpassShade} from './road-overpasses'
import { tramIsland,walkCycle } from './tram-island'
import { terminalReach } from './tram-terminals'

/** 轨道与主要街道的交点，单位为自兴工街起的米数，相邻双向车道合并。 */
export const intersections:Record<string,number[]>={
  dl201:[71,229,427,597,815,1032,1180,1335,1467,1601,1733,1814,1912,2022,2108,2218,2309,2622,2692,
    2749,2861,3984,4081,4160,4288,4423,4624,4840,4992,5138,5325,5433,5601,5733,5813,6080,6211,6311,
    6568,6613,6658,6793,6909,6994,7063,7266,7377,7520,7659,7808,7947,8001,8057,8092,8135,8180,8248,
    8501,8802,8926],
  dl202:[106,285,383,688,794,897,1034,1501,1664,1743,2041,2308,2873,3035,3164,3965,4160,4605,4898,
    5872,7362,8699,8962,9058,9254,9790,10276,10777,11311,11571,11800],
}
const sidewalkEdge=curbStart+footwayWidth
const bridgeRail=sidewalkEdge-.124
const flatShadow=new T.Matrix4().makeRotationX(-PI*.5)

function signal(b:Batch,x:number){
  b.pole(0x606969,x,2.104,0,.104,4.271,b.m.metal)
  b.soft(0x212e36,x,3.588,0,.477,1.361,.298)
  for(const s of [-1,0,1]){
    const y=3.588+s*.412
    b.pole(s===-1?0x56f398:0x263e41,x,y,.169,.305,.068,b.m.flat,PI/2)
    b.box(0x283335,x,y+.174,.21,.365,.039,.266)
  }
}

/** 路口的沥青坡面和主路共边，共用同一张路面纹理。两侧坡口合为一个网格。 */
class TramPavement extends Pavement {
  readonly approaches=new Pavement()

  apron(a:Edge,b:Edge,side:number,drop:number){
    const surface=this.approaches
    const k=surface.xyz.length/3
    for(const edge of [a,b]){
      for(const width of [0,sidewalkEdge-10.05]){
        const x=side*(edge.half+width)
        surface.xyz.push(edge.x+edge.rightX*x,edge.y+(width?drop:0),edge.z+edge.rightZ*x)
        surface.uv.push(x,edge.distance)
        surface.lanes.push(edge.half+footwayWidth,7,TRAM_ROAD_RANK,1)
      }
    }
    surface.indices.push(k,k+1,k+2,k+2,k+1,k+3)
  }

  /** 书香街与独立电车道平交，原支路在轨床下约二十厘米。
   * 依次接旧街、两股钢轨和黄浦路坡口，沿用实测的斜交角和正向股道。 */
  xueyuanCrossing(track:Track,d:number){
    const reversed=track.stops[0].at>track.stops.at(-1)!.at
    const frame=track.frame(d,reversed)
    if(reversed){
      frame.yaw+=PI
      frame.pitch*=-1
    }
    const surface=this.approaches
    const widths=[[-13.8,-.248],[-10.5,-.177],[-6.67,-.056],[2.12,-.056],[4.51,-.106],[6.36,-.168],[7.98,-.25]]
    for(const [index,[x,rise]] of widths.entries()){
      const k=surface.xyz.length/3
      for(const side of [-1,1]){
        const position=frame.local(x,rise,-(.056*x-.054)+3.22*side)
        surface.xyz.push(position.x,position.y,position.z)
        surface.uv.push(side*3.22,x)
        surface.lanes.push(3.22,-2,2,1)
        const i=surface.kerb.length/3
        surface.kerb.push(position.x,position.y,position.z,position.x,position.y-.72,position.z)
        surface.shade.push(.25,.26,.25,.13,.14,.13)
        if(index)surface.walls.push(i-4,i-3,i,i,i-3,i+1)
      }
      if(index)surface.indices.push(k-2,k-1,k,k,k-1,k+1)
    }
  }

  override add(group:T.Group,m:Materials,night:boolean){
    super.add(group,m,night)
    this.approaches.add(group,m,night)
  }
}

/** 从雨水沟、路缘石、人行道铺到外侧挡墙。坡口内的路缘埋入沥青，避免白色横条压到车道上。 */
function sidewalk(surface:TramPavement,track:Track,a:Edge,b:Edge,side:number,cuts:Driveway[]){
  const start=drivewayAt(cuts,track.chainage(a.distance))
  const end=drivewayAt(cuts,track.chainage(b.distance))
  if(start.ramp || end.ramp)surface.apron(a,b,side,Math.min(start.drop,end.drop))
  const first=surface.kerb.length/3
  for(const [edge,{ramp,drop}] of [[a,start],[b,end]] as const){
    const origin=edge.half-10.05
    const at=track.chainage(edge.distance)
    const beyond=Math.max(-at,at-track.line.stations.at(-1)!.at)
    const taper=smooth((terminalReach-2-beyond)/9)
    const curb=.209*(1-ramp)-.025*ramp
    const walk=footwayRise*(1-ramp)-.03*ramp
    const stone=.52*(1-ramp)+.194*ramp
    const paving=(.19+.236*taper)*(1-ramp)+.19*ramp
    const vertex=(x:number,y:number,brightness:number)=>{
      const offset=side*(origin+x)
      const rise=y>0?y*taper:y
      surface.kerb.push(edge.x+edge.rightX*offset,edge.y+rise,edge.z+edge.rightZ*offset)
      surface.shade.push(brightness,brightness*1.03,brightness*1.04)
    }
    vertex(9.678,.006-.036*ramp,.205)
    vertex(9.772,.006-.036*ramp,.204)
    vertex(9.784,curb,stone*.89)
    vertex(curbStart+.008,curb,stone)
    vertex(10.05,walk,paving)
    vertex(sidewalkEdge,walk+drop*ramp,paving*.92)
    vertex(sidewalkEdge,-2.77,paving*.55)
  }
  for(let i=first;i<first+6;i++){
    surface.walls.push(i,i+7,i+1,i+1,i+7,i+8)
  }
}

/** 前后路段共用同一横断面，曲线外侧路缘不会开裂。接轨道路、步道和桥面各自连续。 */
export function tramRoadSurface(track:Track,start:number,meters:number) {
  const surface=new TramPavement()
  const [left,right]=streetPlan(track).cuts
  if(track.line.id==='dl202'){
    const crossing=track.distanceAt(7362)
    if(crossing>=start && crossing<start+meters)surface.xueyuanCrossing(track,crossing)
  }
  let previous:Edge|undefined
  for(const d of tramSections(track,start,meters)){
    const meter=track.chainage(d)
    const separate=track.line.id==='dl202' && detachedRails(meter)
    const regular=Number.isInteger((d-start)/2)
    if(!regular && separate)continue
    const axis=avenueSection(track,d)
    const offset=axis.half-10.05
    const bridge=!separate && track.environment(d)==='elevated'
    const edge:Edge={
      x:axis.x,y:axis.y,z:axis.z,distance:d,half:axis.half,
      rightX:axis.rightX,rightZ:axis.rightZ,junction:bridge?0:drivewayAt(left,meter).ramp,
    }
    // 路面保留等距顶点，供车流和轮胎接地共用。公铁合用桥的底板和人行道另按桥台分段。
    if(regular)surface.append(edge,separate?-6:7,separate?4:TRAM_ROAD_RANK,!previous,bridge?0:drivewayAt(right,meter).ramp)
    if(previous){
      const elevated=!separate && track.environment((d+previous.distance)*.5)==='elevated'
      if(elevated){
        surface.deck(previous,edge,sidewalkEdge-10.05,.79)
        if(track.environment(previous.distance-.001)!=='elevated')surface.closeSection(previous,offset+sidewalkEdge,-.79,-.79)
        if(track.environment(d+.001)!=='elevated')surface.closeSection(edge,offset+sidewalkEdge,-.79,-.79)
      }
      for(const side of [-1,1]){
        if(elevated){
          // 两侧步道与街面共边，内侧防撞墙把步道和车流隔开，外栏固定在桥面上。
          surface.strip(previous,edge,side*(offset+2.21),side*.255,.01,-1.47,.375)
          surface.strip(previous,edge,side*(offset+9.76),side*.29,.43,-.79,.49)
          surface.strip(previous,edge,side*(offset+9.845),side*.123,.858,.71,.37)
          surface.strip(previous,edge,side*(offset+curbStart),side*footwayWidth,footwayRise,-.79,.426)
          surface.strip(previous,edge,side*(offset+sidewalkEdge-.24),side*.24,.424,footwayRise,.51)
          for(const y of [.826,1.261]){
            surface.strip(previous,edge,side*(offset+bridgeRail-.046),side*.092,y,y-.078,.34)
          }
        }else sidewalk(surface,track,previous,edge,side,side<0?left:right)
      }
    }
    previous=edge
  }
  overpassShade(surface,track.line.id)
  overpassShade(surface.approaches,track.line.id)
  return surface
}

function streetBarrier(track:Track,d:number){
  if(track.platform(d,3))return false
  if(track.environment(d)==='elevated')return true
  const along=track.chainage(d)
  return track.line.id==='dl202' && along>3100 && !intersections.dl202.some(m=>Math.abs(m-along)<9)
}

/** 外栏按两米一段的路面落柱。内栏用真实断面的端点连杆，弯道和桥头都能收在立柱上。 */
function fencePosts(b:Batch,track:Track,d:number){
  for(const middle of [d-1,d+1]){
    if(track.environment(middle)!=='elevated')continue
    for(const delta of [-1,1]){
      const end=track.environment(middle+delta*2)!=='elevated'
      if(!end && (delta===1 || (middle-1)%4!==0))continue
      const tip=end?track.tramBridgeEnds.find(at=>(at-middle)*delta>=0 && (at-middle)*delta<=2):undefined
      const at=tip??middle+delta
      const frame=track.frame(at)
      frame.batch(b)
      for(const side of [-1,1]){
        const base=side<0?-track.gap(at):0
        const x=base+side*9.9065
        b.box(0x808d91,x,.526,0,end?.222:.092,.56,end?.162:.098,b.m.metal)
        b.box(0x758890,base+side*bridgeRail,.766,0,.112,.853,.108,b.m.metal)
        if(end || at%12===0)b.box(0xffcb71,x-side*(end?.12:.057),.646,0,.031,.108,.096,b.m.flat)
      }
    }
  }
  if(!streetBarrier(track,d))return
  const end=!streetBarrier(track,d+4)
  for(const side of [-1,1]){
    const a=track.frame(d-2,side<0),c=track.frame(d+2,side<0)
    const x=side*1.888
    b.at()
    for(const y of [.416,.913]){
      const left=a.local(x,y),right=c.local(x,y)
      b.beam(0x638796,[left.x,left.y,left.z],[right.x,right.y,right.z],.055,b.m.metal)
    }
    a.batch(b)
    b.pole(0xa5b7c1,x,.545,0,.077,.921,b.m.metal)
    if(end){
      c.batch(b)
      b.pole(0xa5b7c1,x,.545,0,.077,.921,b.m.metal)
    }
  }
}

/** 嵌入式槽形轨道。202 独立高架区间保留接触网、检修道与栏杆。 */
export function tramRoad(b:Batch,posts:Batch,track:Track,d:number,detail:boolean){
  const m=b.m
  const s=track.chainage(d)
  if(track.line.id==='dl202' && detachedRails(s)){
    independentTramway(b,track,d,detail)
    return
  }
  const p=track.frame(d)
  const bridge=track.environment(d)==='elevated'
  const platform=track.platform(d,3)
  const avenue=track.line.id==='dl201'
  const exclusive=!avenue && s>3100
  const gap=track.gap(d)
  const mid=-gap*.5
  const streets=intersections[track.line.id]
  const atStreet=!bridge && streets.some(value=>Math.abs(value-s)<9)
  const span=track.span(d)
  const nightPole=(d-2)%28===0
  if(!avenue)fencePosts(b,track,d)
  // 共用道路桥的主梁依照实际桥头截短。桥墩、接触网杆仍按原来的绝对位置放置。
  const joint=track.tramBridgeEnds.find(at=>at>d-2 && at<d+2)
  if(bridge || joint!==undefined){
    let from=d-2,to=d+2
    if(joint!==undefined){
      if(track.environment(from)==='elevated')to=joint
      else from=joint
    }
    const center=(from+to)*.5
    track.frame(center).batch(b,track.span(center,to-from)*.25)
    b.box(0x969da0,mid,-.857,0,gap+4.45,1.31,4.366)
    for(const dir of [-1,1]){
      for(const across of [4.38,8.52]){
        b.box(0x969f9f,mid+dir*(gap*.5+across),-1.071,0,.594,.625,4.14)
      }
    }
  }
  p.batch(b,span*.25)
  if(bridge){
    if(nightPole){
      const size=Math.max(9,track.drop(d)+4.78)
      b.box(0xa6b1b1,mid,-1.758,0,gap+23.1,.831,1.583)
      for(const dir of [-1,1]){
        b.beam(0x9ca7a7,[mid+dir*.468,-4.23,0],[mid+dir*7.31,-1.836,0],.918)
      }
      b.box(0x9eaaa9,mid,-2.011-size*.5,0,1.895,size,1.611)
    }
  }else if(!atStreet){
    for(const dir of [-1,1]){
      const x=dir>0?0:-gap
      if(detail && !platform && (d-2)%24===0){
        const drain=x+dir*9.56
        b.box(0x353c3d,drain,-.055,0,.38,.018,.671)
        for(let i=-3;i<=3;i++)b.box(0x777e7a,drain,-.042,i*.084,.328,.016,.034,m.metal)
      }
    }
  }else{
    if(streets.some(value=>s-value>=2 && s-value<6)){
      for(let i=-14;i<=14;i++){
        b.box(0xebebdf,mid+i*.737,-.053,0,.367,.014,2.68)
      }
      for(const side of [-1,1]){
        const cuts=streetPlan(track).cuts[side<0?0:1]
        let at=d
        while(Math.abs(at-d)<32 && drivewayAt(cuts,track.chainage(at)).ramp>0)at-=side
        if(track.environment(at)!=='ground')continue
        track.frame(at,side<0).batch(b)
        signal(b,side*10.341)
      }
    }
  }
  for(const opposite of [false,true]){
    const dir=opposite?-1:1
    const f=track.frame(d,opposite)
    f.batch(b,span*.25)
    if(detail && !bridge && !atStreet && (d-2)%12===0){
      b.box(0x5d605d,0,-.017,0,3.81,.008,.024)
      b.box(0x95948c,0,-.016,.019,3.81,.009,.012)
    }
    if(exclusive && !atStreet && detail){
      for(let i=0;i<5;i++){
        track.frame(d-1.6+i*.8,opposite).batch(b)
        for(const sign of [-1,1])b.box(0x686966,sign*.7175,-.01,0,.561,.016,.142)
      }
    }
    if(!nightPole || atStreet)continue
    const c=opposite?b:posts
    f.batch(c)
    const x=dir*(bridge?2.151:10.367)
    c.pole(0x747b79,x,3.329,0,.151,6.795,m.metal)
    c.pole(0x355360,x,.679,0,.252,1.328)
    if(!bridge)c.box(0xb9b7ac,x,.141,0,.569,.361,.596)
    c.beam(0x3e4543,[x,6.321,0],[0,5.696,0],.047)
    c.beam(0x545e5d,[0,5.696,0],[-dir*gap*.5,5.673,0],.04)
    c.beam(0x575e60,[0,5.704,0],[0,5.259,0],.045)
    c.pole(0x713b2c,0,5.517,0,.133,.235)
    for(let i=0;i<3;i++)c.pole(0x995f41,0,5.442+i*.071,0,.177,.034)
    c.box(0x46494a,0,5.284,0,.313,.05,.083)
    if(!bridge){
      c.beam(0x9ba5a6,[x,6.742,0],[x-dir*1.79,7.345,0],.073)
      c.soft(0xced4d0,x-dir*2.087,7.338,0,.981,.157,.352,m.metal)
      c.box(0xfff9d1,x-dir*2.087,7.256,0,.771,.05,.255,m.flat)
    }
  }
}

function nameBoard(m:Materials,track:Track,stop:Stop){
  const line=track.line
  return m.surface('电车站牌'+stop.index,()=>paint(1080,330,c=>{
    c.fillStyle='#fffcf1'
    c.fillRect(0,0,1080,330)
    c.fillStyle=line.color
    c.fillRect(0,0,218,330)
    c.fillRect(218,241,862,89)
    text(c,line.number,109,141,108,'#fff','center',194,800)
    text(c,'有轨电车',109,234,41,'#fff')
    text(c,stop.name,649,103,109,'#1c3742','center',786)
    text(c,stop.en,649,198,43,'#426372','center',781,540)
    text(c,'开往 '+track.stops.at(-1)!.name+'  →',650,286,53,'#ffffff','center',814)
  }),true)
}

/** 露天站采用路侧安全岛，护栏留出上下客区。 */
export function tramStop(b:Batch,track:Track,stop:Stop){
  const m=b.m
  const island=tramIsland(track.line)
  const {height,length,mid,bay,signX,signZ}=island
  for(const side of [-1,1]){
    const center=side===1?0:-track.gap(stop.distance)
    const edge=center+side*island.edge
    const x=edge+side*2.248
    b.box(0x999b93,x,height*.5-.272,mid,4.497,height+.536,length,m.lit)
    b.box(0xc5c1b6,x,height-.036,mid,4.513,.072,length,m.metal)
    b.box(0xffd469,edge+side*.372,height+.009,mid,.183,.022,length,m.flat)
    b.box(0xffffeb,edge+side*.088,height+.006,mid,.074,.022,length)
    for(let d=-6.93;d<length-7;d+=1.38){
      b.box(0x999a93,x,height+.006,d,4.411,.012,.025)
      b.box(0x8f8a77,edge+side*.051,height-.107,d,.093,.216,.043)
    }
    const back=center+side*island.back
    for(const y of [.243,.642,1.034])b.box(0x547174,back,height+y,mid,.071,.055,length,m.metal)
    for(let d=-6.904;d<length-6.99;d+=1.854)b.pole(0x749193,back,height+.563,d,.074,1.123,m.metal)
    for(const s of [-1,1]){
      b.box(0x456473,back-side*.574,height+1.655,mid+s*(bay*.5-.289),.135,3.22,.13,m.metal)
      b.box(0x415761,back-side*1.43,height+3.316,mid+s*(bay*.5-.175),2.722,.174,.144,m.metal)
    }
    b.box(0xd7e3df,back-side*1.38,height+3.441,mid,2.881,.158,bay+.374)
    b.box(track.line.color,back-side*2.824,height+3.339,mid,.123,.296,bay+.506)
    b.box(0x99b3ce,back-side*.57,height+1.586,mid,.105,2.614,bay-.51,m.glass)
    const counter=center+side*signX
    b.pole(0x31535a,counter,height+1.52,signZ,.087,3.065,m.metal)
    const sign=nameBoard(m,track,stop)
    b.box(0x31464b,counter,height+2.815,signZ,3.112,1.024,.101)
    b.panel(sign,counter,height+2.816,signZ+.063,3.041,.949)
    b.panel(sign,counter,height+2.816,signZ-.063,3.041,.949,PI)
    b.panel(sign,back-side*.721,height+2.004,mid,3.082,.951,-side*PI/2)
  }
}

interface Footway {
  start:number
  end:number
  side:number
  offset:number
  seed:number
  speed:number
  person?:Passenger
}

/** 把步行路线限制在连续的人行道内，给路口、站岛与高架两端留出空间。 */
export function footways(track:Track) {
  const walks:Footway[]=[]
  const junctions=intersections[track.line.id]
  let start=0
  const random=randomSeed(track.line.id==='dl201'?201:202)
  for(let d=0;d<=track.length+2;d+=2){
    const meter=track.chainage(d)
    if(d<track.length && track.environment(d)!=='elevated' && !junctions.some(j=>Math.abs(j-meter)<12))continue
    const length=d-start-5
    if(length>=13){
      for(const side of [-1,1]){
        const cells=Math.max(1,Math.floor(length/(track.line.id==='dl201'?38:49)))
        for(let i=0;i<cells;i++){
          if(random()<.18)continue
          const seed=Math.floor(random()*100003)
          const begin=start+2.5+i*length/cells
          const end=begin+length/cells
          const speed=.836+random()*.585
          const clear=clearWalk(track,begin+1.57,end-1.57,side,seed)
          if(clear)walks.push({...clear,side,seed,speed})
        }
      }
    }
    start=d+2
  }
  return walks
}

/** 贴近电车的两条机动车道沿同一条平顺曲线行驶，与远景的原始 OSM 交通分开。 */
export class TramTraffic {
  group=new T.Group()
  private models=new Map<VehicleKind,T.InstancedMesh>()
  private shadow:T.InstancedMesh
  private matrix=new T.Matrix4()
  private rotation=new T.Euler()
  private tint=new T.Color()
  private size=new T.Vector3()
  private walks:Footway[]
  private lanes:MotorLane[]
  private lastTrafficTime=0
  constructor(private m:Materials,private track:Track,night:boolean){
    this.walks=footways(track)
    this.lanes=[new MotorLane(track,-1),new MotorLane(track,1)]
    for(const kind of ['car','suv','van'] as const) {
      const mesh=trafficInstances(m,night,40,true,kind)
      // 即使某车型此刻不在可见区，也要在首次编译着色器时提供颜色属性。
      mesh.setColorAt(0,new T.Color(0xffffff))
      mesh.count=0
      mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
      mesh.instanceColor!.setUsage(T.DynamicDrawUsage)
      mesh.frustumCulled=false
      mesh.name='电车街道 · '+kind
      this.models.set(kind,mesh)
      this.group.add(mesh)
    }
    this.shadow=trafficInstances(m,night,64,true)
    this.shadow.frustumCulled=false
    this.group.add(this.shadow)
  }
  private pedestrians(d:number,elapsed:number,dt:number,low:boolean){
    const reach=low?55:104
    for(const walk of this.walks){
      if(walk.end<d-reach-16 || walk.start>d+reach+16){
        if(walk.person){
          walk.person.dispose()
          walk.person=undefined
        }
        continue
      }
      const {start,end,speed,side,seed}=walk
      const state=walkCycle(elapsed+seed*.7413,start,end,speed)
      const away=Math.abs(state.at-d)
      if(!walk.person && away<=reach+14){
        const group=seed%8===0?elders:commuters
        const appearance=randomSeed(seed^0x364785b2)
        walk.person=new Passenger(this.m,seed,false,group[Math.floor(appearance()*group.length)])
        walk.person.root.name='街边行人 '+walk.person.root.userData.character
        this.group.add(walk.person.root)
      }
      if(!walk.person)continue
      walk.person.streetPresence(smooth((reach+7-away)/(low?14:22)))
      if(!walk.person.root.visible)continue
      const p=streetPoint(this.track,state.at,side,walk.offset,footwayRise)
      walk.person.place(p.x,p.y,p.z,p.yaw+PI+state.yaw)
      walk.person.pose(state.traveling?'Walk':'Stand',dt,state.traveled)
    }
  }
  update(d:number,elapsed:number,dt:number,low:boolean) {
    this.pedestrians(d,elapsed,dt,low)
    this.updateCars(d,elapsed)
  }

  /** 车流沿完整线路推进。高架口和地块切换不会重新抽取车型或者截断这一辆车。 */
  updateCars(d:number,elapsed:number){
    const delta=elapsed-this.lastTrafficTime
    this.lastTrafficTime=elapsed
    for(const mesh of this.models.values())mesh.count=0
    this.shadow.count=0
    const colors=[0xf2eee6,0xc2c5c6,0x283847,0x6d8896,0xd1d7de,0x8f353d,0x26597f,0xeee9d9]
    for(const lane of this.lanes){
      const dir=lane.direction
      // 按发车时间保持前后次序。每台车都会在同一弯道平顺减速，不会追尾或中途换车型。
      const {interval,stagger}=lane
      const clock=dir*elapsed
      const from=lane.atTrack(d-330),to=lane.atTrack(d+330)
      const first=Math.floor((from.seconds-stagger-clock)/interval)
      const last=Math.ceil((to.seconds-clock)/interval)
      for(let i=first;i<=last;i++){
        const rand=randomSeed(i*937+dir*8377)
        const time=i*interval+clock+rand()*stagger
        if(time<from.seconds || time>to.seconds)continue
        const {meters:at,speed,braking}=lane.motionAt(time)
        const kind=rand()<.61?'car':rand()<.64?'suv':'van'
        const [width,length]=vehicleMetrics[kind]
        const local=lane.pose(at,length)
        const mesh=this.models.get(kind)!
        const presence=smooth(Math.min(at-from.meters,to.meters-at)/58)
        mesh.geometry.getAttribute('visibility').setX(mesh.count,presence)
        this.shadow.geometry.getAttribute('visibility').setX(this.shadow.count,presence)
        this.rotation.set(local.pitch,local.yaw,local.roll,'YXZ')
        this.matrix.makeRotationFromEuler(this.rotation).setPosition(local.x,local.y,local.z)
        mesh.setMatrixAt(mesh.count,this.matrix)
        rollWheels(mesh,kind,at*dir,speed*delta,braking,local.twist)
        mesh.setColorAt(mesh.count++,this.tint.setHex(colors[Math.floor(rand()*colors.length)]))
        this.matrix.multiply(flatShadow).scale(this.size.set(width*1.47,length*1.27,1)).setPosition(local.x,local.y+.018,local.z)
        this.shadow.setMatrixAt(this.shadow.count++,this.matrix)
      }
    }
    uploadCars(this.shadow)
    for(const mesh of this.models.values())uploadCars(mesh)
  }
  dispose(){
    for(const walk of this.walks)walk.person?.dispose()
    release(this.group)
  }
}
