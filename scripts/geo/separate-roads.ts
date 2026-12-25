#!/usr/bin/env bun
/** 在独立工作副本中校正公路桥和下穿道路。默认处理重庆，--north 处理其余三城的露天地铁。 */
import { strict as assert } from 'node:assert'
import { join,resolve } from 'node:path'
import { rename } from 'node:fs/promises'
import { gzipSync,gunzipSync } from 'node:zlib'
import { fullTrip } from '../../src/game/network.ts'
import { Train } from '../../src/game/train.ts'
import { Track } from '../../src/world/track.ts'
import { groundAt,terrainHeight,type GeoTile } from '../../src/world/street-projection.ts'
import { edgeAt,type Road } from '../../src/world/roads.ts'
import {throughLanes} from '../../src/world/road-flow'
import { smooth } from '../../src/world/primitives.ts'
import { NEAR_RAIL,NO_OVERHEAD,NO_ROAD_PIER,RAISED_DECK,ROAD_BRIDGE_JOIN } from '../../src/world/viaduct.ts'
import { roadLevels } from './road-crossings'
import { bridgeApproaches } from './bridge-approaches'
import { lowerRails,railContacts,railSurvey,Way } from './rail-sites'
import { railCourse } from './rail-courses'
import { avenueSection } from '../../src/world/tram-avenue'
import { crossings as riverBridges } from '../../src/world/river-city'
import { parallelBridges,riverRoadLevels,waterSupports } from './chongqing/parallel-bridges'
import {connectRiverside,riverside as riversideRoads} from './chongqing/niujiaotuo'

interface Crossing { x:number; z:number; y:number; reach:number }
interface Segment {
  road:number; i:number
  x:number; z:number; dx:number; dz:number
  y:number; dy:number
}
interface Junction {
  source:number; index:number
  other:number; target:number; fraction:number
}
const key=(x:number,z:number)=>Math.floor(x/32)*1_000_000+Math.floor(z/32)
function add<T>(map:Map<number,T[]>,x:number,z:number,value:T){
  const cell=key(x,z)
  if(!map.has(cell))map.set(cell,[])
  map.get(cell)!.push(value)
}
function nearby<T>(map:Map<number,T[]>,x:number,z:number,visit:(item:T)=>void){
  const cell=key(x,z)
  for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
    const items=map.get(cell+1_000_000*i+j)
    if(items)for(const item of items)visit(item)
  }
}
function projection(s:Segment,x:number,z:number){
  const a=x-s.x,b=z-s.z
  const t=Math.max(0,Math.min(1,(a*s.dx+b*s.dz)/Math.max(.0001,s.dx**2+s.dz**2)))
  return {t,d2:(a-t*s.dx)**2+(b-t*s.dz)**2,y:s.y+t*s.dy}
}

/** 反向发车时相邻梁在另一侧。用两次实际投影，覆盖侧式站、岛式站和进站展宽。 */
function railGrid(id:string){
  const grid=new Map<number,Crossing[]>()
  for(const reverse of [false,true]){
    const trip=fullTrip(id)
    if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
    const track=new Track(new Train(id.toUpperCase()+'01',trip))
    const tram=track.line.kind==='tram'
    for(let d=tram?-350:-track.trainLength-20;d<=track.length+(tram?350:24);d++){
      if(track.environment(d)==='tunnel')continue
      if(track.divided(d)){
        const f=track.frame(d)
        add(grid,f.x,f.z,{x:f.x,z:f.z,y:f.y,reach:2.65})
        if(track.platform(d,3)){
          const island=f.local(-7.81,0)
          add(grid,island.x,island.z,{x:island.x,z:island.z,y:f.y,reach:7.25})
        }
        continue
      }
      const gap=track.gap(d)
      const mid=track.frame(d).local(-gap*.5,0)
      if(tram){
        const street=avenueSection(track,d)
        add(grid,mid.x,mid.z,{x:mid.x,z:mid.z,y:mid.y,reach:5.8})
        add(grid,street.x,street.z,{x:street.x,z:street.z,y:street.y,reach:street.half+3.45})
        continue
      }
      const margin=track.platform(d,3)?.right?7.9:2.65
      add(grid,mid.x,mid.z,{x:mid.x,z:mid.z,y:mid.y,reach:gap*.5+margin})
    }
  }
  return grid
}

function roadGrid(roads:Road[]){
  const grid=new Map<number,Segment[]>()
  for(const [road,r] of roads.entries()){
    const p=r.points
    for(let j=5;j<p.length;j+=5){
      const x=p[j-5]*.01,y=p[j-4]*.01,z=p[j-3]*.01
      const dx=p[j]*.01-x,dy=p[j+1]*.01-y,dz=p[j+2]*.01-z
      add(grid,x+dx*.5,z+dz*.5,{road,i:j/5-1,x,y,z,dx,dy,dz})
    }
  }
  return grid
}

function linkedRoads(roads:Road[],grid:Map<number,Segment[]>){
  const joins:Junction[]=[]
  for(const [source,road] of roads.entries()){
    const p=road.points
    for(const k of [0,p.length-5]){
      if(p[k+4]&4)continue
      const x=p[k]*.01,y=p[k+1]*.01,z=p[k+2]*.01
      let best=Infinity,choice:Junction|undefined
      nearby(grid,x,z,s=>{
        if(s.road===source)return
        const point=projection(s,x,z)
        const height=Math.abs(point.y-y)
        if(point.d2>(roads[s.road].width*.5+.32)**2 || height>1.3)return
        const score=Math.sqrt(point.d2)+height*.81
        if(best<=score)return
        choice={source,index:k/5,other:s.road,target:s.i,fraction:point.t}
        best=score
      })
      if(choice)joins.push(choice)
    }
  }
  return joins
}

