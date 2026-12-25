import {Vector2} from 'three'
import {groundAt, type GeoTile} from './street-projection'
import type {LocalStreetEnd} from './street-access'
import type {StreetGround} from './street-grounds'
import {terrainSurface} from './terrain-grid'
import type {Road} from './roads'

// 每个断面的标志描述从该处出发的路段，与原始路口、轨道净空和交通排程标记分开。
export const REPLACED = 1
export const NO_LEFT = 2
export const NO_RIGHT = 4
export const NO_LIGHT = 8
export const ON_BRIDGE = 16
export const NO_POST = 32
export const LEFT_BANK = 64
export const RIGHT_BANK = 128
// 四城最长线路的坐标约为 44 千米。按 1/256 米对齐的共边能精确存入单精度缓冲区。
export const STREET_GRID = 256
// 上层接线、直段与边墙合用同一厚度，不能把接岸处的落地墙深套到悬空一侧。
export const STREET_DECK_DEPTH = .9

export interface StreetMouth {
  side:number
  length:number
  height:number
  passage:boolean
  trim?:number
  inside?:{x:number;y:number;z:number}
  shared?:{x:number;y:number;z:number;half:number}
}

export interface StreetProfile {
  flags:Uint8Array
  kerbEnds?:Map<number,number>
  medianOnly?:Set<number> // 岔口前仅补齐低路缘，保持原隔离栏的退距
  closedSpur?:boolean
  courtEntry?:number // 斜接楼顶庭院的 OSM 轮廓号
  quayStart?:number // 进入码头承台的起始断面，岸侧仍沿用地面路基
  stripe?:[shift:number,first:number,last:number] // 标线累计里程（米）、两端延续的断面数
  continuation?:number[] // 同一条连续行车路线的后续公路编号，互不重复
  guide?:[number,number,number,number][] // 转弯取样半距、最大车型、起点和终点斜角退距（米）
  speeds?:number[][] // 非匀速车道的速度控制点，每点为累计厘米、厘米每秒
  mouths?:StreetMouth[]
  entrances?:number
  outside?:number
  fadeRange?:[before:number,after:number]
  fadeNodes?:Map<number,number>
  trim?:Map<number,[number,number]>
  posts?:Map<number,[number,number,number,number]>
  frames?:Map<number,number[]>
  bents?:Map<number,number[][]>
  piers?:number[][]
}

export interface JunctionSheet {
  kerbEnds?:[edge:number,caps:number][] // 外挑路缘接齐边墙时的起、终端封口
  walkNodes?:number[] // 两个圆形路头共用的行人连接位置
  walkCuts?:[side:number,start:number,stop:number][] // 同层步道的护栏开口，按边段万分比计
  curbCuts?:[side:number,start:number,stop:number][] // 普通路缘仅在步道宽度内退让
  paint?:number[] // 顶点、横向厘米、纵向厘米、半径或宽度厘米、回车场/回车环/泊位/合流主路
  // X、Z 按 1/256 米存储，Y 为毫米，横向偏移、里程和半宽为厘米，最后一位合存等级、车道和路口标记。
  points:number[]
  faces:number[]
  sides:number[] // 两端点号、两端路缘墙深（厘米）、标志（1 桥面，2 齐边墙，4 高路堤，8/16 护栏端帽）
  normals:number[] // 分块边界上共用的外法线，每项为顶点序号和两个千分量
  soffit:number[] // 需要封底的桥面三角形编号
}

export interface Roadbed {
  skip:number[]
  corners:number[]
  faces:number[]
  walls:number[] // 两端均为 X、Z、沥青高程、原地面高程，单位毫米
  flush?:number[] // 贴近另一幅道路时不外挑压顶
}

export interface StreetSites {
  portalGround?:PortalGround
  abutments?:number[] // 桥台前墙，每端 X、顶部、Z、墙脚，单位毫米
  wallFeet?:number[] // 开挖后露出的墙脚延伸，格式与桥台相同
  signs?:LocalStreetEnd[]
  grounds?:StreetGround[]
  // 楼号、该楼沿坡面分段的序号、收回路缘后留下的各块轮廓。标高沿用原分段。
  plots?:Record<number,Record<number,number[][]>>
  aprons?:number[]
  trees?:Partial<Record<'street'|'grove'|'forest'|'planted'|'verge',number[]>>
}

