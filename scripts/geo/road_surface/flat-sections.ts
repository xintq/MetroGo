#!/usr/bin/env bun
/** 对照 FABDEM 筛查连续平坡。只读地图与高程，报告单独写入新文件。 */
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { placeKey, type Line, type Point } from '../../../src/game/network'
import type { StreetPlan } from '../../../src/world/road-plan'
import type { Road } from '../../../src/world/roads'
import { stationLevels } from '../../../src/world/station-roads'
import { groundAt, type GeoTile } from '../../../src/world/street-projection'
import { origin, Terrain, zone } from './terrain'

type RoadData=Pick<Road,'points'|'bridge'|'one'|'retired'|'underpass'|'transitions'>
type Paving=Pick<StreetPlan,'delta'|'omit'|'quays'|'truncated'>
type Tiles=Record<string,GeoTile>
type Span=[road:number,first:number,last:number]
type Label=Span | Span[] | [tile:string,row:number]
interface Run { row:Label; points:Point[] }
interface Profile { points:Point[]; length:number }

/** 对每段可用平坡按里程取七个点，超过 90 米时相邻窗口最多错开 30 米。 */
export function* windows(coords:Point[]):Generator<Profile> {
  const distance=[0]
  for(let i=1;i<coords.length;i++){
    const [x,z]=coords[i], [u,v]=coords[i-1]
    distance.push(distance[i-1]+Math.hypot(x-u,z-v))
  }
  const total=distance.at(-1)!
  if(total<60)return
  const length=Math.min(total,90)
  const steps=Math.ceil((total-length)/30)
  for(let i=0;i<=steps;i++){
    const start=steps ? (total-length)*i/steps : 0
    const points:Point[]=[]
    let k=0
    for(let tap=0;tap<7;tap++){
      const at=start+length*tap/6
      while(k+1<coords.length && distance[k+1]<=at)k++
      const [x,z]=coords[k]
      const [u,v]=coords[k+1]??coords[k]
      const fraction=k+1<coords.length ? (at-distance[k])/(distance[k+1]-distance[k]) : 0
      points.push([x+(u-x)*fraction,z+(v-z)*fraction])
    }
    yield {points,length}
  }
}

interface End { point:number; direction:1|-1; row:number }
type Piece=[number,number]

/** 一个接缝只能有两条支路。两端同为起点或终点时，至少一侧须能逆向通行。 */
function* flatChains(pieces:Piece[],ends:Map<string,End[]>,roads:RoadData[],x:Float64Array,y:Float64Array,z:Float64Array) {
  const paired=new Map<number,number>()
  for(const group of ends.values()){
    if(group.length!==2)continue
    const [a,b]=group
    if(a.row===b.row || (a.direction===b.direction && roads[a.row].one && roads[b.row].one))continue
    const i=a.point,j=b.point
    if(Math.abs(y[i]-y[j])>=.05)continue
    const ax=x[i+a.direction]-x[i],az=z[i+a.direction]-z[i]
    const bx=x[j+b.direction]-x[j],bz=z[j+b.direction]-z[j]
    const lengthA=Math.hypot(ax,az),lengthB=Math.hypot(bx,bz)
    if(lengthA<1 || lengthB<1 || ax*bx+az*bz>-.94*lengthA*lengthB)continue
    paired.set(i,j)
    paired.set(j,i)
  }
  const remaining=new Map<number,number>()
  for(const [i,j] of pieces){
    if(!paired.has(i) && !paired.has(j)){
      yield [[i,j]] as Piece[]
    }else{
      remaining.set(i,j)
      remaining.set(j,i)
    }
  }
  const links=new Map<number,number>()
  for(const [i,j] of paired){
    if(remaining.has(i) && remaining.has(j) && Math.abs(y[i]-y[j])<.015)links.set(i,j)
  }
  // 先从开放端向前走，再处理闭环。取走两端防止反向重复。
  const starts=[...remaining.keys()].sort((a,b)=>Number(links.has(a))-Number(links.has(b)) || a-b)
  for(const start of starts){
    if(!remaining.has(start))continue
    const chain:Piece[]=[]
    let first:number|undefined=start
    while(first!==undefined && remaining.has(first)){
      const last=remaining.get(first)!
      chain.push([first,last])
      remaining.delete(first)
      remaining.delete(last)
      first=links.get(last)
    }
    yield chain
  }
}