/** 下穿路段先固定最高路面，再往两端按纵坡接回原路。相连支路共享节点的改变量。 */
function fitApproaches(roads:Road[],change:Int32Array[],joins:Junction[],direction:number,continuous:boolean){
  const active=new Set<number>()
  for(const [i,row] of change.entries())if(row.some(v=>v>0))active.add(i)
  for(let pass=0;pass<72;pass++){
    let dirty=false
    const lower=(id:number,i:number,delta:number)=>{
      if(change[id][i]>=delta)return
      change[id][i]=delta
      active.add(id)
      dirty=true
    }
    for(const id of active){
      const p=roads[id].points,d=change[id]
      const major=roads[id].rank>=3
      const limit=continuous?(major?.068:.097):(major?.084:.113)
      for(const dir of [1,-1]){
        for(let i=dir===1?1:d.length-2;i>=0 && i<d.length;i+=dir){
          const j=i-dir
          if(!d[j])continue
          const rise=(p[i*5+1]-p[j*5+1])*direction
          const run=Math.abs(p[i*5+3]-p[j*5+3])
          const allowance=Math.round(limit*run)
          // 上跨桥恢复完整纵坡，跨过短匝道时按共享节点续接。山城其他街巷限制改坡传播距离。
          const full=continuous || roads[id].name==='李子坝正街' || roads[id].name==='嘉陵江大桥'
          let correction=rise-allowance
          if(!full)correction=Math.min(correction,-Math.ceil(run*.038))
          // 原有山路比接坡更陡时只沿用原坡度，避免向远端继续挖深路床。
          if(continuous && direction>0)correction=Math.min(correction,0)
          lower(id,i,d[j]+correction)
        }
      }
    }
    for(const {source,index,other,target,fraction} of joins){
      if(!active.has(source) && !active.has(other))continue
      const a=change[source][index],b=change[other][target],c=change[other][target+1]
      const road=Math.round(b+(c-b)*fraction)
      if(a<=road)lower(source,index,road)
      else if(a-road>1){
        if(fraction<.99)lower(other,target,b+a-road)
        if(fraction>.01)lower(other,target+1,c+a-road)
      }
    }
    if(!dirty)break
  }
  return active
}

// 这些桥的机动车道位于轨道上方。上下桥的接线沿相同层位缓慢回到原路。
const upperDecks:Record<string,string[]>={
  cq3:['菜园坝长江大桥'],cq5:['红岩村大桥'],cq6:['东水门大桥','千厮门大桥'],
  cq18:['白居寺长江大桥','李家沱长江大桥复线桥'],cqloop:['朝天门大桥'],
}

/** 曾家岩到牛角沱，滨江路两幅桥从单轨两侧接到上跨匝道。
 * 低精度路肩紧贴梁投影，直接限高会把近三公里地面车道整段抬升。
 * 仅在接坡段留出道路半宽和轨行净空，连续接回原实测线。 */
function fitRiverApproach(roads:Road[],leftOnly=false){
  const track=new Track(new Train('T01',fullTrip('cq2')))
  const alignment=[]
  for(let at=3360;at<4100;at++){
    const d=track.distanceAt(at)
    const axis=track.frame(d)
    const mid=axis.local(-track.gap(d)*.5,0)
    alignment.push({at,x:mid.x,z:mid.z,dx:Math.cos(axis.yaw),dz:-Math.sin(axis.yaw)})
  }
  const shifts=new Map<string,[number,number]>()
  const id=(p:number[],i:number)=>p[i]+','+p[i+2]
  for(const road of roads){
    if(road.name!=='嘉陵江滨江路' || road.bridge || road.points.at(-2)!<250000)continue
    const p=road.points
    for(let i=0;i<p.length;i+=5){
      let nearest=24**2
      let match
      const x=p[i]*.01,z=p[i+2]*.01
      for(const row of alignment){
        const dist=(x-row.x)**2+(z-row.z)**2
        if(dist>=nearest)continue
        nearest=dist
        match=row
      }
      if(!match)continue
      const distance=(x-match.x)*match.dx+(z-match.z)*match.dz
      if(leftOnly && distance>=0)continue
      const fraction=distance<0?smooth((match.at-3590)/117):smooth((match.at-3660)/94)
      const clearance=road.width*.5+track.gap(track.distanceAt(match.at))*.5+2.65+1.06+.38
      const amount=Math.sign(distance)*Math.max(0,clearance-Math.abs(distance))*fraction
      if(!amount)continue
      shifts.set(id(p,i),[Math.round(match.dx*amount*100),Math.round(match.dz*amount*100)])
    }
  }
  for(const road of roads){
    const p=road.points
    const first=shifts.get(id(p,0)),last=shifts.get(id(p,p.length-5))
    let delta=0
    const before=p.slice()
    for(let i=0;i<p.length;i+=5){
      const offset=shifts.get(id(p,i))
      if(offset){
        p[i]+=offset[0]
        p[i+2]+=offset[1]
      }else if(first || last){
        const a=smooth(1-before[i+3]/2500)
        const b=smooth(1-(before.at(-2)!-before[i+3])/2500)
        p[i]+=Math.round((first?.[0]??0)*a+(last?.[0]??0)*b)
        p[i+2]+=Math.round((first?.[1]??0)*a+(last?.[1]??0)*b)
      }
      if(!i)continue
      const span=(coords:number[])=>Math.hypot(coords[i]-coords[i-5],coords[i+2]-coords[i-3])
      delta+=span(p)-span(before)
      p[i+3]=before[i+3]+Math.round(delta)
    }
  }
}

/** 对已完成曾家岩、菜园坝及李子坝接坡的成品路网，单独复算 247039110 这一幅。
 * 只把桥头的高度沿匝道传递，其他相互独立的跨江桥保留原来的纵断面。 */