/** 洞顶和护坡归属所在街区。XYZ 为毫米，墙面横坐标和相对轨高为厘米，草被权重为百分数。 */
export interface PortalGround {
  xyz:number[]
  soil:number[]
  soilStart?:number // 从第几个顶点开始属于路端、步道和路堤填土
  siteFill?:[first:number,count:number] // 场地接坡在土层索引中的范围，供离线复核
  walls:number[]
  riprap?:[first:number,count:number] // 护岸块石在墙面索引中的区间，沿水边连续铺设
  casing:number[]
  plants:number[]
  // 高路堤横断面。坡肩和坡脚 X/Z、五个高程均以毫米计，末项为草被权重和中间植株标记。
  verges?:number[][]
  supports?:number[][] // 柱墩和盖梁的中心、方向、尺寸及表面编号
}

const bankOffsets=[0,23,52,79,100]
const bankCover=[.08,.72,1,.31,0]

/** 仅在地块进入视野时还原坡面。相邻地块共用毫米断面，不能改动地图缓存或给同一株树重复编号。 */
export function expandRoadBanks(packed:PortalGround):PortalGround{
  if(!packed.verges?.length)return packed
  const {verges,walls,casing,supports,riprap}=packed
  const xyz=packed.xyz.slice(),soil=packed.soil.slice(),plants=packed.plants.slice()
  for(const rows of verges){
    if(rows.length<20 || rows.length%10)throw new Error('路堤横断面数据不完整')
    for(let i=0;i<rows.length;i+=10){
      const base=xyz.length/6
      const flags=rows[i+9]
      if((flags&127)>100 || (flags&~255)!==0)throw new Error('路堤草被权重无效')
      if(flags&128)plants.push(base+2)
      const dx=rows[i+2]-rows[i],dz=rows[i+3]-rows[i+1]
      for(let j=0;j<5;j++){
        const x=rows[i]+Math.round(dx*bankOffsets[j]/100)
        const z=rows[i+1]+Math.round(dz*bankOffsets[j]/100)
        xyz.push(x,rows[i+4+j],z,0,(flags&127)*bankCover[j],0)
        if(i && j<4){
          const current=base+j,prior=current-5
          soil.push(prior,current,prior+1,current,current+1,prior+1)
        }
      }
    }
  }
  return {xyz,soil,walls,casing,plants,supports,riprap}
}

export interface StreetPlan {
  endArcSteps?:number // 真实道路尽端半圆的分段数，坡脚与路缘共用
  version:number
  roads:number
  delta:number[]
  flags:number[]
  kerbEnds?:[road:number,edge:number,caps:number][] // 左侧起终端用 1、2，右侧起终端用 4、8
  medianReturns?:[road:number,edge:number][] // 按最终路面和路宽核实后接回的分隔带路缘
  junctionNodes?:number[][] // 离线核查的 OSM 共点、两条来路和交点坐标
  omit:number[]
  closedSpurs?:number[] // 只有一端有接线或已停用的独立桥跨，保留模型，禁止自动排车
  courtTies?:[road:number,court:number,section:NonNullable<Road['transitions']>[number]][]
  quays?:{row:number;first:number;way:number;pier:number;tile:string}[]
  stripes?:[road:number,firstRoad:number,shiftCm:number,first:number,last:number][]
  fadeRoutes?:[road:number,beforeCm:number,afterCm:number][]
  fadeNodes?:[road:number,index:number,level:number][] // 同层接缝的可见度，0 到 255
  endAreas?:({row:number;end:0|1;way:number}&(
    {role:'turning_circle'|'turning_loop';node:number;radius:number}|
    {role:'parking';half:number;first:number;depth:number;length:number;spaces:number}
  ))[]
  outer:[number,number][]
  entrances?:[number,number][]
  portals:([number,number,number,number,number]|[number,number,number,number,number,number,number,number])[]
  vaults?:number[][] // 紧凑或两幅道路共享的洞门，按两侧外沿放样。另一幅道路编号为 -1 时是单洞
  banks:number[]
  trim:number[]
  posts:number[]
  frames?:number[]
  bents?:[road:number,edge:number,parts:number[][]][] // 桥隧相交处的盖梁和偏心墩，单位同洞口支座
  piers?:Record<number,number[][]>
  departures?:[number,number[][]][]
  flowRoutes?:number[][] // 每组从首段到末段依次保存，共用首段的车型、速度与发车时刻
  guides?:[number,number,number,number,number,number][] // 道路、车道、取样半距（厘米）、车型上限、两端退距
  speeds?:[number,number,number[]][]
  tramLanes?:Record<string,Record<number,number[]>> // 按正反向保存调整后由电车大道承接的原车道
  truncated?:[number,number][] // 双向路被完全折返记录时保留的最后一个点号
  sites?:Record<string,StreetSites>
  tiles:Record<string,JunctionSheet>
  cuts:Record<string,Roadbed>
}

