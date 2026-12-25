/** 离线核实出图线与其他车道的平面位置和标高。只修改覆盖率，不增减车道或车流。 */
import {streetSection,type Edge,type Road} from '../../../src/world/roads'
import {SpatialGrid} from '../chongqing/clearance'

interface End {
  id:number
  first:boolean
  length:number
  origin:Edge
  dx:number
  dz:number
  width:number
  skip:number
  span:number
  attached?:number
  opposite?:number
}

interface Section {
  id:number
  a:Edge
  b:Edge
  dx:number
  dz:number
  length:number
}

const reach=83

/** 把内外侧各自的缩减量换成铺装中线和半幅宽，和游戏排车使用同一横断面。 */
export function pavedSection(road:Road,index:number){
  const edge=streetSection(road,index)
  const trim=road.street?.trim?.get(index)
  if(!trim)return edge
  const shift=(trim[0]-trim[1])*.5
  edge.x+=edge.rightX*shift
  edge.z+=edge.rightZ*shift
  edge.half-=(trim[0]+trim[1])*.5
  return edge
}

function original(road:Road,distance:number){
  const mask=road.street!.outside??0
  const [before,after]=road.street!.fadeRange??[mask&1?0:reach,mask&2?0:reach]
  return Math.min(1,(before+distance)/reach,(after+road.points.at(-2)!*.01-distance)/reach)
}

/** 把接触点投到本车道里程。同一平面位置上的其他桥层不参加比较。 */
function project(section:Section,x:number,y:number,z:number,core=false){
  const {a,b,dx,dz,length}=section
  const u=x-a.x,v=z-a.z
  const along=u*dx+v*dz
  const t=Math.max(0,Math.min(1,along/length))
  const half=a.half+t*(b.half-a.half)
  const width=core ? half*.83 : half+.065
  if(Math.abs(v*dx-u*dz)>width)return
  // 用实际弯道断面判断是否已越过首末端，避免用端点半径把两条路顺着延长线硬接起来。
  if(u*a.rightZ-v*a.rightX<-.07 || (x-b.x)*b.rightZ-(z-b.z)*b.rightX>.07)return
  // 街角斜坡的内插高度可能偏离中心线。两层立交至少相隔一个完整车道净高。
  const tolerance=core ? .92 : .32
  if(Math.abs(y-a.y-(b.y-a.y)*t)>tolerance)return
  return a.distance+(b.distance-a.distance)*t
}

function candidates(ends:End[],roads:Road[]){
  const pairs=[]
  for(const a of ends){
    const road=roads[a.id]
    if(!a.first || a.attached!==undefined || !road.one || road.rank<2 || !(road.name||road.ref))continue
    for(const b of ends){
      if(b.first || b.attached!==undefined || b.id===a.id)continue
      const other=roads[b.id]
      if(!other.one || other.rank!==road.rank || other.bridge!==road.bridge)continue
      if(road.name!==other.name || road.ref!==other.ref || road.lanes!==other.lanes)continue
      if(Math.min(a.length,b.length)<reach+9 || a.dx*b.dx+a.dz*b.dz<.976)continue
      const dx=a.dx+b.dx,dz=a.dz+b.dz
      const span=Math.hypot(dx,dz)
      const u=b.origin.x-a.origin.x,v=b.origin.z-a.origin.z
      const along=(u*dx+v*dz)/span
      const across=(u*dz-v*dx)/span
      const width=(a.width+b.width)*.5
      // 双向分幅靠右行驶，另一幅的反向车道在行驶方向左手边。
      if(across<width*.6 || across>width+13 || Math.abs(along)>44)continue
      const earlier=along>0?a:b,later=along>0?b:a
      const gap=Math.abs(along)
      const reference=atDistance(roads[earlier.id],earlier,gap)
      if(Math.abs(reference-later.origin.y)>1.05)continue
      pairs.push({earlier,later,gap,score:Math.abs(across-width)+gap*.12})
    }
  }
  return pairs.sort((a,b)=>a.score-b.score)
}