function fitNiujiaotuo(roads:Road[]){
  fitRiverApproach(roads,true)
  const corridor=railGrid('cq2')
  const joins=linkedRoads(roads,roadGrid(roads))
  const upper=roadLevels('cq2',roads).find(c=>c.way===247039110)
  assert(upper && upper.upper)
  const lift=roads.map(r=>new Int32Array(r.points.length/5))
  const deck=roads[upper.index]
  const p=deck.points
  for(let i=0;i<p.length;i+=5){
    const x=p[i]*.01,z=p[i+2]*.01
    let rail=-Infinity
    nearby(corridor,x,z,s=>{
      if(Math.hypot(s.x-x,s.z-z)<17)rail=Math.max(rail,s.y)
    })
    assert(Number.isFinite(rail),'滨江路上跨段未匹配到轨道')
    lift[upper.index][i/5]=Math.max(0,Math.ceil((rail+9.5)*100)-p[i+1])
  }
  const active=fitApproaches(roads,lift,joins,-1,true)
  for(const index of active){
    const road=roads[index]
    for(const [i,amount] of lift[index].entries()){
      if(!amount)continue
      const k=i*5
      road.points[k+1]+=amount
      road.points[k+4]|=NEAR_RAIL
      const x=road.points[k]*.01,z=road.points[k+2]*.01
      nearby(corridor,x,z,s=>{
        const distance=Math.hypot(x-s.x,z-s.z)
        if(distance<road.width*.5+s.reach+3.1)road.points[k+4]|=NO_OVERHEAD
        if(distance<s.reach+2.6)road.points[k+4]|=NO_ROAD_PIER
      })
    }
  }
  console.log('牛角沱滨江路靠江一幅及接坡',JSON.stringify([...active]))
}

function separate(id:string,roads:Road[],useMapLayers=false){
  if(useMapLayers && id==='cq2')fitRiverApproach(roads)
  const rail=railGrid(id)
  const tram=id==='dl201' || id==='dl202'
  const grid=roadGrid(roads)
  const joins=linkedRoads(roads,grid)
  const change=roads.map(r=>new Int32Array(r.points.length/5))
  const lift=roads.map(r=>new Int32Array(r.points.length/5))
  const ranges=roads.map(r=>({
    upper:new Int32Array(r.points.length/5).fill(-2147483647),
    lower:new Int32Array(r.points.length/5).fill(2147483647),
  }))
  const over=new Set<number>()
  for(const [index,road] of roads.entries()){
    if(road.bridge && upperDecks[id]?.includes(road.name))over.add(index)
  }
  const continuous=!id.startsWith('cq') || useMapLayers
  if(continuous){
    for(const crossing of roadLevels(id,roads)){
      if(crossing.upper)over.add(crossing.index)
    }
  }
  const headroom=id==='cq2'||id==='cq3'||id==='cq3b'?7.28:7.08
  for(const row of grid.values())for(const s of row){
    const road=roads[s.road]
    // 路面电车有正常平交，只有明确标为上跨桥梁的车道参与抬升。
    if(tram && !over.has(s.road))continue
    const half=road.width*.5
    const p=road.points
    const k=5*s.i
    const flags=(mask:number)=>{
      p[k+4]|=mask
      p[k+9]|=mask
    }
    let ceiling=Infinity,floor=-Infinity
    nearby(rail,s.x+.5*s.dx,s.z+.5*s.dz,c=>{
      const dx=c.x-s.x,dz=c.z-s.z
      if(Math.abs(dx)>31 || Math.abs(dz)>31)return
      const projected=projection(s,c.x,c.z)
      const margin=half+c.reach
      if(projected.d2>(margin+14)**2)return
      flags(NEAR_RAIL)
      if(projected.d2<(margin+2.7)**2)flags(NO_OVERHEAD)
      if(projected.d2<(margin+1.6)**2 && over.has(s.road))flags(NO_ROAD_PIER)
      if(projected.d2>(margin+1.06)**2)return
      ceiling=Math.min(ceiling,c.y-headroom)
      // 曾家岩为三层交叉。2 号线上方依次是 10 号线的铁路层和公路层。
      // 两条线在各自场景中的轨面标高相差约 11.5 米，公路仍需给上层接触网留空。
      const doubleDeck=id==='cq2' && road.name==='曾家岩大桥'
      floor=Math.max(floor,c.y+(doubleDeck?20.72:tram?11.2:9.34))
    })
    if(!Number.isFinite(ceiling))continue
    const levels=ranges[s.road]
    for(const i of [s.i,s.i+1]){
      levels.upper[i]=Math.max(levels.upper[i],Math.ceil(floor*100))
      levels.lower[i]=Math.min(levels.lower[i],Math.floor(ceiling*100))
    }
  }

  // 把同一处交叉口的连续路段归在一起。整个桥孔要从同一侧通过，不能在梁下换层。
  const crossings:{road:number;from:number;to:number;above:boolean}[]=[]
  for(const [road,{upper}] of ranges.entries()){
    const p=roads[road].points
    let i=0
    while(i<upper.length){
      if(upper[i]<-1e9){i++;continue}
      const from=i
      let min=Infinity
      do{
        min=Math.min(min,p[5*i+1]-upper[i])
        i++
      }while(i<upper.length && upper[i]>-1e9)
      crossings.push({road,from,to:i,above:over.has(road) || min> -570})
    }
  }
  // 先拟合上层桥面和接线。接线若把相连的匝道抬进了轨行区，须让整段一起越过轨道。
  const active=new Set<number>()
  let repeat=true
  while(repeat){
    repeat=false
    for(const {road,from,to,above} of crossings){
      if(!above)continue
      const p=roads[road].points
      for(let i=from;i<to;i++){
        p[5*i+4]|=NO_ROAD_PIER
        lift[road][i]=Math.max(lift[road][i],ranges[road].upper[i]-p[5*i+1])
      }
    }
    for(const index of fitApproaches(roads,lift,joins,-1,continuous))active.add(index)
    for(const crossing of crossings){
      const {road,from,to,above}=crossing
      if(above || !active.has(road))continue
      for(let i=from;i<to;i++){
        const up=lift[road][i]
        if(up<=0 || roads[road].points[5*i+1]+up<=ranges[road].lower[i])continue
        crossing.above=true
        repeat=true
        break
      }
    }
  }
  for(const {road,from,to,above} of crossings){
    if(above)continue
    for(let i=from;i<to;i++){
      const target=roads[road].points[5*i+1]+lift[road][i]-ranges[road].lower[i]
      change[road][i]=Math.max(0,target)
    }
  }
  for(const index of fitApproaches(roads,change,joins,1,continuous))active.add(index)
  let adjusted=0,worst=0,highest=0
  for(const index of active){
    const p=roads[index].points
    for(const [i,amount] of change[index].entries()){
      const delta=lift[index][i]-amount
      if(!delta)continue
      p[i*5+1]+=delta
      p[i*5+4]|=NEAR_RAIL
      worst=Math.max(worst,-delta)
      highest=Math.max(highest,delta)
      adjusted++
    }
  }
  for(const {road,from,to,above} of crossings){
    for(let i=from;i<to;i++){
      const level=roads[road].points[i*5+1]
      assert(above?level>=ranges[road].upper[i]:level<=ranges[road].lower[i],
        `${id} 净空冲突，路段 ${road}，节点 ${i}`)
    }
  }
  return {affected:active.size,adjusted,maxDrop:worst/100,maxLift:highest/100}
}