/** 车流路线与地图中的分段索引分开。每段只能加入一组，滨江路的专用接线保持独立。 */
export function installFlowRoutes(roads:Road[],routes:number[][]){
  if(!routes.length)return
  const assigned=new Set(roads.flatMap((road,id)=>road.through?[id,...road.through]:[]))
  for(const route of routes){
    if(route.length<2)throw new Error('连续车流缺少相邻路段')
    for(const id of route){
      const piece=roads[id]
      if(!piece?.street || assigned.has(id) || piece.retired || piece.street.closedSpur || piece.street.continuation){
        throw new Error('连续车流经过无效、重复或未开放的路段 '+id)
      }
      assigned.add(id)
    }
    roads[route[0]].street!.continuation=route.slice(1)
  }
}

/** 行车、护栏、桥墩与车流共用调整后的中心线。只安装一次，以便方向切换时复用本线缓存。 */
export function applyStreetPlan(roads:Road[],tiles:Record<string,GeoTile>,plan:StreetPlan){
  if(roads.some(r=>r.street))throw new Error('道路图层已加载')
  const truncated=new Map(plan.truncated)
  let count=roads.reduce((sum,r)=>sum+r.points.length/5,0)
  for(const [id,end] of truncated){
    const road=roads[id]
    if(!road || road.one || !Number.isInteger(end) || end<1 || road.points.length!==(end+1)*10){
      throw new Error('折返车道对应的原始路网已变更')
    }
    count-=end+1
  }
  if(plan.version!==2 || plan.roads!==roads.length || plan.delta.length!==count || plan.flags.length!==count){
    throw new Error('道路图层与行车地图不匹配')
  }
  if(plan.closedSpurs?.length){
    const linked=new Set(roads.flatMap(r=>r.through??[]))
    for(const index of plan.closedSpurs){
      if(!roads[index]?.bridge || roads[index].through || linked.has(index)){
        throw new Error('未接通的桥面与当前底图不一致')
      }
    }
  }
  if(truncated.size){
    for(const [id,end] of truncated)roads[id].points.length=(end+1)*5
    for(const tile of Object.values(tiles)){
      if(!tile.ways)continue
      tile.ways=tile.ways.filter(way=>{
        const end=truncated.get(way[0])
        if(end===undefined)return true
        way[2]=Math.min(way[2],end)
        return way[1]<way[2]
      })
    }
  }
  const flags=Uint8Array.from(plan.flags)
  let start=0
  for(const road of roads){
    const size=road.points.length/5
    road.street={flags:flags.subarray(start,start+size)}
    for(let i=0;i<size;i++){
      const delta=plan.delta[start+i]
      if(!delta)continue
      road.points[5*i+1]+=delta*.1
      const joint=road.transitions?.[i]
      if(joint)joint.y+=delta*.001
    }
    start+=size
  }
  for(const index of plan.omit)roads[index].retired=true
  for(const {row,first,way,pier,tile} of plan.quays??[]){
    const road=roads[row],district=tiles[tile]
    if(!road?.street || road.retired || road.street.quayStart!==undefined ||
       !district?.berths?.some(b=>b.way===pier && b.kind==='pier')){
      throw new Error('码头服务路与承台不匹配 '+way)
    }
    // 承台跨越两个街区时，整段铺装和支承必须同帧装卸。
    const last=road.points.length/5-1
    let replaced=0
    for(const block of Object.values(tiles)){
      if(!block.ways?.some(part=>part[0]===row && part[2]>first))continue
      block.ways=block.ways.filter(part=>{
        if(part[0]!==row || part[2]<=first)return true
        replaced+=part[2]-Math.max(first,part[1])
        if(part[1]>=first)return false
        part[2]=first
        return true
      })
    }
    if(first<0 || first>=last || replaced!==last-first)throw new Error('码头接线里程不符 '+way)
    road.street.quayStart=first
    district.ways??=[]
    district.ways.push([row,first,last])
  }
  for(const [index,head,shift,first,last] of plan.stripes??[]){
    const road=roads[index]
    if(!road || road.retired || !roads[head] || road.street!.stripe || shift<0 ||
       Math.min(first,last)<0 || Math.max(first,last)>=road.points.length/5){
      throw new Error('标线接缝所用的道路或累计里程不符')
    }
    road.street!.stripe=[shift*.01,first,last]
  }
  for(const [index,court,section] of plan.courtTies??[]){
    const road=roads[index]
    const last=road.points.length/5-1
    if(!road.bridge || road.transitions?.[last] || section.x===undefined || section.z===undefined ||
       Math.hypot(section.x-road.points[last*5]*.01,section.z-road.points[last*5+2]*.01)>.012 ||
       Math.abs(section.y-road.points[last*5+1]*.01)>.001){
      throw new Error('上层便道与庭院入口不匹配')
    }
    const sections=road.transitions??={}
    sections[last]=section
    road.street!.courtEntry=court
    const yard=Object.values(tiles).flatMap(tile=>tile.courts??[]).find(entry=>entry.way===court)
    if(!yard || !yard.entrances.some(([x,z])=>Math.hypot(x-section.x!,z-section.z!)<.004)){
      throw new Error('上层便道没有对应的庭院')
    }
    yard.gateHalf=section.half
  }
  for(const [index,lane,reach,limit,from=0,to=0] of plan.guides??[]){
    const road=roads[index]
    if(!road || lane<0 || lane>=road.lanes || reach<0 || reach>600 || limit< -2 || limit>4){
      throw Error('弯道通行条件与道路图层不匹配')
    }
    const guides=road.street!.guide??=[]
    guides[lane]=[reach*.01,limit,from*.01,to*.01]
  }
  for(const [index,lane,profile] of plan.speeds??[]){
    const speeds=roads[index].street!.speeds??=[]
    speeds[lane]=profile
  }
  for(const [index,edge,caps] of plan.kerbEnds??[]){
    const ends=roads[index].street!.kerbEnds??=new Map()
    ends.set(edge,caps)
  }
  for(const [index,edge] of plan.medianReturns??[]){
    const street=roads[index].street!
    if(street.flags[edge]&(NO_LEFT|REPLACED|ON_BRIDGE|LEFT_BANK))throw new Error('分隔带路缘未对应普通地面路段')
    const ends=street.medianOnly??=new Set()
    ends.add(edge)
  }
  for(const [index,slots] of plan.departures??[])roads[index].departures=slots
  for(const index of plan.closedSpurs??[]){
    const road=roads[index]
    road.street!.closedSpur=true
    road.departures=Array.from({length:road.lanes},()=>[])
  }
  if(plan.flowRoutes)installFlowRoutes(roads,plan.flowRoutes)
  for(let i=0;i<plan.posts.length;i+=6){
    const street=roads[plan.posts[i]].street!
    const columns=street.posts??=new Map()
    const edge=plan.posts[i+1]
    columns.set(edge,[
      plan.posts[i+2]*.001,plan.posts[i+3]*.001,
      plan.posts[i+4]*.001,plan.posts[i+5]*.001,
    ])
  }
  const frames=plan.frames??[]
  for(let i=0;i<frames.length;i+=9){
    const street=roads[frames[i]].street!
    const columns=street.frames??=new Map()
    columns.set(frames[i+1],frames.slice(i+2,i+9).map(millimeters=>millimeters*.001))
  }
  for(const [index,edge,parts] of plan.bents??[]){
    const bents=roads[index].street!.bents??=new Map()
    bents.set(edge,parts)
  }
  for(const [index,piers] of Object.entries(plan.piers??{}))roads[Number(index)].street!.piers=piers
  for(let i=0;i<plan.trim.length;i+=4){
    const street=roads[plan.trim[i]].street!
    const nodes=street.trim??=new Map()
    nodes.set(plan.trim[i+1],[plan.trim[i+2]*.001,plan.trim[i+3]*.001])
  }
  for(const [index,side] of plan.outer){
    const street=roads[index].street!
    street.outside=(street.outside??0)|(side<0?1:2)
  }
  for(const [index,before,after] of plan.fadeRoutes??[]){
    if(!roads[index]?.street?.stripe || Math.min(before,after)<0 || Math.max(before,after)>8300){
      throw new Error('渐隐路段不能与原图接线对应')
    }
    roads[index].street!.fadeRange=[before*.01,after*.01]
  }
  for(const [row,index,level] of plan.fadeNodes??[]){
    const road=roads[row]
    if(!road?.street || !Number.isInteger(index) || index<0 || index>=road.points.length/5 ||
      !Number.isInteger(level) || level<0 || level>255)throw new Error('渐隐断面与道路不匹配')
    const entries=road.street.fadeNodes??=new Map()
    entries.set(index,level/255)
  }
  for(const [index,side] of plan.entrances??[]){
    const street=roads[index].street!
    street.entrances=(street.entrances??0)|(side<0?1:2)
  }
  for(const row of plan.portals){
    const [index,side,length,height,style]=row
    const street=roads[index].street!
    const entries=street.mouths??=[]
    const inside=row.length===8?{x:row[5]*.001,y:row[6]*.001,z:row[7]*.001}:undefined
    const trim=style&2?(style>>2)*.001:undefined
    entries.push({side,length:length*.01,height:height*.01,passage:!!(style&1),inside,trim})
  }
  for(const [index,side,other,,x,y,z,u,v,w,half,height] of plan.vaults??[]){
    const street=roads[index].street!
    const entries=street.mouths??=[]
    const shared={x:x*.001,y:y*.001,z:z*.001,half:half*.001}
    const inside={x:u*.001,y:v*.001,z:w*.001}
    const trim=other<0 ? 0 : undefined
    entries.push({side,shared,inside,trim,length:Math.hypot(u-x,w-z)*.001,height:height*.001,passage:false})
  }
  for(let i=0;i<plan.banks.length;i+=4){
    const road=roads[plan.banks[i]]
    const edge=plan.banks[i+1]
    const depths=road.banks??={}
    depths[edge]=[plan.banks[i+2],plan.banks[i+3],0]
  }
  for(const [key,patch] of Object.entries(plan.tiles))tiles[key].junctions=patch
  for(const [key,cut] of Object.entries(plan.cuts))tiles[key].roadbed=cut
  for(const [key,sites] of Object.entries(plan.sites??{})){
    const tile=tiles[key]
    tile.streetSites=sites
    if(sites.aprons)tile.aprons=tile.aprons?.filter((_,i)=>!sites.aprons!.includes(i))
  }
}

/** 只替换标高高过道路的那部分三角形。原网格上的楼基、树根和轨道坐标都不移动。 */
export function streetTerrain(tile:GeoTile){
  const mesh=terrainSurface(tile)
  const bed=tile.roadbed
  if(!bed)return mesh
  const {positions,indices,uv}=mesh
  const offset=positions.length/3
  const sample=new Vector2()
  for(let i=0;i<bed.corners.length;i+=3){
    const x=bed.corners[i]*.001,z=bed.corners[i+2]*.001
    positions.push(x,bed.corners[i+1]*.001,z)
    groundAt(tile,x,z,sample)
    uv.push(sample.x,sample.y)
  }
  // 原索引已按地形面号排序。就地压实，避免加载每块时复制整张山体。
  let write=0,skip=0
  for(let i=0;i<indices.length;i+=3){
    if(i===bed.skip[skip]*3){
      skip++
      continue
    }
    indices[write++]=indices[i]
    indices[write++]=indices[i+1]
    indices[write++]=indices[i+2]
  }
  if(skip!==bed.skip.length)throw new Error('路床引用了未加载的地形面')
  indices.length=write
  for(const index of bed.faces)indices.push(index+offset)
  return mesh
}
