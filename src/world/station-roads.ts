import type { GeoTile, StationPaving } from './street-projection'

import { cross, terrainGrid, type Location as Point, type GroundVertex as Corner } from './terrain-grid'
import {cutStreet,StreetUnion,type StreetVertex as StripVertex,type StreetPaint as Paint} from './street-union'
import {embedRails} from './tram-paving'
interface RoadNode extends Point { edges:Segment[];fade?:number;taper?:Point;coverage?:number }
interface Segment { a:RoadNode; b:RoadNode; width:number; lanes:number; access:boolean; used:boolean }
export interface RoadSurface { xyz:number[]; uv:number[]; lanes:number[]; indices:number[]; coverage?:number[] }
interface Boundary {a:Point; b:Point; length:number}

// 烘焙表引用具体面序号。Bun 和 Chrome 的 hypot、三角函数在末位有舍入差异，
// 会改变恰好落在切边上的顶点数量。这里的坐标只在站区内，平方和不会溢出。
function spanLength(x:number,z:number){
  return Math.sqrt(x*x+z*z)
}
const capArcs=Array.from({length:11},(_,i)=>{
  const angle=Math.PI*i/10
  return {x:Math.round(Math.cos(angle)*1.e12)*1.e-12,z:Math.round(Math.sin(angle)*1.e12)*1.e-12}
})

/** 把道路中心线以外的进洞引道、绕行步道和新增支点也交给树木、台地与墩柱避让。 */
export function stationWorks(tiles:Record<string,GeoTile>,visit:(a:Point,b:Point,radius:number)=>void){
  for(const tile of Object.values(tiles)){
    for(const plan of tile.stationPaving??[]){
      for(const [key,walks] of Object.entries(plan.walks??{})){
        for(const [row,points] of Object.entries(walks)){
          const half=tiles[key].r[Number(row)][0]*.5
          for(let i=2;i<points.length;i+=2){
            visit({x:points[i-2],z:points[i-1]},{x:points[i],z:points[i+1]},half)
          }
        }
      }
      const foot=(x:number,z:number)=>{
        const p={x:x*.001,z:z*.001}
        visit(p,p,1.12)
      }
      const columns=plan.columns??[]
      for(let i=0;i<columns.length;i+=4)foot(columns[i],columns[i+1])
      const frames=plan.frames??[]
      for(let i=0;i<frames.length;i+=7){
        foot(frames[i],frames[i+1])
        foot(frames[i+3],frames[i+4])
      }
    }
    for(const {mode,floor,inner,row,bank,gallery} of tile.stationPassages??[]){
      if(mode==='guide')continue
      const half=tile.r[row][0]*.5+.62
      let a={x:floor[0]*.001,z:floor[2]*.001}
      for(let i=6;i<floor.length;i+=6){
        const b={x:floor[i]*.001,z:floor[i+2]*.001}
        visit(a,b,half)
        a=b
      }
      visit(a,{x:inner[0]*.001,z:inner[2]*.001},half)
      if(gallery){
        const {rows}=gallery
        let last={x:rows[0]*.001,z:rows[1]*.001}
        for(let i=9;i<rows.length;i+=9){
          const end={x:rows[i]*.001,z:rows[i+1]*.001}
          const radius=Math.hypot(rows[i+2],rows[i+3])+Math.max(rows[i+6],rows[i+7])
          visit(last,end,radius*.001)
          last=end
        }
        continue
      }
      if(bank){
        const [start,end,reach,width,left,right]=bank.map(value=>value*.001)
        const dx=inner[0]*.001-a.x,dz=inner[2]*.001-a.z
        const len=spanLength(dx,dz)
        const offset=(right-left)*.5
        const center=(d:number)=>({x:a.x+(d*dx-offset*dz)/len,z:a.z+(d*dz+offset*dx)/len})
        visit(center(start),center(end+reach),width+(left+right)*.5)
      }
    }
  }
}