function atDistance(road:Road,end:End,meters:number){
  const sign=end.first?1:-1
  let prior=end.origin
  for(let i=end.first?1:road.points.length/5-2;i>=0 && i<road.points.length/5;i+=sign){
    const point=pavedSection(road,i)
    if(Math.abs(point.distance-end.origin.distance)>=meters){
      const t=(end.origin.distance+sign*meters-prior.distance)/(point.distance-prior.distance)
      return prior.y+t*(point.y-prior.y)
    }
    prior=point
  }
  return prior.y
}

export function fadeContacts(roads:Road[]){
  const grid=new SpatialGrid<Section>(20)
  const exits:End[]=[]
  const approaches=new Map<number,End[]>()
  for(const [id,road] of roads.entries()){
    if(!road.street || road.retired || road.underpass)continue
    const last=road.points.length/5-1
    const length=road.points.at(-2)!*.01
    let a=pavedSection(road,0)
    for(let i=1;i<=last;i++){
      const b=pavedSection(road,i)
      const size=Math.hypot(b.x-a.x,b.z-a.z)
      if(size>.001){
        const dx=(b.x-a.x)/size,dz=(b.z-a.z)/size
        grid.insert({id,a,b,dx,dz,length:size},a.x,a.z,b.x,b.z,Math.max(a.half,b.half)+.1)
        const outside=road.street.outside??0
        function add(first:boolean,origin:Edge){
          const direction=first?1:-1
          const item={id,first,origin,dx:dx*direction,dz:dz*direction,length,width:origin.half*2,skip:0,span:reach}
          exits.push(item)
          const pieces=approaches.get(id)??[]
          approaches.set(id,pieces)
          pieces.push(item)
        }
        if(i===1 && (outside&1))add(true,a)
        if(i===last && (outside&2))add(false,b)
      }
      a=b
    }
  }
  for(const end of exits){
    const {x,y,z}=end.origin
    const road=roads[end.id]
    if(road.street!.stripe || road.street!.fadeRange)continue
    for(const across of grid.at(x,z)??[]){
      if(across.id===end.id || Math.abs(end.dx*across.dx+end.dz*across.dz)>.86)continue
      const meter=project(across,x,y,z)
      if(meter===undefined || original(roads[across.id],meter)<.999)continue
      // 中心线已经到达同层横街，收口处应与横街一样清晰。
      end.attached=across.id
      break
    }
    if(road.street!.outside!==3)end.span=Math.min(reach,end.length)
  }
  for(const {earlier,later,gap} of candidates(exits,roads)){
    if(earlier.opposite!==undefined || later.opposite!==undefined)continue
    // 距本端 83 米以外的桥头连续标线不受影响。跨编号累计渐隐的短路段仍沿用原路线。
    if(roads[earlier.id].street!.fadeRange || roads[later.id].street!.fadeRange)continue
    earlier.opposite=later.id
    later.opposite=earlier.id
    earlier.skip=gap
    earlier.span=later.span=reach-gap
  }
  function level(id:number,distance:number){
    const road=roads[id]
    const profile=approaches.get(id)
    if(!profile || road.street!.fadeRange)return original(road,distance)
    let opacity=1
    for(const point of profile){
      if(point.attached!==undefined)continue
      const meters=point.first?distance:point.length-distance
      opacity=Math.min(opacity,Math.max(0,(meters-point.skip)/point.span))
    }
    return opacity
  }
  function onSurface(x:number,y:number,z:number,prior:number){
    if(prior===255)return prior
    let visible=0,aligned=false
    for(const section of grid.at(x,z)??[]){
      const along=project(section,x,y,z)
      if(along===undefined)continue
      const {id}=section
      const cover=level(id,along)
      const was=original(roads[id],along)
      if(cover<was && Math.abs(255*was-prior)<5)aligned=true
      visible=Math.max(visible,Math.round(cover*255))
    }
    return aligned?visible:Math.max(prior,visible)
  }
  function isLane(x:number,y:number,z:number){
    for(const section of grid.at(x,z)??[]){
      const meter=project(section,x,y,z,true)
      if(meter!==undefined && level(section.id,meter)>.945)return true
    }
    return false
  }
  return {level,onSurface,exits,isLane}
}
