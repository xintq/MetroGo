#!/usr/bin/env bun
/** 仅延伸站旁地面街道的实体路堤。沿路缘和街角弧逐段求坡面极值，另保留上下跨净空。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {join,resolve} from 'node:path'
import {fullTrip,lines} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {stationVicinity} from './vicinity'
import {edgeAt,kerbArc,type Edge,type Road} from '../../../src/world/roads'
import {roadDecks} from '../../../src/world/road-overpasses'
import {RAISED_DECK,ROAD_BRIDGE_JOIN} from '../../../src/world/viaduct'
import {avenueSection} from '../../../src/world/tram-avenue'
import type {GeoTile} from '../../../src/world/street-projection'
import {riverBanks} from '../../../src/world/river-city'
import {SpatialGrid,type Site} from '../chongqing/clearance'
import {intersectTerrain} from '../terrain-intersection'
import {save} from '../level-tiles'

const root=resolve(process.env.METRO_DIR??'public/api')
const write=process.argv.includes('--write')
if(write)assert(![resolve('public/api'),resolve('dist/api')].includes(root),'需要独立地图副本')
const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
interface Span extends Site {dx:number;dz:number;inv:number;width:number;y:number;dy:number;street?:number}
interface Point extends Site {y:number}
const stats={profiles:0,streets:0,edges:0,caps:0,protected:0,tall:0,deepest:0,minEmbed:Infinity}
for(const line of lines){
  if(selected.length && !selected.includes(line.id))continue
  if(line.stations.every(s=>s.type==='tunnel'))continue
  const file=join(root,'scenes',line.id+'.gz')
  const scene=JSON.parse(gunzipSync(await Bun.file(file).bytes()).toString()) as {tiles:Record<string,GeoTile>;roads:Road[]}
  const {tiles,roads}=scene
  const overlap=intersectTerrain(tiles)
  const track=new Track(new Train('T01',fullTrip(line.id)))
  const water=riverBanks(track.rivers)
  const near=stationVicinity(track)
  const barriers=new SpatialGrid<Span>(20)
  function guard(a:Point,b:Point,width:number,street?:number){
    if(!near(a) && !near(b))return
    const dx=b.x-a.x,dz=b.z-a.z
    const span={x:a.x,z:a.z,dx,dz,inv:1/(dx*dx+dz*dz||1),width,y:a.y,dy:b.y-a.y,street}
    barriers.insert(span,a.x,a.z,b.x,b.z,width+8)
  }
  for(let d=-130;d<track.length+130;d+=6){
    for(const back of [false,true])guard(track.frame(d,back),track.frame(d+6,back),track.platform(d,6)?11:5.7)
    if(line.kind==='tram')guard(avenueSection(track,d),avenueSection(track,d+6),16.7)
  }
  for(const tile of Object.values(tiles))for(const bridge of tile.railBridges??[]){
    const pts=bridge.points.map(([x,y,z])=>({x:x*.01,y:y*.01,z:z*.01}))
    for(let i=1;i<pts.length;i++)guard(pts[i-1],pts[i],bridge.gap+5.9)
  }
  for(const [r,road] of roads.entries()){
    if(road.retired)continue
    let a=edgeAt(road,0)
    for(let i=1;i<road.points.length/5;i++){
      const b=edgeAt(road,i)
      guard(a,b,Math.max(a.half,b.half)+.86,r)
      a=b
    }
  }
  function occupied(p:Point,r:number){
    if(water(p.x,-Infinity,p.z))return true
    for(const s of barriers.at(p.x,p.z)??[]){
      if(s.street===r)continue
      const x=p.x-s.x,z=p.z-s.z
      const t=Math.max(0,Math.min(1,(x*s.dx+z*s.dz)*s.inv))
      if((x-t*s.dx)**2+(z-t*s.dz)**2>s.width**2)continue
      if(s.street===undefined || p.y-(s.y+s.dy*t)>2.6)return true
    }
    return false
  }
  const before=stats.edges
  let dirty=false
  for(const [r,road] of roads.entries()){
    const last=road.points.length/5-1
    if(road.retired || road.bridge || road.underpass || road.waterBridge || road.rank>=3)continue
    const support:NonNullable<Road['banks']>={}
    const bridge=roadDecks[line.id]?.[r]
    const open=new Set<number>()
    const outer=(p:Edge,side:number)=>({
      x:p.x+p.rightX*side*(p.half+.15),y:p.y,z:p.z+p.rightZ*side*(p.half+.15),
    })
    function embed(a:Point,b:Point,edge:number,slot:0|1|2){
      const dx=b.x-a.x,dz=b.z-a.z
      const span=Math.hypot(dx,dz)
      if(span<.001)return
      const tX=dz*.004/span,tZ=-dx*.004/span
      const poly=[{x:a.x+tX,z:a.z+tZ},{x:b.x+tX,z:b.z+tZ},{x:b.x-tX,z:b.z-tZ},{x:a.x-tX,z:a.z-tZ}]
      let drop=-Infinity
      const area=overlap(poly,p=>{
        const t=((p.x-a.x)*dx+(p.z-a.z)*dz)/(span*span)
        drop=Math.max(drop,a.y+(b.y-a.y)*t-p.y)
      })
      stats.profiles++
      if(drop<=(slot===2?1.6:1.92)-.19)return
      if(area<span*.0079)return
      // 上跨和洞口有专用结构，不能把侧墙拉到下层路面。另给路侧车辆和轨道留余量。
      const count=Math.ceil(span/.58)
      for(let j=0;j<=count;j++){
        const t=j/count
        if(occupied({x:a.x+dx*t,z:a.z+dz*t,y:a.y+(b.y-a.y)*t},r)){
          stats.protected++
          if(slot===2)open.add(edge)
          return
        }
      }
      // 超过两层楼的高差可能来自多层匝道、跨谷或 30 米高程本身的误差。
      // 不以一个断面推断有连续重力式挡墙，保留已有梁底和通行空间。
      if(drop>6){
        stats.tall++
        if(slot===2)open.add(edge)
        return
      }
      const depth=Math.ceil((drop+.28)*100)
      const row=support[edge]??=[0,0,0]
      row[slot]=Math.max(row[slot],depth)
      stats.deepest=Math.max(stats.deepest,depth*.01)
      stats.minEmbed=Math.min(stats.minEmbed,depth*.01-drop)
      if(slot!==2)stats.edges++
    }
    let previous=edgeAt(road,0)
    for(let i=1;i<=last;i++){
      const next=edgeAt(road,i)
      const flags=road.points[i*5+4]|road.points[i*5-1]
      const overpass=bridge && previous.distance<bridge.to && next.distance>bridge.from
      if((near(previous)||near(next)) && !(flags&(RAISED_DECK|ROAD_BRIDGE_JOIN)) && !overpass){
        embed(outer(previous,-1),outer(next,-1),i,0)
        embed(outer(previous,1),outer(next,1),i,1)
        for(const [index,point,sign] of [[0,previous,-1],[last,next,1]] as const){
          if((sign===1?i!==last:i!==1) || !(road.points[index*5+4]&4))continue
          const arc=Array.from({length:13},(_,j)=>{
            const [x,y,z]=kerbArc(point,point.half,sign,j)
            return {x,y,z}
          })
          if(arc.some(p=>occupied(p,r)))continue
          for(let j=1;j<arc.length;j++)embed(arc[j-1],arc[j],index,2)
        }
      }
      previous=next
    }
    for(const i of open){
      if(!support[i])continue
      support[i][2]=0
      if(!support[i][0] && !support[i][1])delete support[i]
    }
    stats.caps+=Object.values(support).filter(row=>row[2]).length
    if(Object.keys(support).length)stats.streets++
    if(!write)assert.deepEqual(road.banks??{},support,line.id+' 道路 '+r+' 护坡与地形不匹配')
    else if(JSON.stringify(road.banks??{})!==JSON.stringify(support)){
      dirty=true
      if(Object.keys(support).length)road.banks=support
      else delete road.banks
    }
  }
  if(line.id==='dl202')assert(Object.keys(roads[446].banks??{}).length>0,'书香一街外沿缺失')
  if(dirty)await save(file,new TextEncoder().encode(JSON.stringify(scene)))
  console.log(line.id,'补齐坡地支路侧墙',stats.edges-before,'段')
}
console.log('站旁支路复核',JSON.stringify(stats))
