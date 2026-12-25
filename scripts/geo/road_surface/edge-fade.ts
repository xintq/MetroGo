#!/usr/bin/env bun
/** 沿实际铺装传播出图权重。在同一平面位置立交上下层各自保留原来的颜色。 */
import {strict as assert} from 'node:assert'
import {mkdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {gzipSync,gunzipSync} from 'node:zlib'
import {at,streetSection,type Road} from '../../../src/world/roads'
import {REPLACED,STREET_GRID,type StreetPlan} from '../../../src/world/road-plan'
import type {GeoTile} from '../../../src/world/street-projection'
import {streetScene} from './rendered'
import {fadeContacts} from './fade-contacts'

interface Node {
  level:number
  attenuation:number
  toEnd:number
  limit:number
  links:number[]
}

// 普通出图路段在 83 米内过渡。支路与横街相接的过渡局限在路口两侧各约 8 米内。
const cornerReach=16

function propagate(nodes:Node[],property:'attenuation'|'toEnd'|'limit',sharedOnly=false){
  const queue=Array.from({length:255},()=>[] as number[])
  for(let i=0;i<nodes.length;i++){
    const level=nodes[i][property]
    if(level<255)queue[level].push(i)
  }
  for(let level=0;level<queue.length;level++){
    for(const id of queue[level]){
      const current=nodes[id]
      if(current[property]!==level)continue
      for(let j=0;j<current.links.length;j+=2){
        const cost=current.links[j+1]
        if(sharedOnly && cost)continue
        const to=current.links[j],next=level+cost
        if(next>=nodes[to][property])continue
        nodes[to][property]=next
        queue[next].push(to)
      }
    }
  }
}

/** 输入沿原图公路按米累计的可见度。分岔处各臂用同一个断面，沿每条实际边线逐渐过渡。 */
export function edgeFade(roads:Road[],tiles:Record<string,GeoTile>){
  const field=fadeContacts(roads)
  const nodes:Node[]=[]
  const vertex=new Map<string,number>()
  const regular:{road:number;index:number;node:number;initial:number}[]=[]
  const internal:NonNullable<StreetPlan['fadeNodes']>=[]
  const sheets=new Map<string,Uint32Array>()
  function lookup(x:number,y:number,z:number,level:number){
    const key=x+'/'+y+'/'+z
    const known=vertex.get(key)
    if(known!==undefined){
      nodes[known].level=Math.max(nodes[known].level,level)
      return known
    }
    const id=nodes.length
    vertex.set(key,id)
    nodes.push({level,attenuation:255,toEnd:255,limit:255,links:[]})
    return id
  }
  function connect(a:number,b:number,length:number){
    if(a===b || length>=cornerReach)return
    const increment=Math.ceil(length*255/cornerReach)
    nodes[a].links.push(b,increment)
    nodes[b].links.push(a,increment)
  }
  // 普通路段的左右边共用一个里程，两边不能产生不同深浅的半幅路面。
  for(const [road,row] of roads.entries()){
    if(!row.street || row.retired)continue
    let previous=-1
    for(let i=0;i<row.points.length/5;i++){
      const before=i>0 && !(row.street.flags[i-1]&REPLACED)
      const after=i+1<row.points.length/5 && !(row.street.flags[i]&REPLACED)
      if(!before && !after){
        // 路口内的顶面由公共三角网提供，独立支座仍按原路段里程放置。
        if(row.street.outside){
          const section=streetSection(row,i)
          const level=Math.round(255*field.level(road,section.distance))
          if(level!==Math.round(255*(section.coverage??1)))internal.push([road,i,level])
        }
        continue
      }
      const section=streetSection(row,i)
      const initial=Math.round(255*(section.coverage??1))
      const coverage=Math.round(255*field.level(road,section.distance))
      const end=(side:number)=>{
        const [x,y,z]=at(section,side*section.half)
        return lookup(Math.round(x*STREET_GRID),Math.round(y*1000),Math.round(z*STREET_GRID),coverage)
      }
      const node=end(-1)
      connect(node,end(1),0)
      const stripe=row.street.stripe
      if(stripe && (i<stripe[1] || i>=row.points.length/5-stripe[2]))nodes[node].limit=coverage
      if(before)connect(previous,node,(row.points[5*i+3]-row.points[5*i-2])*.01)
      regular.push({road,index:i,node,initial})
      previous=node
    }
  }
  for(const [key,tile] of Object.entries(tiles)){
    const sheet=tile.junctions
    if(!sheet)continue
    const {points,faces}=sheet
    const ids=new Uint32Array(points.length/7)
    sheets.set(key,ids)
    for(let j=0;j<ids.length;j++){
      const k=j*7
      const code=points[k+6]
      const attenuation=(code>>9)&255
      const coverage=field.onSurface(points[k]/STREET_GRID,points[k+1]*.001,points[k+2]/STREET_GRID,255-attenuation)
      const id=lookup(points[k],points[k+1],points[k+2],coverage)
      ids[j]=id
      // 路口里仍有完整车道线的直通部分，保留其原来沿车道累计的里程。
      const taper=(code>>17)&63
      if(!(code&1) && taper<32)nodes[id].limit=coverage
    }
    for(let j=0;j<faces.length;j+=3){
      for(let edge=0;edge<3;edge++){
        const a=faces[j+edge],b=faces[j+(edge+1)%3]
        const dx=points[7*a]-points[7*b],dz=points[7*a+2]-points[7*b+2]
        connect(ids[a],ids[b],Math.hypot(dx,dz)/STREET_GRID)
      }
    }
  }
  // 斜交时三角形内部可能横跨主路，三个顶点却都在主路外面。把三个边各分成六等份，
  // 逐点检查重心坐标。顶点对同层实色车道的贡献越大，该处允许的渐隐就越少。
  const protectedLevel=[0,172,199,226,243,243,243]
  const floor=new Uint8Array(nodes.length)
  for(const [key,ids] of sheets){
    const {points,faces}=tiles[key].junctions!
    for(let i=0;i<faces.length;i+=3){
      const a=faces[i],b=faces[i+1],c=faces[i+2]
      const va=ids[a],vb=ids[b],vc=ids[c]
      if(Math.min(nodes[va].level,nodes[vb].level,nodes[vc].level)>=protectedLevel[6])continue
      for(let u=0;u<=6;u++)for(let v=0;v<=6-u;v++){
        const w=6-u-v
        const part=(n:number)=>(points[7*a+n]*u+points[7*b+n]*v+points[7*c+n]*w)/6
        if(!field.isLane(part(0)/STREET_GRID,part(1)*.001,part(2)/STREET_GRID))continue
        floor[va]=Math.max(floor[va],protectedLevel[u])
        floor[vb]=Math.max(floor[vb],protectedLevel[v])
        floor[vc]=Math.max(floor[vc],protectedLevel[w])
      }
    }
  }
  for(const [id,node] of nodes.entries())node.level=Math.max(node.level,floor[id])
  // 统一同一断面的两侧，避免两次量化后，相邻路块的一侧相差一个色阶。
  for(const node of nodes)node.attenuation=255-node.level
  propagate(nodes,'attenuation',true)
  for(const node of nodes){
    node.level=255-node.attenuation
    node.limit=Math.max(node.level,node.limit)
    if(!node.level)node.toEnd=0
  }
  propagate(nodes,'attenuation')
  propagate(nodes,'toEnd')
  propagate(nodes,'limit')
  for(const node of nodes){
    const length=node.attenuation+node.toEnd
    // 短接道按两端的实际距离分摊过渡，不能把淡出区延伸进主路。
    let visible=255-node.attenuation
    if(length>0 && length<255)visible=Math.round(255*node.toEnd/length)
    node.level=Math.max(node.level,Math.min(visible,node.limit))
  }
  const sections=internal
  const junctions:Record<string,[number,number][]>={}
  for(const {road,index,node,initial} of regular){
    const value=nodes[node].level
    if(value!==initial)sections.push([road,index,value])
  }
  for(const [key,ids] of sheets){
    const points=tiles[key].junctions!.points
    const changes:[number,number][]=[]
    for(let i=0;i<ids.length;i++){
      const value=nodes[ids[i]].level
      if(255-value!==((points[7*i+6]>>9)&255))changes.push([i,value])
    }
    if(changes.length)junctions[key]=changes
  }
  return {sections,junctions}
}

if(import.meta.main){
  const [input,output,...lines]=process.argv.slice(2)
  const scenes=resolve(process.env.METRO_DIR??'public/api','scenes')
  const verify=output==='--verify'
  if(!verify)await mkdir(output)
  for(const line of lines){
    const {roads,tiles}=await streetScene(line,scenes,input)
    const {sections,junctions}=edgeFade(roads,tiles)
    const corners=Object.values(junctions).reduce((sum,list)=>sum+list.length,0)
    if(verify){
      assert.equal(sections.length+corners,0,line+' 仍有颜色不连续的接缝')
    }else{
      const name=line+'.gz'
      const raw=await Bun.file(join(input,name)).bytes()
      const plan=JSON.parse(gunzipSync(raw).toString()) as StreetPlan
      assert(!plan.fadeNodes,line+' 已生成过出图接缝')
      if(sections.length)plan.fadeNodes=sections
      for(const [key,entries] of Object.entries(junctions)){
        const {points}=plan.tiles[key]
        for(const [id,value] of entries){
          const i=id*7+6
          points[i]=(points[i]&~(255<<9))|((255-value)<<9)
        }
      }
      await Bun.write(join(output,name),corners||sections.length?gzipSync(JSON.stringify(plan),{level:6}):raw)
    }
    console.log(line,sections.length,'处直路断面',corners,'个街角顶点')
  }
}