/** 裁切一侧边界，保留车道横坐标与累计里程。白线在地形三角形交界处连续。 */
function clip(polygon:StripVertex[],a:Point,b:Point) {
  const result:StripVertex[]=[]
  let last=polygon.at(-1)!
  let from=cross(a,b,last)
  for(const p of polygon){
    const to=cross(a,b,p)
    if((from<0)!==(to<0)){
      const t=from/(from-to)
      result.push({
        x:last.x+(p.x-last.x)*t,z:last.z+(p.z-last.z)*t,
        across:last.across+(p.across-last.across)*t,along:last.along+(p.along-last.along)*t,
        junction:last.junction+(p.junction-last.junction)*t,
        coverage:(last.coverage??1)*(1-t)+(p.coverage??1)*t,
      })
    }
    if(to>=0)result.push(p)
    last=p
    from=to
  }
  return result
}

function drape(surface:RoadSurface,polygon:StripVertex[],a:Corner,b:Corner,c:Corner,paint:Paint,ends:Boundary[]) {
  let inside=clip(polygon,a,b)
  if(inside.length<3)return
  inside=clip(inside,b,c)
  if(inside.length<3)return
  inside=clip(inside,c,a)
  if(inside.length<3)return
  const area=cross(a,b,c)
  const start=surface.xyz.length/3
  const {half,rank,lanes}=paint
  for(const p of inside) {
    const y=(cross(b,c,p)*a.y+cross(c,a,p)*b.y+cross(a,b,p)*c.y)/area
    if(p.coverage!==undefined && p.coverage<1){
      surface.coverage??=[]
      surface.coverage[surface.xyz.length/3]=p.coverage
    }
    for(const edge of ends){
      const gap=cross(edge.a,edge.b,p)/edge.length
      if(gap>=58)continue
      const index=surface.xyz.length/3
      surface.coverage??=[]
      surface.coverage[index]=Math.min(surface.coverage[index]??1,Math.max(0,gap/58))
    }
    surface.xyz.push(p.x,y+.12,p.z)
    surface.uv.push(p.across,p.along)
    surface.lanes.push(half,lanes,rank,p.junction)
  }
  for(let k=2;k<inside.length;k++){
    if(Math.abs(cross(inside[0],inside[k-1],inside[k]))>1.e-12)surface.indices.push(start,start+k-1,start+k)
  }
}

/** 共用地形三角网，保证相邻站区道路与建筑物取相同的地面。 */
export function pavingGrids(tiles:Record<string,GeoTile>,uniform=0) {
  const count=new Map<string,number>()
  const entries=Object.values(tiles).map(tile=>{
    const corners=[0,2,6,4].map(i=>({x:tile.c[i],z:tile.c[i+1]}))
    const outline=corners.map((a,i)=>{
      const b=corners[(i+1)%4]
      const key=(a.x+b.x)+','+(a.z+b.z)
      count.set(key,1+(count.get(key)??0))
      return {a,b,key,length:spanLength(a.x-b.x,a.z-b.z)}
    })
    return {outline,visit:terrainGrid(tile,uniform)}
  })
  return entries.map(({outline,visit})=>{
    // 仅在整个站区的外边缘渐变。相邻地块的共边和站心的路口必须原样接通。
    const ends=outline.filter(edge=>count.get(edge.key)===1 && cross(edge.a,edge.b,{x:0,z:0})/edge.length<990)
    return (surface:RoadSurface,vertices:StripVertex[],paint:Paint)=>{
      let drawn=vertices
      for(const {a,b} of outline){
        if(drawn.some(p=>cross(a,b,p)<0))drawn=clip(drawn,a,b)
        if(drawn.length<3)return false
      }
      visit(drawn,(a,b,c)=>drape(surface,drawn,a,b,c,paint,ends))
      return true
    }
  })
}

function connected(node:RoadNode) {
  const [a,b]=node.edges
  if(node.edges.length!==2 || a.width!==b.width || a.lanes!==b.lanes || a.access!==b.access)return false
  const u=unit(node,segmentEnd(a,node)),v=unit(node,segmentEnd(b,node))
  return u.x*v.x+u.z*v.z<.48
}