/** 同向匝道一车道接两车道。只在高出坡面、有足够直线距离的独立接头展宽，保留原车流中心。 */
function joinRamps(roads:Road[],tiles:Record<string,GeoTile>){
  const nodes=new Map<string,{road:Road;at:number}[]>()
  const continuous=throughLanes(roads)
  for(const [index,road] of roads.entries()){
    // 同宽双车道的桥隧接缝已经配准，复算变道段时只重置其余横断面。
    if(!continuous.has(index))delete road.transitions
    const p=road.points
    for(const at of [0,p.length/5-1]){
      const key=p[at*5]+','+p[at*5+2]
      if(!nodes.has(key))nodes.set(key,[])
      nodes.get(key)!.push({road,at})
    }
  }
  let joined=0
  for(const ends of nodes.values()){
    if(ends.length!==2)continue
    const [narrow,wide]=ends.sort((a,b)=>a.road.width-b.road.width)
    if((narrow.at===0)===(wide.at===0))continue
    if(narrow.road.rank!==wide.road.rank || !narrow.road.one || !wide.road.one)continue
    if(narrow.road.lanes!==1 || wide.road.lanes!==2 || narrow.road.width>=wide.road.width)continue
    if(ends.some(({road,at})=>road.dirt || road.points[at*5+4]&4 || road.points.at(-2)!<3000))continue
    const a=edgeAt(narrow.road,narrow.at),b=edgeAt(wide.road,wide.at)
    if(Math.abs(a.y-b.y)>.03 || a.rightX*b.rightX+a.rightZ*b.rightZ<.975)continue
    const ground=terrainHeight(tiles,a.x,a.z)
    if(!ground || a.y-ground<4.75)continue
    const dx=a.rightX+b.rightX,dz=a.rightZ+b.rightZ,len=Math.hypot(dx,dz)
    const shared={half:b.half,y:Math.max(a.y,b.y),rightX:dx/len,rightZ:dz/len}
    for(const {road,at} of ends){
      const step=at===0?1:-1
      const origin=road.points[at*5+3]*.01
      const reach=Math.min(20,road.points.at(-2)!*.0045)
      const profiles=road.transitions??={}
      profiles[at]=shared
      for(let i=at+step;i>0 && i<road.points.length/5-1;i+=step){
        const edge=edgeAt(road,i)
        const distance=Math.abs(edge.distance-origin)
        if(distance>=reach || (road===wide.road && !edge.junction))break
        const half=edge.half+(shared.half-edge.half)*smooth(1-distance/reach)
        profiles[i]={half,y:edge.y,rightX:edge.rightX,rightZ:edge.rightZ}
      }
    }
    joined++
  }
  return joined
}

/** 曾家岩嘉陵江大桥的公路层和 10 号线共用桥位。
 * 分别投影两幅公路到铁路中心线，按 10 号线的纵断面为接触网预留空间。 */
function shareZengjiayan(roads:Road[],id:string){
  const rail=new Track(new Train('T01',fullTrip('cq10')))
  const profiles=railContacts('cq2').filter(r=>r.relation==='above' && r.name==='10号线')
  assert.equal(profiles.length,2)
  const axes=profiles.map(({way,mid},i)=>{
    if(id==='cq2')return {shape:new Way(railSurvey.cq2.ways[way]),mid}
    // 从 10 号线驾驶时也要把两幅公路都放在桁架上层，避免其中一幅被压到下层单轨的高度。
    const points=Array.from({length:901},(_,j)=>{
      const at=8625+(i===0?j-295:295-j)
      const p=rail.frame(rail.distanceAt(at),i===1)
      return [p.x,p.z]
    })
    const shape=new Way(points)
    return {shape,mid:shape.meters[295]}
  })
  const lift=roads.map(road=>new Int32Array(road.points.length/5))
  let changed=0,maximum=0
  for(const [index,road] of roads.entries()){
    if(road.name!=='曾家岩大桥' || !road.bridge)continue
    for(let i=0;i<lift[index].length;i++){
      const point=edgeAt(road,i)
      const hits=axes.map(({shape,mid})=>({shape,mid,...shape.nearest(point)}))
      hits.sort((a,b)=>a.distance-b.distance)
      const match=hits[0]
      if(match.distance>11)continue
      const direction=match.shape===axes[0].shape?1:-1
      const at=8625+(match.meter-match.mid)*direction
      const grade=rail.frame(rail.distanceAt(at)).y
      const target=Math.ceil((grade+9.34)*100)
      lift[index][i]=Math.max(0,target-road.points[i*5+1])
      road.points[i*5+4]|=NO_ROAD_PIER
    }
    if(id==='cq10' && lift[index].some(v=>v>0)){
      // 两幅桥面的老引坡分别取自两岸地面，接入同一桁架后同时平顺近岸端。
      const p=road.points,deltas=lift[index]
      for(const sign of [-1,1]){
        const from=sign>0?1:deltas.length-2
        for(let i=from;i>=0 && i<deltas.length;i+=sign){
          const next=i-sign
          const run=Math.abs(p[i*5+3]-p[next*5+3])
          const floor=p[next*5+1]+deltas[next]-Math.floor(run*.064)
          deltas[i]=Math.max(deltas[i],floor-p[i*5+1])
        }
      }
    }
  }
  const joins=linkedRoads(roads,roadGrid(roads))
  const active=fitApproaches(roads,lift,joins,-1,true)
  for(const index of active)for(const [i,amount] of lift[index].entries()){
    if(!amount)continue
    roads[index].points[i*5+1]+=amount
    roads[index].points[i*5+4]|=NEAR_RAIL
    changed++
    maximum=Math.max(maximum,amount)
  }
  console.log('曾家岩双层桥',active.size,'段，调整',changed,'点，最大',maximum/100,'米')
}