export function* driving({roads}:{roads:RoadData[]},plan:Paving):Generator<Run> {
  const omitted=new Set(plan.omit)
  for(const berth of plan.quays??[])if(berth.first===0)omitted.add(berth.row)
  const truncated=new Map(plan.truncated)
  const size=plan.delta.length
  const x=new Float64Array(size),y=new Float64Array(size),z=new Float64Array(size)
  const owner=new Uint32Array(size),head=new Uint32Array(roads.length)
  const ends=new Map<string,End[]>()
  const pieces:Piece[]=[]
  let base=0
  for(const [row,road] of roads.entries()){
    const {points}=road
    const last=truncated.get(row)??(points.length/5-1)
    if(!Number.isInteger(last) || last<1 || (last+1)*5>points.length || base+last>=size){
      throw new Error(`第 ${row} 条道路与铺装顶点不匹配`)
    }
    head[row]=base
    const ground=!road.bridge && !road.retired && !road.underpass && !omitted.has(row)
    let first=-1
    for(let i=0;i<=last;i++){
      const k=i*5,index=base+i
      owner[index]=row
      x[index]=points[k]*.01
      z[index]=points[k+2]*.01
      y[index]=(road.transitions?.[i]?.y??points[k+1]*.01)+plan.delta[index]*.001
      if(i===0 || i===last){
        const key=points[k]+','+points[k+2]
        const group=ends.get(key)??[]
        group.push({point:index,direction:i===0?1:-1,row})
        ends.set(key,group)
      }
      if(i===0 || !ground)continue
      const run=(points[k+3]-points[k-2])*.01
      // 任意一端标为架空道时不参与地面筛查。高差严格小于里程的 0.2%。
      const flat=((points[k-1]|points[k+4])&64)===0 && Math.abs(y[index]-y[index-1])<run*.002
      if(flat && first<0)first=index-1
      if(first>=0 && (!flat || i===last)){
        pieces.push([first,flat?index:index-1])
        first=-1
      }
    }
    base+=last+1
  }
  if(base!==size)throw new Error('道路和铺装的顶点总数不一致')
  for(const chain of flatChains(pieces,ends,roads,x,y,z)){
    const labels:Span[]=[],points:Point[]=[]
    let length=0
    for(const [first,last] of chain){
      const row=owner[first]
      labels.push([row,first-head[row],last-head[row]])
      const step=Math.sign(last-first)
      if(!points.length)points.push([x[first],z[first]])
      for(let i=first+step;i!==last+step;i+=step){
        length+=Math.hypot(x[i]-x[i-step],z[i]-z[i-step])
        points.push([x[i],z[i]])
      }
    }
    if(length>=60-1e-6)yield {row:labels.length>1?labels:labels[0],points}
  }
}

