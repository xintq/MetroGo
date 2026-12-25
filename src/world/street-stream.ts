import type {GeoTile} from './street-projection'
import type {Road} from './roads'
import {ON_BRIDGE} from './road-plan'
import {RAISED_DECK} from './viaduct'

const NEIGHBORS=[[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[1,-1],[-1,1],[1,1]]
export const WHOLE_STREET_BLOCK=256

/** 以铺装的后一截面编号判断。短引桥通常仍然属于同一条地面道路。 */
function raised(road:Road,i:number){
  if(road.bridge || ((road.points[5*i+4]|road.points[5*i-1])&RAISED_DECK))return true
  if((road.street?.flags[i-1]??0)&ON_BRIDGE)return true
  if(!road.overpass && !road.waterBridge)return false
  for(const span of [road.overpass,road.waterBridge]){
    if(span && road.points[5*i+3]*.01>span.from && road.points[5*i-2]*.01<span.to)return true
  }
  return false
}

/** 同一条路可以先后经过好几座独立短桥。只关联连续架空的部分，不能沿路名把中间街区全装进来。 */
export function bridgeNeighbors(tiles:Record<string,GeoTile>,roads:Road[]){
  const sections=new Map<number,[string,number,number][]>()
  for(const [key,tile] of Object.entries(tiles)){
    for(const [id,from,to] of tile.ways??[]){
      const road=roads[id]
      if(road.retired)continue
      // 不跨地块、也不延伸到道路端点的桥段已完整属于一个地块。
      if(road.street?.quayStart===undefined && !raised(road,from+1) && !raised(road,to)){
        const afterBridge=from>0 && raised(road,from)
        const beforeBridge=to<road.points.length/5-1 && raised(road,to+1)
        if(!afterBridge && !beforeBridge)continue
      }
      let parts=sections.get(id)
      if(!parts)sections.set(id,parts=[])
      parts.push([key,from,to])
    }
  }
  const spans:Set<string>[]=[]
  const starts=new Map<number,Set<string>>(),ends=new Map<number,Set<string>>()
  for(const [id,parts] of sections){
    const road=roads[id],last=road.points.length/5-1
    // 恰好在边界落地时也要保留对岸的接坡。两侧地块的道路都可能只在相接点落地。
    const add=(a:number,b:number)=>{
      const keys=new Set<string>()
      for(const [key,from,to] of parts)if(to>=a && from<=b)keys.add(key)
      if(!keys.size)return
      spans.push(keys)
      if(a===0)starts.set(id,keys)
      if(b===last)ends.set(id,keys)
    }
    if(road.bridge || road.street?.quayStart!==undefined){
      add(0,last)
      continue
    }
    let start=-1
    for(let i=1;i<=last;i++){
      if(raised(road,i)){
        if(start<0)start=i-1
      }else if(start>=0){
        add(start,i-1)
        start=-1
      }
    }
    if(start>=0)add(start,last)
  }
  // 以现有连续车流的顺序接跨编号桥面。中间一旦落地，下一段高架就另起一组。
  for(const [id,road] of roads.entries()){
    const next=road.through??road.street?.continuation
    if(!next)continue
    let previous=ends.get(id)
    for(const other of next){
      const head=starts.get(other)
      if(previous && head)for(const key of previous)head.add(key)
      previous=ends.get(other)
    }
  }
  const result=new Map<string,Set<string>>()
  for(const ids of spans){
    if(ids.size<2)continue
    for(const key of ids){
      let row=result.get(key)
      if(!row)result.set(key,row=new Set())
      for(const neighbor of ids)if(neighbor!==key)row.add(neighbor)
    }
  }
  return result
}

/** 桥跨越多个地块时，以整座桥为单位加载远处的路面和支承。只向外找一圈，
 * 避免相接的多座立交把整条线路上的所有街区一起装进内存。 */
export function outerStreets(tiles:Record<string,GeoTile>,live:Set<string>,bridges:Map<string,Set<string>>){
  const desired=new Map<string,number>()
  for(const key of live){
    for(const other of bridges.get(key)??[])if(!live.has(other))desired.set(other,WHOLE_STREET_BLOCK)
  }
  const cores=[...live,...desired.keys()]
  for(const key of cores){
    const [x,y]=key.split('-').map(Number)
    for(const [i,[dx,dy]] of NEIGHBORS.entries()){
      const other=(x-dx)+'-'+(y-dy)
      const tile=tiles[other]
      if(!tile || (!tile.ways?.length && !tile.junctions) || live.has(other) || desired.get(other)===WHOLE_STREET_BLOCK)continue
      if(tile.berths?.some(b=>b.kind==='pier')){
        // 码头始终随承台完整显示。承台也是延伸路面的起点，岸侧引道不能在水边收断。
        desired.set(other,WHOLE_STREET_BLOCK)
        cores.push(other)
      }else desired.set(other,(desired.get(other)??0)|(1<<i))
    }
  }
  return desired
}

export const STREET_REFRESH=64
export const STREET_RETAIN=140
export const STREET_LOW_RADIUS=725
export const STREET_HIGH_RADIUS=1060

/** 地形和建筑、道路、植被各用一帧。首屏和进洞预备不需要推迟换入。 */
export function denseDistrict(tile:GeoTile){
  return tile.b.length>120 || (tile.junctions?.faces.length??0)>10000 || (tile.ways?.length??0)>80
}

export interface StreetChanges {
  retire:string[]
  prepare?:string
  show:string[]
}

function bounds(tiles:Record<string,GeoTile>){
  return Object.entries(tiles).map(([key,{c}])=>{
    const x=[c[0],c[2],c[4],c[6]],z=[c[1],c[3],c[5],c[7]]
    return {
      key,left:Math.min(...x),right:Math.max(...x),top:Math.min(...z),bottom:Math.max(...z),
      cx:(c[0]+c[6])*.5,cz:(c[1]+c[7])*.5,gap:0,distance:0,
    }
  })
}

/** 每帧准备一个近景街区和最多两个外围路网。撤下的街区如仍需接路，当帧换成远景。
 * 新街区与外围路面都准备齐后再换入。等待期间沿用原有远景，不露出缺少后半截的道路。 */
export class StreetStream {
  readonly visible=new Set<string>()
  upcoming:readonly string[]=[]
  /** 0 表示只预备，不可见。其余为四边和四角的掩码，或整块加载。 */
  readonly background=new Map<string,number>()
  private layout:ReturnType<typeof bounds>
  private lastX=Infinity
  private lastZ=Infinity
  private low=false
  private staged=new Set<string>()
  private pending:string[]=[]
  private queue:string[]=[]
  private wanted=new Map<string,number>()

  constructor(private tiles:Record<string,GeoTile>,readonly bridges?:Map<string,Set<string>>){
    this.layout=bounds(tiles)
  }

  get ready(){
    return Number.isFinite(this.lastX) && !this.pending.length && !this.queue.length
  }

  /** 画面未切换时也可准备远端桥台所在的地形和临街楼体。 */
  needsBackdrop(key:string){
    return this.background.get(key)===WHOLE_STREET_BLOCK ||
      (this.background.has(key) && this.wanted.get(key)===WHOLE_STREET_BLOCK)
  }

  private plan(x:number,z:number,low:boolean,retire:string[]){
    this.lastX=x
    this.lastZ=z
    this.low=low
    const radius=low?STREET_LOW_RADIUS:STREET_HIGH_RADIUS
    const keep=new Set<string>()
    this.pending=[]
    for(const block of this.layout){
      const dx=Math.max(0,block.left-x,x-block.right)
      const dz=Math.max(0,block.top-z,z-block.bottom)
      block.gap=Math.hypot(dx,dz)
      block.distance=Math.hypot(block.cx-x,block.cz-z)
    }
    this.layout.sort((a,b)=>a.gap-b.gap || a.distance-b.distance)
    // 在当前近景之外只预备少量较密集街区的楼影，不提前显示楼房或道路。
    const upcoming:string[]=[]
    for(const {key,gap} of this.layout){
      if(gap>=radius+(this.visible.has(key)?STREET_RETAIN:0)){
        const tile=this.tiles[key]
        if(gap<radius+380 && upcoming.length<6 && !tile.wallShade && tile.b.length>=16)upcoming.push(key)
        continue
      }
      keep.add(key)
      if(this.visible.has(key))continue
      if(!this.staged.has(key))this.pending.push(key)
    }
    this.upcoming=upcoming
    for(const key of this.staged){
      if(keep.has(key))continue
      this.staged.delete(key)
      retire.push(key)
    }
    if(this.bridges){
      this.wanted=outerStreets(this.tiles,keep,this.bridges)
      for(const key of this.background.keys()){
        if(!keep.has(key) && !this.wanted.has(key))this.background.delete(key)
      }
    }
    for(const key of this.visible){
      if(keep.has(key))continue
      if(this.wanted.has(key))this.background.set(key,0)
      this.visible.delete(key)
      retire.push(key)
    }
    this.queue=[]
    for(const {key} of this.layout){
      if(this.wanted.has(key) && !this.background.has(key))this.queue.push(key)
    }
  }

  update(x:number,z:number,low:boolean):StreetChanges|undefined {
    const refresh=low!==this.low || Math.hypot(x-this.lastX,z-this.lastZ)>STREET_REFRESH
    if(!refresh && this.ready)return
    const retire:string[]=[],show:string[]=[]
    if(refresh)this.plan(x,z,low,retire)
    const prepare=this.pending.shift()
    if(prepare)this.staged.add(prepare)
    for(let i=0;i<2 && this.queue.length;i++)this.background.set(this.queue.shift()!,0)
    if(this.ready){
      for(const key of this.staged){
        this.visible.add(key)
        this.background.delete(key)
        show.push(key)
      }
      this.staged.clear()
    }
    if(this.bridges && this.background.size && (refresh || this.ready)){
      // 只以本帧能看见的街区计算渐隐，不能提前对准仍在排队的街区。
      const masks=this.ready?this.wanted:outerStreets(this.tiles,this.visible,this.bridges)
      for(const key of this.background.keys())this.background.set(key,masks.get(key)??0)
    }
    return {retire,prepare,show}
  }
}