/** 相邻公路桥端点被沿线地块裁在江面时，不能把它的端点当作零高程的地面路口。 */
function adjacentDecks(id:string,roads:Road[]){
  const lift=roads.map(road=>new Int32Array(road.points.length/5))
  const riverNumbers=new Set(parallelBridges[id].map(plan=>plan.number))
  const joins=linkedRoads(roads,roadGrid(roads)).filter(j=>{
    // 朝天门两层公路被远景范围同时截断，切口不能被当成匝道口。
    if(riverNumbers.has(j.source) && riverNumbers.has(j.other) &&
       roads[j.source].name!==roads[j.other].name)return false
    return true
  })
  riverRoadLevels(id,roads,lift)
  const active=fitApproaches(roads,lift,joins,-1,true)
  for(const index of active)for(const [i,amount] of lift[index].entries()){
    if(!amount)continue
    roads[index].points[i*5+1]+=amount
    roads[index].points[i*5+4]|=NEAR_RAIL
  }
  console.log(id,'临江公路',riverNumbers.size,'幅，接坡',active.size,'段')
}

/** 悦港北路与唐家沱后勤通道位于轨道的明挖隧道顶板上。
 * 以双向地铁隧道外壁和两侧路缘选定净空区，外侧沿原车道回接到街面。 */
function aboveCut(id:string,roads:Road[]){
  const rail=new Track(new Train('T01',fullTrip(id)))
  const main=id==='cq9'
  const at=main?39336:33043.8
  const lift=roads.map(road=>new Int32Array(road.points.length/5))
  const crossSection=Array.from({length:95},(_,i)=>{
    const d=rail.distanceAt(at+i-47)
    const gap=rail.gap(d)
    const f=rail.deckFrame(d)
    return {p:f.local(-gap*.5,0),radius:gap*.5+4.25}
  })
  let affected=0
  for(const [index,road] of roads.entries()){
    if(main?road.name!=='悦港北路':road.name || road.width!==4)continue
    const points=road.points
    let touched=false
    for(let i=0;i<lift[index].length;i++){
      const {x,z}=edgeAt(road,i)
      for(const {p,radius} of crossSection){
        if(Math.hypot(p.x-x,p.z-z)>radius+road.width*.5+4.8)continue
        touched=true
        const height=Math.ceil((p.y+9.32)*100)
        lift[index][i]=Math.max(lift[index][i],height-points[i*5+1])
        points[i*5+4]|=NO_ROAD_PIER|NEAR_RAIL
      }
    }
    if(touched)affected++
  }
  assert.equal(affected,main?2:1,id+' 轨道上方的公路数量有变化')
  const joins=linkedRoads(roads,roadGrid(roads))
  const active=fitApproaches(roads,lift,joins,-1,true)
  let max=0,changed=0
  for(const index of active)for(const [i,amount] of lift[index].entries()){
    if(!amount)continue
    roads[index].points[i*5+1]+=amount
    roads[index].points[i*5+4]|=NEAR_RAIL
    max=Math.max(max,amount)
    changed++
  }
  console.log(id,'明挖段上方公路',affected,'幅，接坡',active.size,'段，调整',changed,'点，最大',max/100,'米')
}

/** 公轨同层的道路按轨道纵坡接入桥面。双层桥只对下层的辅道做同层处理。
 * 依据 OSM 148173436/148173888、1154029634/1154029636、1153954871、919616006/919616007。
 * 车辆仍沿原来的道路和车道行驶，已有桥梁上层不重复添加沥青面。 */
const sideRoads:Record<string,{name:string;indices:number[];bridge:number}>={
  cq2:{name:'鱼洞长江大桥',indices:[1650,1651],bridge:0},
  cq5:{name:'红岩村大桥',indices:[3521,3522],bridge:0},
  cq18:{name:'李家沱长江大桥复线桥',indices:[809],bridge:1},
  cqloop:{name:'朝天门大桥下层',indices:[3198,3199],bridge:1},
}