function segmentEnd(edge:Segment,node:RoadNode) {
  return edge.a===node?edge.b:edge.a
}

function unit(a:Point,b:Point) {
  const length=spanLength(b.x-a.x,b.z-a.z)
  return {x:(b.x-a.x)/length,z:(b.z-a.z)/length}
}

/** 仅对已在鸟瞰渐隐区外缘的进洞车道收尾。遇到路口立即停止，横街、近景洞门和共用门楣不受影响。 */
function distantApproach(end:RoadNode) {
  if(end.edges.length!==1)return
  let node=end,edge=end.edges[0],distance=0
  const approach=[{node,distance}]
  while(distance<38){
    const next=segmentEnd(edge,node)
    distance+=spanLength(next.x-node.x,next.z-node.z)
    if(!connected(next) || distance>=38)break
    approach.push({node:next,distance})
    edge=next.edges[0]===edge?next.edges[1]:next.edges[0]
    node=next
  }
  const reach=Math.min(distance,38)
  if(reach<4)return
  for(const entry of approach){
    entry.node.coverage=Math.min(entry.node.coverage??1,entry.distance/reach)
  }
}

/** 支路汇合处收掉交叉的白线。宽度变化时共用较窄一侧的断面，沿来路逐渐接宽。 */
function junctionDetails(nodes:Map<string,RoadNode>){
  for(const node of nodes.values()){
    const arms=node.edges.filter(edge=>edge.lanes!==0)
    if(arms.length<2)continue
    const [a,b]=arms
    const first=segmentEnd(a,node),second=segmentEnd(b,node)
    const u=unit(node,first),v=unit(node,second)
    const alignment=u.x*v.x+u.z*v.z
    if(arms.length===2){
      if(alignment>-.61)node.fade=1
      if(node.edges.length!==2 || a.width===b.width || alignment>-.78)continue
      const small=Math.min(a.width,b.width),large=Math.max(a.width,b.width)
      const distance=Math.min(spanLength(first.x-node.x,first.z-node.z),spanLength(second.x-node.x,second.z-node.z))
      if(small<large*.62 || distance<2.1)continue
      const scale=small*.5/(1-alignment)
      node.taper={x:(u.z-v.z)*scale,z:(v.x-u.x)*scale}
      continue
    }
    // 斜向匝道在分叉点前后的一段距离内仍共用车道，标线留到分开以后再恢复。
    const reach=Math.min(32,Math.max(12,...arms.map(a=>a.width*2.48)))
    for(let arm of arms){
      let prior=node
      let remaining=reach
      while(remaining>0){
        const next=segmentEnd(arm,prior)
        remaining-=spanLength(next.x-prior.x,next.z-prior.z)
        if(remaining<=0 || !connected(next))break
        next.fade=Math.max(next.fade??0,remaining/reach)
        arm=next.edges[0]===arm?next.edges[1]:next.edges[0]
        prior=next
      }
    }
  }
}
export function raisedStreetIndices(tile:GeoTile){
  return new Set([...(tile.stationDecks?.flatMap(deck=>deck.rows)??[]),...(tile.stationDeckLinks??[])])
}