/** 与游戏取同一层铺装三角面，在每段地面车行道上取九个点。 */
export function* district({tiles}:{tiles:Tiles}):Generator<Run> {
  const bed=stationLevels(tiles)[0]
  const surfaces=Object.values(bed.tiles).reverse()
  function height(x:number,z:number){
    for(const tile of surfaces){
      const value=groundAt(tile,x,z)
      if(value!==undefined)return value
    }
    return NaN
  }
  interface Segment { row:[string,number]; ends:[Point,Point] }
  const arms=new Map<string,{segment:Segment;side:number}[]>()
  for(const [key,tile] of Object.entries(tiles)){
    const levels=bed.owner?.get(key)
    const skip=new Set(tile.stationDeckLinks)
    for(const deck of tile.stationDecks??[]){
      if(!levels?.[deck.rows[0]] && !bed.plan?.rows?.[key]?.includes(deck.rows[0])){
        for(const row of deck.rows)skip.add(row)
      }
    }
    for(const [i,[,x,,z,u,,v,lanes]] of tile.r.entries()){
      if(!lanes || skip.has(i) || levels?.[i])continue
      const length=Math.hypot(u-x,v-z)
      if(length<.1)continue
      let previous=height(x,z)
      let flat=true
      for(let tap=1;tap<=8;tap++){
        const h=height(x+(u-x)*tap/8,z+(v-z)*tap/8)
        if(!(Math.abs(h-previous)<length*.002/8)){
          flat=false
          break
        }
        previous=h
      }
      if(!flat)continue
      const segment:Segment={row:[key,i],ends:[[x,z],[u,v]]}
      for(const [side,position] of segment.ends.entries()){
        const id=position.join(',')
        const group=arms.get(id)??[]
        group.push({segment,side})
        arms.set(id,group)
      }
    }
  }
  const visited=new Set<Segment>()
  for(const group of arms.values())for(const {segment,side} of group){
    if(visited.has(segment))continue
    const points=[segment.ends[side],segment.ends[1-side]]
    visited.add(segment)
    // 从中间起步时两头都要走，遇到分流口停止。
    for(let pass=0;pass<2;pass++){
      while(true){
        const connected=arms.get(points.at(-1)!.join(','))!
        if(connected.length!==2)break
        const next=connected.find(arm=>!visited.has(arm.segment))
        if(!next)break
        visited.add(next.segment)
        points.push(next.segment.ends[1-next.side])
      }
      points.reverse()
    }
    yield {row:segment.row,points}
  }
}

interface Suspect {
  row:Label
  first:number[]
  last:number[]
  trend:number
  height:number[][]
}

function rounded(value:number) {
  const scaled=value*100
  const base=Math.floor(scaled)
  return (scaled-base===.5 && base%2===0 ? base : Math.round(scaled))/100
}

/** 沿中心及左右各七米的三条线对照地形。仅将方向相同且接近线性的坡面列入复核。 */
export async function compare(runs:Iterable<Run>,heights:(points:Point[])=>Promise<Float64Array>) {
  const profiles:(Profile & {row:Label})[]=[]
  let count=0,joined=0
  const probes:Point[]=[]
  for(const {row,points} of runs){
    const before=profiles.length
    for(const profile of windows(points)){
      profiles.push({row,...profile})
      const axis=profile.points
      for(const shift of [0,-7,7])for(const [i,[x,z]] of axis.entries()){
        const [u,v]=axis[Math.max(0,i-1)], [a,b]=axis[Math.min(6,i+1)]
        const factor=shift/Math.max(i===0 || i===6 ? .001 : .002,Math.hypot(a-u,b-v))
        probes.push([x-(b-v)*factor,z+(a-u)*factor])
      }
    }
    if(profiles.length>before){
      count++
      if(Array.isArray(row[0]))joined++
    }
  }
  const values=probes.length?await heights(probes):new Float64Array()
  if(values.length!==probes.length)throw new Error('高程样本数量不匹配')
  const suspect:Suspect[]=[]
  for(const [index,{row,points,length}] of profiles.entries()){
    const height=[0,7,14].map(start=>values.subarray(21*index+start,21*index+start+7))
    const side=height.map(strip=>strip[6]-strip[0])
    const trend=side.sort((a,b)=>a-b)[1]
    const grade=Math.abs(trend)/length
    if(!(Math.abs(trend)>2 && grade>.015 && grade<.12))continue
    if(!side.every(delta=>delta*Math.sign(trend)>1.5))continue
    if(!height.every(strip=>strip.every((h,i)=>Math.abs(h-(strip[0]+(strip[6]-strip[0])*i/6))<1.6)))continue
    suspect.push({
      row,first:points[0].map(rounded),last:points[6].map(rounded),trend:Number(trend.toFixed(3)),
      height:height.map(strip=>Array.from(strip,rounded)),
    })
  }
  const unavailable=values.reduce((sum,h)=>sum+Number(!Number.isFinite(h)),0)
  return {runs:count,joined,windows:profiles.length,probes:values.length,suspect,unavailable}
}

