/** 上下桥或地图分段不能让同向行驶的车辆换车型、重置时刻或者消失。
 * 为路宽、方向、限速一致的双臂接头建立车流路线，几何仍按原道路与地块分开加载。
 */
import type {Road} from '../../../src/world/roads'
import {fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {SpatialGrid} from '../chongqing/clearance'

interface Tip {
  road:number
  tail:boolean
  y:number
  dx:number
  dz:number
}

/** 电车街口由独立的连续车流负责，不能因一条远处支路经过街口就停掉整条公路。 */
function alongTram(id:string){
  if(id!=='dl201' && id!=='dl202')return
  const grid=new SpatialGrid<{x:number;z:number}>(48)
  const track=new Track(new Train('T01',fullTrip(id)))
  for(let d=-130;d<track.length+130;d+=4){
    const {x,z}=track.frame(d)
    grid.insert({x,z},x,z,x,z,44)
  }
  return grid
}

export function flowRoutes(id:string,roads:Road[]){
  const tram=alongTram(id)
  const ends=new Map<string,Tip[]>()
  const reserved=new Set(roads.flatMap((r,k)=>r.through?[k,...r.through]:[]))
  for(const [index,road] of roads.entries()){
    if(road.retired)continue
    const p=road.points
    if(road.dirt || road.rank===0 || road.street?.closedSpur || road.transitions || road.underpass){
      reserved.add(index)
    }
    if(tram && !reserved.has(index)){
      for(let i=0;i<p.length;i+=5){
        const x=p[i]*.01,z=p[i+2]*.01
        if(tram.at(x,z)?.some(q=>Math.hypot(q.x-x,q.z-z)<35)){
          reserved.add(index)
          break
        }
      }
    }
    for(const tail of [false,true]){
      const k=tail?p.length-5:0
      const next=k+(tail?-5:5)
      const dx=p[next]-p[k],dz=p[next+2]-p[k+2]
      const length=Math.hypot(dx,dz)
      const name=p[k]+'/'+p[k+2]
      const group=ends.get(name)??[]
      group.push({road:index,tail,y:p[k+1],dx:dx/length,dz:dz/length})
      ends.set(name,group)
    }
  }
  const next=new Map<number,number>()
  const linked=new Set<number>()
  for(const tips of ends.values()){
    if(tips.length!==2 || tips[0].tail===tips[1].tail)continue
    const [a,b]=tips[0].tail?tips:[tips[1],tips[0]]
    if(a.road===b.road || reserved.has(a.road) || reserved.has(b.road))continue
    if(a.dx*b.dx+a.dz*b.dz>-.94 || Math.abs(a.y-b.y)>1)continue
    const first=roads[a.road],last=roads[b.road]
    if(first.name!==last.name){
      // 不同名称只允许经路面放样确认的无岔桥头，保留原来的桥名和道路标识。
      const start=first.street?.stripe,end=last.street?.stripe
      if(first.bridge===last.bridge || !start?.[2] || !end?.[1] ||
          Math.abs(start[0]+first.points.at(-2)!*.01-end[0])>.01)continue
    }
    if(first.one!==last.one || first.rank!==last.rank ||
        first.speed!==last.speed || first.lanes!==last.lanes || first.width!==last.width)continue
    const left=first.street?.trim?.get(first.points.length/5-1)
    const right=last.street?.trim?.get(0)
    if(Math.abs((left?.[0]??0)-(right?.[0]??0))>.01 ||
       Math.abs((left?.[1]??0)-(right?.[1]??0))>.01)continue
    next.set(a.road,b.road)
    linked.add(b.road)
  }
  const routes:number[][]=[]
  // 闭合环路没有唯一首段，仍使用自身的环线排程。
  for(const start of next.keys()){
    if(linked.has(start))continue
    const route=[start]
    let span=roads[start].points.at(-2)!
    let current=start
    while(next.has(current)){
      current=next.get(current)!
      route.push(current)
      span+=roads[current].points.at(-2)!
    }
    if(span>=4900)routes.push(route)
  }
  return routes
}