function alignSideRoads(id:string,roads:Road[],tiles:Record<string,GeoTile>){
  const {name,indices,bridge}=sideRoads[id]
  const river=riverBridges[id][bridge]
  const from=river.from
  // 李家沱北岸的市政道路比共用钢梁多延续一个桥孔，再与锦龙路接合。
  const to=id==='cq18'?16651:river.to
  const track=new Track(new Train('T01',fullTrip(id)))
  const start=Math.floor(from)-480
  const points=Array.from({length:Math.ceil(to-start)+480},(_,i)=>{
    const d=track.distanceAt(start+i)
    return track.deckFrame(d).local(-track.gap(d)*.5,0)
  })
  const axis=new Way(points.map(p=>[p.x,p.z]))
  const joins=linkedRoads(roads,roadGrid(roads))
  const lift=roads.map(road=>new Int32Array(road.points.length/5))
  // 局部修正的纵断面以连续坡度回接，禁止将较近的上层引道误接到下层。
  for(const index of indices){
    const road=roads[index]
    assert(road.bridge && road.name===name,'请先重新配准 '+name)
    const p=road.points
    const grades=p.filter((_,i)=>i%5===1)
    const length=p.at(-2)!
    let active=0
    for(let i=0;i<grades.length;i++){
      const e=edgeAt(road,i)
      const hit=axis.nearest(e)
      if(hit.distance>27)continue
      let a=0,b=points.length-1
      while(a+1<b){
        const mid=Math.floor((a+b)*.5)
        if(axis.meters[mid]<hit.meter)a=mid
        else b=mid
      }
      const part=(hit.meter-axis.meters[a])/(axis.meters[b]-axis.meters[a])
      const s=start+a+part
      const level=points[a].y+(points[b].y-points[a].y)*part
      const left=id==='cqloop'?from-220:id==='cq5'?from-110:from
      const right=id==='cq2'?to+315:id==='cq5'?to+10:to
      const weight=smooth((s-left+300)/300)*smooth((right+300-s)/300)
      if(!weight)continue
      const proposed=Math.round((level+.23)*100)
      const original=grades[i]
      const value=original+Math.round((proposed-original)*weight)
      // 不压入山坡或低处的缓坡道路。桥端接到现有地形之后再撤去接坡约束。
      let floor=0
      if(value<original){
        for(const lateral of [-e.half,0,e.half]){
          const ground=terrainHeight(tiles,e.x+lateral*e.rightX,e.z+lateral*e.rightZ)
          floor=Math.max(floor,Math.ceil(ground*100)+43)
        }
      }
      grades[i]=Math.max(value,Math.min(original,floor))
      if(s>=from-4 && s<=to+4){
        p[5*i+4]|=NO_OVERHEAD|NO_ROAD_PIER|NEAR_RAIL
        active++
      }
    }
    assert(active>(to-from)/7.5,name+' 车道未完整覆盖桥面')
    for(const direction of [1,-1]){
      for(let i=direction===1?1:grades.length-2;i>=0 && i<grades.length;i+=direction){
        const j=i-direction
        const step=Math.abs(p[i*5+3]-p[j*5+3])
        grades[i]=Math.max(grades[i],grades[j]-Math.floor(step*.066))
      }
    }
    const minimum=Math.min(...grades.map((v,i)=>v-p[5*i+1]))
    for(const [i,y] of grades.entries()){
      const delta=y-p[5*i+1]
      if(delta<0){
        p[5*i+1]=y
        p[5*i+4]|=NEAR_RAIL
      }else lift[index][i]=delta
    }
    console.log(id,name,index,'桥面点数',active,'下调',-minimum/100,'上调',Math.max(...lift[index])/100,'全长',length/100)
  }
  const active=fitApproaches(roads,lift,joins,-1,true)
  for(const index of active)for(const [i,amount] of lift[index].entries()){
    if(!amount)continue
    roads[index].points[i*5+1]+=amount
    roads[index].points[i*5+4]|=NEAR_RAIL
  }
  if(id==='cqloop' || id==='cq5')stackRiverRoads(id,roads,indices)
}

/** 下层辅道进入山坡时与主桥上层车道在平面上重合数百米。
 * 以辅路和上下层路缘的整段重合范围预留净空，不能在两幅路面相邻处自动并为一个路口。 */
function stackRiverRoads(id:string,roads:Road[],lower:number[]){
  const top=id==='cqloop'?[2354,2355]:[3480,3481]
  const bottom=new Set(lower)
  if(id==='cqloop')bottom.add(3202) // 接入谦泰路后在上层梁下转向
  const grid=roadGrid(roads)
  const joins=linkedRoads(roads,grid).filter(j=>!(top.includes(j.source) && bottom.has(j.other) ||
    top.includes(j.other) && bottom.has(j.source)))
  const lift=roads.map(road=>new Int32Array(road.points.length/5))
  for(const index of top){
    const upper=roads[index]
    for(let i=0;i<lift[index].length;i++){
      const {x,z,y}=edgeAt(upper,i)
      nearby(grid,x,z,s=>{
        if(!bottom.has(s.road))return
        const limit=(upper.width+roads[s.road].width)*.5+1.6
        if(projection(s,x,z).d2>limit**2)return
        const roof=Math.max(s.y,s.y+s.dy)+6.18
        lift[index][i]=Math.max(lift[index][i],Math.ceil((roof-y)*100))
        upper.points[i*5+4]|=NO_ROAD_PIER|NEAR_RAIL
      })
    }
  }
  const active=fitApproaches(roads,lift,joins,-1,true)
  for(const index of active){
    assert(!bottom.has(index),'上下层道路存在错误的共用路口 '+index)
    for(const [i,amount] of lift[index].entries()){
      if(!amount)continue
      roads[index].points[5*i+1]+=amount
      roads[index].points[5*i+4]|=NEAR_RAIL
    }
  }
}

/** 牛角沱处，滨江路的两幅高架分别斜交下层单轨。
 * 取消落在走行梁内的一根规则柱位，原有两侧柱之间合为一跨。 */
function clearRiversideRoad(roads:Road[],tiles:Record<string,GeoTile>){
  const rail=new Track(new Train('T01',fullTrip('cq3')))
  const crossing=railCourse(rail,lowerRails.cq3[0],tiles)
  const axis=new Way(crossing.nodes.map(p=>[p.x,p.z]))
  let affected=0
  for(const road of roads){
    if(!road.bridge || road.name!=='嘉陵江滨江路')continue
    const positions:number[]=[]
    const skip:number[]=[]
    for(let i=1;i<road.points.length/5;i++){
      const current=edgeAt(road,i)
      if(Math.floor(current.distance/26)===Math.floor(edgeAt(road,i-1).distance/26))continue
      const match=axis.nearest(current)
      if(match.distance<crossing.section+1.84 && current.y>crossing.nodes[Math.floor(match.meter/3)].y){
        road.points[i*5+4]|=NO_ROAD_PIER
        skip.push(current.distance)
      }else if(!(road.points[i*5+4]&NO_ROAD_PIER)){
        positions.push(current.distance)
      }
    }
    for(const removed of skip){
      const after=positions.findIndex(p=>p>removed)
      assert(after>0 && positions[after]-positions[after-1]<54,'滨江路跨单轨段支承不连续')
      affected++
    }
  }
  assert.equal(affected,2)
  console.log('牛角沱滨江路桥柱避让单轨',affected,'处')
}