type Report=Awaited<ReturnType<typeof compare>>

export function summary<T extends Report>(entries:Record<string,T>) {
  const total={runs:0,joined:0,windows:0,probes:0,unavailable:0,flagged:0}
  for(const entry of Object.values(entries)){
    for(const key of ['runs','joined','windows','probes','unavailable'] as const)total[key]+=entry[key]
    total.flagged+=entry.suspect.length
  }
  return {total,entries}
}

async function read<T>(file:string):Promise<T> {
  const bytes=await Bun.file(file).bytes()
  return JSON.parse(new TextDecoder().decode(Bun.gunzipSync(bytes)))
}

export async function survey(dem:Pick<Terrain,'heights'>,api:string,paving=join(api,'paving'),places=join(api,'places')) {
  function sample(tiles:Tiles,line:string) {
    return (points:Point[])=>{
      const epsg=zone(line)
      const [east,south]=origin(tiles,epsg)
      return dem.heights(points.map(([x,z])=>[x+east,z+south]),epsg,'fabdem')
    }
  }
  const routes:Record<string,Report>={}
  const scenes=join(api,'scenes')
  for(const file of [...new Bun.Glob('*.gz').scanSync({cwd:scenes,onlyFiles:true})].sort()){
    const id=file.slice(0,-3)
    const scene=await read<{tiles:Tiles;roads:RoadData[]}>(join(scenes,file))
    const plan=await read<Paving>(join(paving,file))
    routes[id]=await compare(driving(scene,plan),sample(scene.tiles,id))
  }
  const index=await Bun.file(join(api,'places.json')).json()
  const network:Line[]=await Bun.file(join(api,'network.json')).json()
  const districts:Record<string,Report & {station:string}>={}
  for(const line of network)for(const station of line.stations){
    if(station.type==='tunnel')continue
    const point=index.places[placeKey(line,station.name)].point
    if(Object.hasOwn(districts,point))continue
    const site=await read<{tiles:Tiles;rail:{line:string}}>(join(places,point+'.gz'))
    const report=await compare(district(site),sample(site.tiles,site.rail.line))
    districts[point]={station:station.name,...report}
  }
  return {source:'FABDEM',driving:summary(routes),stations:summary(districts)}
}

if(import.meta.main){
  const {values,positionals}=parseArgs({
    args:Bun.argv.slice(2),allowPositionals:true,
    options:{paving:{type:'string'},places:{type:'string'},project:{type:'boolean'},help:{type:'boolean',short:'h'}},
  })
  const usage=values.project?'用法 bun run check:street-grades 高程目录 新输出目录':
    '用法 bun scripts/geo/road_surface/flat-sections.ts 数据目录 高程目录 报告文件 [--paving 铺装目录] [--places 站区目录]'
  if(values.help){
    console.log(usage)
    process.exit(0)
  }
  const root=resolve(import.meta.dir,'../../..')
  if(values.project)positionals.unshift(process.env.METRO_DIR || join(root,'public/api'))
  if(positionals.length!==3)throw new Error(usage)
  const [api,terrain,target]=positionals
  let output=target
  if(values.project) {
    const folder=join(await realpath(dirname(resolve(target))),basename(resolve(target)))
    if(['public','dist'].some(name=>folder.startsWith(join(root,name)+sep)))throw new Error('输出目录不能放在发布资源中')
    await realpath(terrain)
    await mkdir(folder)
    output=join(folder,'flat-sections.json')
  }
  if(await Bun.file(output).exists())throw new Error('报告文件已经存在，请改用新文件')
  const result=await survey(new Terrain(terrain),api,values.paving,values.places)
  await writeFile(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
  console.log('行车图长平段',result.driving.total)
  console.log('站外长平段',result.stations.total)
}