/** 匝道离开平交段后再抬升。离线只对确实共面的铺装求差，桥下通道原样保留。 */
function mergeApproaches(surface:RoadSurface,joins:number[][],first:number){
  const {indices,xyz,uv,lanes,coverage}=surface
  const raw=indices.splice(first)
  let cursor=0
  for(const join of joins){
    const stop=join[0]*3
    while(cursor<stop)indices.push(raw[cursor++])
    const a=raw[stop],b=raw[stop+1],c=raw[stop+2]
    cursor=stop+3
    if(join.length===1)continue
    const p={x:xyz[3*a],z:xyz[3*a+2]}
    const q={x:xyz[3*b],z:xyz[3*b+2]}
    const r={x:xyz[3*c],z:xyz[3*c+2]}
    const area=cross(p,q,r)
    for(let i=1;i<join.length;i+=2){
      const v={x:join[i],z:join[i+1]}
      const u=cross(q,r,v)/area,w=cross(r,p,v)/area,t=1-u-w
      const sample=(values:number[],size:number,k:number)=>
        values[a*size+k]*u+values[b*size+k]*w+values[c*size+k]*t
      const j=xyz.length/3
      xyz.push(v.x,sample(xyz,3,1),v.z)
      uv.push(sample(uv,2,0),sample(uv,2,1))
      // 同一面内宽度、车道数和材质编号恒定。只插值路口渐变权重。
      lanes.push(lanes[4*a],lanes[4*a+1],lanes[4*a+2],sample(lanes,4,3))
      if(coverage)coverage[j]=(coverage[a]??1)*u+(coverage[b]??1)*w+(coverage[c]??1)*t
      indices.push(j)
    }
  }
  while(cursor<raw.length)indices.push(raw[cursor++])
}

/** 将长边拆成与相邻多边形完全相同的短边。只共用位置，各路口保留自己的纹理坐标。 */
function stitch(surface:RoadSurface,ties:number[],start:number,first:number,anchors:number[]=[]){
  const {indices,xyz,uv,lanes,coverage}=surface
  const stop=indices.length,limit=xyz.length/3
  let cursor=0
  while(cursor<ties.length){
    const face=Math.floor(ties[cursor]/3)
    const base=first+face*3
    const corners=indices.slice(base,base+3)
    // 离线表记录原始三角面的三条有向边。多个分点沿原边的起点到终点排序。
    const parts=[corners.slice()]
    let lastEdge=-1,previous=-1
    while(cursor<ties.length && Math.floor(ties[cursor]/3)===face){
      const side=ties[cursor++]%3
      const code=ties[cursor++]
      const vertices=code<0?anchors:xyz
      const point=code<0?-code-1:start+code
      if(base+2>=stop || point>=(code<0?anchors.length/3:limit))continue
      const a=corners[side],b=corners[(side+1)%3]
      if(lastEdge!==side)previous=a
      lastEdge=side
      const dx=xyz[3*b]-xyz[3*a],dz=xyz[3*b+2]-xyz[3*a+2]
      const x=vertices[3*point]-xyz[3*a],z=vertices[3*point+2]-xyz[3*a+2]
      const length=spanLength(dx,dz)
      const t=(dx*x+dz*z)/(length*length)
      if(!(t>0 && t<1) || Math.abs(dx*z-dz*x)>length*.000005)continue
      const part=parts.find(row=>{
        const from=row.indexOf(previous)
        return from>=0 && row[(from+1)%3]===b
      })
      if(!part)continue
      const position=part.indexOf(previous)
      const next=xyz.length/3
      xyz.push(vertices[point*3],vertices[point*3+1],vertices[point*3+2])
      for(let j=0;j<2;j++)uv.push(uv[2*a+j]*(1-t)+uv[2*b+j]*t)
      lanes.push(lanes[4*a],lanes[4*a+1],lanes[4*a+2],lanes[4*a+3]*(1-t)+lanes[4*b+3]*t)
      if(coverage)coverage[next]=(coverage[a]??1)*(1-t)+(coverage[b]??1)*t
      const opposite=part[(position+2)%3]
      part[(position+1)%3]=next
      parts.push([next,b,opposite])
      previous=next
    }
    if(parts.length<2)continue
    for(let i=0;i<3;i++)indices[base+i]=parts[0][i]
    for(let i=1;i<parts.length;i++)indices.push(...parts[i])
  }
}

export interface StationLevel {
  tiles:Record<string,GeoTile>
  plan?:StationPaving
  index:number
  owner?:Map<string,Uint8Array>
  seams?:Map<string,Point>
  mouths?:{center:Point;radius:number;polygons:StripVertex[][];outline:StripVertex[];first:number}[]
}