/** 沿上跨桥追踪独立的次级道口。只有两条道路在原地图中分层且不共用节点时才约束净高。 */
function bridgeRoadClearance(id:string,roads:Road[]){
  const pairs=bridgeApproaches(id,roads)
  const separated=new Set<number>()
  for(const {top,bottom} of pairs){
    separated.add(top.index*roads.length+bottom.index)
    separated.add(bottom.index*roads.length+top.index)
  }
  if(!pairs.length)return
  const grid=roadGrid(roads)
  // 原道路是不同高度的两层，不能因压缩后两端靠近就把它们当成同一个匝道口。
  const joins=linkedRoads(roads,grid).filter(j=>{
    if(!separated.has(j.source*roads.length+j.other))return true
    // 河口湾匝道与主线先分流，数百米后才再次立交。只排除交叉口附近误配的连接。
    const meter=roads[j.source].points[j.index*5+3]*.01
    return !pairs.some(({top,bottom})=>{
      if(top.index===j.source && bottom.index===j.other)return Math.abs(meter-top.meters)<92
      if(bottom.index===j.source && top.index===j.other)return Math.abs(meter-bottom.meters)<92
      return false
    })
  })
  const lift=roads.map(road=>new Int32Array(road.points.length/5))
  const barriers:{top:number;hi:number;bottom:number;lo:number}[]=[]
  const seen=new Set<string>()
  for(const {top,bottom} of pairs){
    const road=roads[top.index]
    const below=roads[bottom.index]
    const limit=(road.width+below.width)*.5+.96
    const radius=road.name==='河口湾大桥' && below.name==='黄浦路'?330:92
    const p=road.points
    for(let i=0;i<p.length;i+=5){
      if(Math.abs(p[i+3]*.01-top.meters)>radius)continue
      const x=p[i]*.01,z=p[i+2]*.01
      nearby(grid,x,z,s=>{
        if(s.road!==bottom.index || projection(s,x,z).d2>limit*limit) return
        // 同一匝道可能在相隔几百米的另一端汇入主桥，只处理交点两侧对应的里程。
        if(Math.abs(below.points[s.i*5+3]*.01-bottom.meters)>radius) return
        const hi=i/5
        for(const lo of [s.i,s.i+1]){
          const key=[top.index,hi,bottom.index,lo].join('/')
          if(seen.has(key))continue
          seen.add(key)
          barriers.push({top:top.index,hi,bottom:bottom.index,lo})
        }
      })
    }
  }
  let passes=0
  for(;passes<12;passes++){
    let dirty=0
    for(const {top,hi,bottom,lo} of barriers){
      const road=roads[top],below=roads[bottom]
      const minimum=below.points[lo*5+1]+lift[bottom][lo]+710
      const delta=minimum-road.points[hi*5+1]
      if(delta<=lift[top][hi])continue
      lift[top][hi]=delta
      dirty++
    }
    if(!dirty)break
    fitApproaches(roads,lift,joins,-1,true)
  }
  const touched=[]
  let peak=0,moved=0
  for(const [index,row] of lift.entries()){
    if(!row.some(v=>v>0))continue
    const road=roads[index]
    for(const [n,amount] of row.entries()){
      if(!amount)continue
      road.points[n*5+1]+=amount
      road.points[n*5+4]|=NEAR_RAIL
      moved++
      peak=Math.max(peak,amount)
    }
    touched.push([index,road.name,row.reduce((a,b)=>Math.max(a,b),0)/100])
  }
  for(const {top,hi,bottom,lo} of barriers){
    roads[top].points[hi*5+4]|=NO_ROAD_PIER
    roads[bottom].points[lo*5+4]|=NO_OVERHEAD
  }
  const failed=barriers.filter(({top,hi,bottom,lo})=>roads[top].points[hi*5+1]<roads[bottom].points[lo*5+1]+710)
  console.log(id,JSON.stringify({pairs:pairs.length,tests:barriers.length,moved,peak:peak/100,
    passes,failed:failed.length,examples:failed.slice(0,3),touched:touched.sort((a,b)=>Number(b[2])-Number(a[2])).slice(0,9)}))
  assert(!failed.length && peak<3000,id+' 引桥拟合没有收敛或改动过大')
}

/** 旧采样中有些山坡道路在路床上方数米。标注桥面并避开下方道路，避免路面悬空。 */
function markDecks(roads:Road[],tiles:Record<string,GeoTile>,rampsOnly:boolean,localOnly=false){
  const updated=roadGrid(roads)
  let decks=0
  for(const tile of Object.values(tiles)){
    for(const [index,from,to] of tile.ways??[]){
      const road=roads[index],p=road.points
      for(let i=from;i<=to;i++){
        const j=i*5
        if(localOnly && !(p[j+4]&NEAR_RAIL))continue
        if(!road.transitions && (rampsOnly || !(p[j+4]&NEAR_RAIL)))continue
        const x=p[j]*.01,y=p[j+1]*.01,z=p[j+2]*.01
        const level=groundAt(tile,x,z)
        if(level===undefined)continue
        if(!road.bridge && y-level>1.92){
          p[j+4]|=RAISED_DECK
          decks++
        }
        if(!road.bridge && !(p[j+4]&RAISED_DECK))continue
        nearby(updated,x,z,s=>{
          if(s.road===index)return
          const point=projection(s,x,z)
          const other=roads[s.road]
          const width=Math.max(other.width*.5,other.transitions?.[s.i]?.half??0,other.transitions?.[s.i+1]?.half??0)
          if(point.d2<(width+1.46)**2 && point.y<y-.85)p[j+4]|=NO_ROAD_PIER
        })
      }
    }
  }
  return decks
}

/** 同层、同名且方向连续的等宽双段接头。三岔路、真正的匝道口保持开放。 */
function connectGuards(roads:Road[]){
  const nodes=new Map<string,{road:Road;end:number}[]>()
  for(const road of roads){
    const p=road.points
    for(let i=4;i<p.length;i+=5)p[i]&=~ROAD_BRIDGE_JOIN
    for(const end of [0,p.length/5-1]){
      const k=end*5
      const key=p[k]+','+p[k+2]
      if(!nodes.has(key))nodes.set(key,[])
      nodes.get(key)!.push({road,end})
    }
  }
  let joined=0
  for(const ends of nodes.values()){
    if(ends.length!==2)continue
    const [a,b]=ends
    if(!a.road.name || a.road.name!==b.road.name || a.road.width!==b.road.width)continue
    if(!a.road.bridge && !b.road.bridge)continue
    if(ends.some(({road,end})=>{
      const flags=road.points[end*5+4]
      return !(flags&NEAR_RAIL) || (!road.bridge && !(flags&RAISED_DECK))
    }))continue
    const first=edgeAt(a.road,a.end),second=edgeAt(b.road,b.end)
    if(Math.abs(first.y-second.y)>.07)continue
    const sign=(a.end===0)===(b.end===0)?-1:1
    if((first.rightX*second.rightX+first.rightZ*second.rightZ)*sign<.99)continue
    for(const {road,end} of ends){
      const p=road.points
      const step=end===0?1:-1
      for(let j=end;j+step>=0 && j+step<p.length/5;j+=step){
        const k=Math.max(j,j+step)*5
        const flags=p[k+4]|p[k-1]
        if(!(flags&1) || (!road.bridge && !(flags&RAISED_DECK)))break
        if(Math.abs(p[j*5+3]-p[end*5+3])>1080)break
        p[k+4]|=ROAD_BRIDGE_JOIN
      }
    }
    joined++
  }
  return joined
}

const directory=resolve(process.argv[2]??'')
const rampsOnly=process.argv.includes('--ramps-only')
const north=process.argv.includes('--north')
const guardsOnly=process.argv.includes('--guards-only')
const additional=process.argv.includes('--crossings')
const alongBridges=process.argv.includes('--approaches')
const sharedBridge=process.argv.includes('--shared')
const roofRoads=process.argv.includes('--cuttings')
const parallelRoads=process.argv.includes('--river-roads')
const nearbyRivers=process.argv.includes('--river-neighbors')
const riverside=process.argv.includes('--niujiaotuo')
const passages=process.argv.includes('--river-tunnels')
assert(process.argv[2] && directory!==resolve('public/api') && directory!==resolve('dist/api'),'请传入独立工作副本的 api 目录')
const pattern=alongBridges?'*.gz':additional?'{cq*,dl201,dl202}.gz':north?'{dl3,dl3b,dl12,dl13,sy3,qd8,qd11,qd13}.gz':'cq*.gz'
const names=[...new Bun.Glob(pattern).scanSync(join(directory,'scenes'))].sort()
assert(names.length,'目录中没有匹配的线路')
for(const file of names){
  const name=join(directory,'scenes',file)
  const scene=JSON.parse(gunzipSync(await Bun.file(name).bytes()).toString()) as {tiles:Record<string,GeoTile>;roads:Road[]}
  const id=file.slice(0,-3)
  if(passages){
    if(!(id in riversideRoads))continue
    connectRiverside(id as keyof typeof riversideRoads,scene.roads,scene.tiles)
    markDecks(scene.roads,scene.tiles,false,true)
    connectGuards(scene.roads)
    await Bun.write(name+'.next',gzipSync(JSON.stringify(scene),{level:6}))
    await rename(name+'.next',name)
    continue
  }
  if(riverside){
    if(id!=='cq2')continue
    fitNiujiaotuo(scene.roads)
    markDecks(scene.roads,scene.tiles,false)
    connectGuards(scene.roads)
    await Bun.write(name+'.next',gzipSync(JSON.stringify(scene),{level:6}))
    await rename(name+'.next',name)
    continue
  }
  if(sharedBridge || roofRoads || parallelRoads || nearbyRivers){
    if(nearbyRivers){
      if(!parallelBridges[id])continue
      adjacentDecks(id,scene.roads)
      waterSupports(id,scene.roads,scene.tiles)
      markDecks(scene.roads,scene.tiles,false)
      connectGuards(scene.roads)
    }else if(parallelRoads){
      if(!sideRoads[id])continue
      alignSideRoads(id,scene.roads,scene.tiles)
      markDecks(scene.roads,scene.tiles,false)
      connectGuards(scene.roads)
    }else if(roofRoads){
      if(id!=='cq4' && id!=='cq9')continue
      aboveCut(id,scene.roads)
      markDecks(scene.roads,scene.tiles,false)
      connectGuards(scene.roads)
    }else if(id==='cq3'){
      clearRiversideRoad(scene.roads,scene.tiles)
    }else{
      if(id!=='cq2' && id!=='cq10')continue
      shareZengjiayan(scene.roads,id)
      markDecks(scene.roads,scene.tiles,false)
      connectGuards(scene.roads)
    }
    await Bun.write(name+'.next',gzipSync(JSON.stringify(scene),{level:6}))
    await rename(name+'.next',name)
    continue
  }
  if(alongBridges){
    bridgeRoadClearance(id,scene.roads)
    markDecks(scene.roads,scene.tiles,false)
    connectGuards(scene.roads)
    await Bun.write(name+'.next',gzipSync(JSON.stringify(scene),{level:6}))
    await rename(name+'.next',name)
    continue
  }
  if(additional){
    const crossings=roadLevels(id,scene.roads)
    const raise=crossings.filter(row=>row.upper && row.railAbove)
    if(!raise.length)continue
    const stats=separate(id,scene.roads,true)
    const decks=markDecks(scene.roads,scene.tiles,false)
    const guards=connectGuards(scene.roads)
    const wrong=roadLevels(id,scene.roads).filter(row=>!row.sameLayer && row.upper===row.railAbove)
    console.log(id,JSON.stringify({...stats,decks,guards,raise:raise.length,wrong:wrong.map(r=>r.way)}))
    await Bun.write(name+'.next',gzipSync(JSON.stringify(scene),{level:6}))
    await rename(name+'.next',name)
    continue
  }
  if(guardsOnly){
    const guards=connectGuards(scene.roads)
    if(!guards)continue
    console.log(file,'接合护栏',guards)
    await Bun.write(name+'.next',gzipSync(JSON.stringify(scene),{level:6}))
    await rename(name+'.next',name)
    continue
  }
  if(!rampsOnly)for(const road of scene.roads)for(let k=4;k<road.points.length;k+=5)road.points[k]&=7
  const stats=rampsOnly?{}:separate(file.slice(0,-3),scene.roads)
  const joins=north?0:joinRamps(scene.roads,scene.tiles)
  if(rampsOnly && !joins)continue
  const decks=markDecks(scene.roads,scene.tiles,rampsOnly)
  const guards=north?connectGuards(scene.roads):0
  console.log(file,JSON.stringify({...stats,joins,decks,guards}))
  await Bun.write(name+'.next',gzipSync(JSON.stringify(scene),{level:6}))
  await rename(name+'.next',name)
}