/** 对道路单独取高。地块本身仍为原地面，建筑、树根和桥墩不会跟着桥面抬升。 */
export function stationLevels(tiles:Record<string,GeoTile>):StationLevel[]{
  const plans=Object.values(tiles).find(t=>t.stationPaving)?.stationPaving
  if(!plans?.length)return [{tiles,index:0}]
  const owner=new Map<string,Uint8Array>()
  for(const [key,tile] of Object.entries(tiles))owner.set(key,new Uint8Array(tile.r.length))
  for(const [index,plan] of plans.entries()){
    for(const [key,rows] of Object.entries(plan.rows??{})){
      const membership=owner.get(key)!
      for(const row of rows)membership[row]=index
    }
  }
  // 桥头与地面各绘制一次半幅。用共同的端线切开两层，避免桥头斜接时重复封口。
  const seams=new Map<string,Point>()
  const mouths:NonNullable<StationLevel['mouths']>=[]
  if(plans.length>1){
    const arms=new Map<string,{dx:number;dz:number;level:number;width:number}[]>()
    function arm(x:number,z:number,u:number,v:number,level:number,width:number){
      const length=spanLength(u-x,v-z)
      if(length<.1)return
      const id=x+','+z
      if(!arms.has(id))arms.set(id,[])
      arms.get(id)!.push({dx:(u-x)/length,dz:(v-z)/length,level,width})
    }
    for(const [key,tile] of Object.entries(tiles)){
      const membership=owner.get(key)!
      for(const [i,[original,x,,z,u,,v,lanes]] of tile.r.entries()){
        // 桥下步道的节点也可能落在桥中心线的投影上。它不构成桥面分流口。
        if(lanes===0)continue
        const width=plans[membership[i]].widths?.[key]?.[i]??original
        arm(x,z,u,v,membership[i],width)
        arm(u,v,x,z,membership[i],width)
      }
    }
    for(const [id,entries] of arms){
      const [a,b]=entries
      if(entries.every(e=>e.level===a.level))continue
      const dx=a.dx-b.dx,dz=a.dz-b.dz
      const length=spanLength(dx,dz)
      if(entries.length!==2 || length<1.2){
        seams.set(id,{x:0,z:0})
        const [x,z]=id.split(',').map(Number)
        const outline=entries.flatMap(({dx,dz,width})=>[-width*.5,width*.5].map(across=>({
          x:x-dz*across,z:z+dx*across,across,along:0,junction:1,
        })))
        const radius=Math.max(...entries.map(e=>e.width))
        mouths.push({center:{x,z},radius,polygons:[],outline,first:Math.min(...entries.map(e=>e.level))})
      }else{
        // 双车道转入单车道时，让两幅路都沿来路过渡。若直接用较窄的端线，
        // 宽路最外一条车道在桥头就会被削掉一角。
        const half=Math.max(Math.min(a.width,b.width)*.5,Math.max(a.width,b.width)*.32)
        const scale=half/length
        seams.set(id,{x:dz*scale,z:-dx*scale})
      }
    }
  }
  return plans.map((plan,index)=>{
    const view={...tiles}
    for(const [key,{divisions,cells}] of Object.entries(plan.surfaces)){
      const tile=tiles[key]
      if(tile.slopes && tile.slopes.divisions!==divisions)throw new Error('站区道路与地形分格不一致')
      view[key]={...tile,slopes:{divisions,cells:{...tile.slopes?.cells,...cells}}}
    }
    return {tiles:view,plan,index,owner,seams,mouths}
  })
}

/** 站外道路原始输入为独立的约 13 米线段。拼接同宽相邻段，共用转弯处的内外边缘。 */
export function paveLevel({tiles,index,plan,owner,seams,mouths}:StationLevel,surface:RoadSurface) {
  const start=surface.xyz.length/3,first=surface.indices.length
  const nodes=new Map<string,RoadNode>()
  const edges:Segment[]=[]
  const grids=pavingGrids(tiles)
  const paving=new StreetUnion()
  if(index===0)embedRails(tiles,paving)
  const ramps=new Map<string,Point>()
  const portals=new Map<string,number>()
  const distant:string[]=[]
  const extensions:{a:StripVertex[];b:StripVertex[];paint:Paint}[]=[]
  function find(x:number,z:number){
    const key=x+','+z
    let node=nodes.get(key)
    if(!node)nodes.set(key,node={x,z,edges:[]})
    return node
  }
  let elevated=0,segments=0
  for(const [key,tile] of Object.entries(tiles)){
    const assigned=owner?.get(key)
    for(const portal of tile.stationPassages??[]){
      if((assigned?.[portal.row]??0)!==index)continue
      const road=tile.r[portal.row]
      const i=1+3*portal.end
      const {mode,inner}=portal
      const x=road[i],z=road[i+2]
      portals.set(x+','+z,mode==='inset'||mode==='guide'?2:0)
      if(mode==='guide' && !portal.sharedWith && spanLength(x,z)>=695)distant.push(x+','+z)
      if(mode!=='ground')continue
      const other=portal.end?1:4
      const dx=x-road[other],dz=z-road[other+2]
      const width=plan?.widths?.[key]?.[portal.row]??road[0],half=width*.5
      const length=spanLength(dx,dz)
      const rank=half<2.5?0:half>4.5?3:2
      const paint={half,rank,lanes:road[7]}
      const u=inner[0]*.001,v=inner[2]*.001
      const section=(x:number,z:number,along:number,junction:number)=>[-half,half].map(across=>({
        x:x-dz*across/length,z:z+dx*across/length,along,across,junction,
      }))
      extensions.push({a:section(x,z,0,0),b:section(u,v,spanLength(u-x,v-z),2),paint})
    }
    for(const deck of tile.stationDecks??[]){
      const p=deck.points
      if(index || assigned?.[deck.rows[0]])continue
      for(const i of [0,p.length-5]){
        // 站外独立桥的接地边沿用桥板首末断面的朝向。厘米取整的相邻中心线
        // 即便只差很小的转角，也会在路肩形成细长的重叠三角面。
        const j=i?i-5:5
        const x=p[j]-p[i],z=p[j+2]-p[i+2]
        const scale=deck.width*.5/Math.max(1,spanLength(x,z))
        ramps.set(p[i]/100+','+p[i+2]/100,{x:z*scale,z:-x*scale})
      }
    }
    const upper=raisedStreetIndices(tile)
    if(index===0)for(const row of upper)if(!assigned?.[row])elevated++
    for(let i=0;i<tile.r.length;i++){
      if((!index && upper.has(i)) || (assigned && assigned[i]!==index))continue
      const [original,x,,z,xx,,zz,signed]=tile.r[i]
      const width=plan?.widths?.[key]?.[i]??original
      if(spanLength(xx-x,zz-z)<.1)continue
      if(tile.stationBores?.[i]){
        portals.set(x+','+z,2)
        portals.set(xx+','+zz,2)
      }
      const lanes=signed??(width<5?-1:width<12?-2:-4)
      const walk=signed===0?plan?.walks?.[key]?.[i]:undefined
      const line=walk??[x,z,xx,zz]
      let a=find(line[0],line[1])
      for(let j=2;j<line.length;j+=2){
        const b=find(line[j],line[j+1])
        const edge={a,b,width,lanes,access:tile.stationAccess?.[i]!==undefined,used:false}
        edges.push(edge)
        a.edges.push(edge)
        b.edges.push(edge)
        a=b
      }
      segments++
    }
  }

  let chains=0,uncovered=0,ends=0,junctions=0,outside=0
  junctionDetails(nodes)
  for(const key of distant){
    const end=nodes.get(key)
    if(end)distantApproach(end)
  }
  function seam(node:RoadNode,direction:Point){
    if(!node.taper && node.edges.length!==1)return
    const key=node.x+','+node.z
    const cut=node.taper??seams?.get(key)??ramps.get(key)
    if(!cut || (!cut.x && !cut.z))return
    return cut.x*direction.z-cut.z*direction.x>0?cut:{x:-cut.x,z:-cut.z}
  }
  function cap(here:RoadNode,other:RoadNode,paint:Paint){
    const key=here.x+','+here.z
    if(here.edges.length!==1 || spanLength(here.x,here.z)>888 || ramps.has(key) || portals.has(key) || seams?.has(key))return
    const direction=unit(other,here)
    const points:StripVertex[]=[]
    for(const arc of capArcs){
      const across=paint.half*arc.x
      const along=Math.min(3.2,paint.half)*arc.z
      points.push({
        x:here.x+direction.x*along-direction.z*across,z:here.z+direction.z*along+direction.x*across,
        across,along,junction:1,
      })
    }
    // 尽端保留圆弧路缘。连往便道时由路口合并逻辑处理，不在路中画一条端线。
    const finish=paint.rank>=0 && paint.rank!==6?{...paint,rank:7}:paint
    paving.add(points,finish,true)
    ends++
  }
  function pave(first:Segment,start:RoadNode){
    const half=first.width*.5
    chains++
    const rank=first.access?6:first.lanes===0?-2:half<2.5?0:half>4.5?3:2
    const paint={half,rank,lanes:first.lanes||1}
    cap(start,segmentEnd(first,start),paint)
    let along=0
    let here=start
    let edge=first
    let left:StripVertex|undefined,right:StripVertex|undefined
    while(!edge.used){
      edge.used=true
      const next=segmentEnd(edge,here)
      const direction=unit(here,next)
      if(!left || !right) {
        const junction=portals.get(here.x+','+here.z)??(connected(here)||here.taper?(here.fade??0):1)
        const across=seam(here,direction)??{x:direction.z*half,z:-direction.x*half}
        left={x:here.x+across.x,z:here.z+across.z,across:-half,along,junction,coverage:here.coverage}
        right={x:here.x-across.x,z:here.z-across.z,across:half,along,junction,coverage:here.coverage}
      }
      along+=spanLength(next.x-here.x,next.z-here.z)
      const continuation=connected(next)?next.edges.find(item=>item!==edge):undefined
      const following=continuation?unit(next,segmentEnd(continuation,next)):direction
      const length=half/Math.max(.78,1+direction.x*following.x+direction.z*following.z)
      const crossSection=seam(next,direction)
      const sx=crossSection?.x??(direction.z+following.z)*length
      const sz=crossSection?.z??-(direction.x+following.x)*length
      const junction=portals.get(next.x+','+next.z)??(continuation||next.taper?(next.fade??0):1)
      const endLeft={x:next.x+sx,z:next.z+sz,across:-half,along,junction,coverage:next.coverage}
      const endRight={x:next.x-sx,z:next.z-sz,across:half,along,junction,coverage:next.coverage}
      const polygon=[left,right,endRight,endLeft]
      paving.add(polygon,paint)
      if(!continuation){
        cap(next,here,paint)
        break
      }
      left=endLeft
      right=endRight
      here=next
      edge=continuation
    }
  }
  for(const node of nodes.values())if(!connected(node))for(const edge of node.edges)if(!edge.used)pave(edge,node)
  // 环形道路没有独立端点。
  for(const edge of edges)if(!edge.used)pave(edge,edge.a)
  // 地面洞口和相接街道一同切分。地形三角形的边界也要贯穿洞内，避免用
  // 一块平板覆盖坡面，或在弯道和出入口之间叠画两层沥青。
  for(const {a,b,paint} of extensions)paving.add([a[0],a[1],b[1],b[0]],paint)
  // 在变宽、直角转弯和多向路口，取相邻路缘围出的区域。只补原车道以外的空隙。
  for(const node of nodes.values()){
    if(node.edges.length<2 || connected(node) || node.taper)continue
    const corner:StripVertex[]=[]
    let half=0,road=false
    for(const edge of node.edges){
      const dir=unit(node,segmentEnd(edge,node))
      half=Math.max(half,edge.width*.5)
      road ||= edge.lanes!==0
      for(const side of [-.5,.5]){
        const across=edge.width*side
        corner.push({x:node.x-dir.z*across,z:node.z+dir.x*across,across,along:0,junction:1})
      }
    }
    paving.add(corner,{half,lanes:1,rank:road?1:-2},true)
    junctions++
  }
  for(const mouth of mouths??[]){
    if(index===mouth.first)paving.add(mouth.outline,{half:mouth.radius*.5,lanes:1,rank:1},true)
  }
  function draw(part:StripVertex[],paint:Paint){
    const before=surface.indices.length
    let within=false
    for(const paste of grids)if(paste(surface,part,paint))within=true
    if(!within)outside++
    else if(before===surface.indices.length)uncovered++
  }
  // 分岔的共用端点只铺一次。在离开桥头的范围之外，即使平面投影相交也不裁掉下层道路。
  const newPlots=new Map<NonNullable<StationLevel['mouths']>[number],StripVertex[][]>()
  paving.draw((part,paint)=>{
    if(!mouths?.length)return draw(part,paint)
    let pieces=[part]
    for(const mouth of mouths){
      const {x,z}=mouth.center
      if(!part.some(p=>Math.abs(p.x-x)<mouth.radius && Math.abs(p.z-z)<mouth.radius))continue
      // 按 OSM 分层的引道先参加完整的接坡解算，随后由 joins 精确裁切共面区域。
      // 此处预先削去整个分叉角会漏掉仍需约束的斜边，从而在坡脚产生台阶。
      if(!plan?.sources){
        for(const prior of mouth.polygons){
          const rest:StripVertex[][]=[]
          for(const piece of pieces)cutStreet(piece,prior,rest)
          pieces=rest
        }
      }
      if(paint.rank>=0){
        if(!newPlots.has(mouth))newPlots.set(mouth,[])
        newPlots.get(mouth)!.push(part)
      }
    }
    for(const piece of pieces)draw(piece,paint)
  })
  for(const [mouth,parts] of newPlots)mouth.polygons.push(...parts)
  if(plan?.joins?.length)mergeApproaches(surface,plan.joins,first)
  const ties=Object.values(tiles).find(t=>t.stationTies)?.stationTies?.[index]
  if(ties?.length)stitch(surface,ties,start,first,plan?.anchors)
  // 步道基于最后的车道路缘生成。放在共边表之后，不改变桥栏和合流口的编号。
  if(index===0){
    for(const tile of Object.values(tiles)){
      for(const {faces} of tile.walkAccess??[]){
        for(let i=0;i<faces.length;i+=6){
          const vertices=[i,i+2,i+4].map(j=>({
            x:faces[j],z:faces[j+1],across:faces[j],along:faces[j+1],junction:1,
          }))
          draw(vertices,{half:1,lanes:1,rank:-3})
        }
      }
    }
  }
  return {chains,segments,elevated,uncovered,ends,junctions,outside,clips:paving.clips,contained:paving.contained}
}

export function stationRoads(tiles:Record<string,GeoTile>,surface:RoadSurface) {
  const counts={chains:0,segments:0,elevated:0,uncovered:0,ends:0,junctions:0,outside:0,clips:0,contained:0}
  const ranges=[]
  for(const layer of stationLevels(tiles)){
    const vertex=surface.xyz.length/3,face=surface.indices.length/3
    const portion=paveLevel(layer,surface)
    for(const key of Object.keys(counts) as (keyof typeof counts)[])counts[key]+=portion[key]
    ranges.push({...layer,vertex,face,vertices:surface.xyz.length/3-vertex,faces:surface.indices.length/3-face})
  }
  return {...counts,ranges}
}
