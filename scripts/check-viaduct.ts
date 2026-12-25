#!/usr/bin/env bun
/** 用实际铺装三角形和桥墩落点检查双向高架，含曲线内侧、上下跨桥和李子坝站楼。 */
import { strict as assert } from 'node:assert'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'
import { fullTrip,lines } from '../src/game/network.ts'
import { Train } from '../src/game/train.ts'
import { Track,LIZIBA_SPAN,surveyAt } from '../src/world/track.ts'
import { type Road,edgeAt,type Edge } from '../src/world/roads.ts'
import { crossingAt } from '../src/world/river-city.ts'
import { terrainHeight,type GeoTile } from '../src/world/street-projection.ts'
import { RoadSpace,pierPhase,pierSites,regularPier,NO_OVERHEAD,NO_ROAD_PIER,RAISED_DECK } from '../src/world/viaduct.ts'
import { roadLevels } from './geo/road-crossings'
import { dalianCrossings } from '../src/world/short-bridges'
import { bankGeometry } from '../src/world/embankment'
import { BLOCK } from '../src/world/infrastructure'
import { measureHeadroom } from './geo/bridge-headroom'

interface Point { x:number; z:number }
interface Section {
  name:string
  left:Point;right:Point;nextLeft:Point;nextRight:Point
  lo:number;hi:number
  light?:Point[]
  post?:Point
}
function side(edge:Edge,across:number){
  return {x:edge.x+across*edge.rightX,z:edge.z+across*edge.rightZ}
}
function squareDistance(a:Point,b:Point,p:Point){
  const u=b.x-a.x,v=b.z-a.z,x=p.x-a.x,z=p.z-a.z
  const t=Math.max(0,Math.min(1,(u*x+v*z)/Math.max(.000001,u*u+v*v)))
  return (x-t*u)**2+(z-t*v)**2
}
const cross=(a:Point,b:Point,p:Point)=>(b.x-a.x)*(p.z-a.z)-(b.z-a.z)*(p.x-a.x)
function touches(a:Point,b:Point,c:Point,p:Point,squared:number){
  const u=cross(a,b,p),v=cross(b,c,p),w=cross(c,a,p)
  if((u>=0 && v>=0 && w>=0) || (u<=0 && v<=0 && w<=0))return true
  return squareDistance(a,b,p)<squared || squareDistance(b,c,p)<squared || squareDistance(c,a,p)<squared
}

const key=(x:number,z:number)=>Math.floor(x/32)*1_000_000+Math.floor(z/32)
function sections(roads:Road[]){
  const grid=new Map<number,Section[]>()
  for(const [index,road] of roads.entries()){
    if(road.retired)continue
    let a=edgeAt(road,0)
    for(let i=1;i<road.points.length/5;i++){
      const b=edgeAt(road,i)
      const flags=road.points[5*i+4]
      const clear=!a.junction && !b.junction
      const crossing=(spacing:number,phase=0)=>
        Math.floor((b.distance+phase)/spacing)!==Math.floor((a.distance+phase)/spacing)
      const segment:Section={
        name:(road.name||'无名路')+' #'+index+'-'+i,
        lo:Math.min(a.y,b.y),hi:Math.max(a.y,b.y),
        left:side(a,-a.half),right:side(a,a.half),nextLeft:side(b,-b.half),nextRight:side(b,b.half),
      }
      const section=flags|road.points[5*i-1]
      if(clear && road.rank>=3 && !(section&NO_OVERHEAD)){
        const width=b.half
        if(road.name && crossing(635,391))segment.light=[side(b,width+.55),side(b,width-5.5)]
        else if(crossing(41,8))segment.light=[side(b,width+.42),side(b,width-2.44)]
      }
      if((road.bridge || section&RAISED_DECK) && !(flags&NO_ROAD_PIER) && crossing(26))segment.post=b
      const cell=key((a.x+b.x)*.5,(a.z+b.z)*.5)
      if(!grid.has(cell))grid.set(cell,[])
      grid.get(cell)!.push(segment)
      a=b
    }
  }
  return grid
}

const folder=process.env.METRO_SCENES_IN??'public/api/scenes'
const north=process.argv.includes('--north')
const only=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const reports=[]
const levels=[]
const headroom=[]
const failures=new Map<string,string>()
for(const line of lines){
  if((line.city==='cq')===north || line.kind==='tram' || line.stations.every(s=>s.type==='tunnel'))continue
  if(only.length && !only.includes(line.id))continue
  const file=join(folder,line.id+'.gz')
  const {roads,tiles}=JSON.parse(gunzipSync(await Bun.file(file).bytes()).toString()) as {roads:Road[];tiles:Record<string,GeoTile>}
  const grid=sections(roads)
  const space=new RoadSpace(roads,tiles)
  if(line.id==='dl13')headroom.push(...measureHeadroom(roads))
  if(north){
    for(const entry of roadLevels(line.id,roads)){
      assert.notEqual(entry.upper,entry.railAbove,line.id+' 公路桥上下层次错误 '+entry.way)
      assert(entry.separation>=(entry.upper?8.15:6.85),line.id+' 公路桥缺少净空 '+entry.way)
      levels.push({line:line.id,...entry})
    }
  }
  const mono=line.kind==='monorail'
  let probes=0,above=0,below=0,columns=0,relocated=0,portals=0,spans=0,bankFaces=0
  let nearestBelow=Infinity,nearestAbove=Infinity,liziba=Infinity,street=Infinity,embedment=Infinity
  const bad=(reason:string,name:string,d:number,dy:number)=>{
    const label=reason+' '+line.id+' '+name.split('-')[0]
    if(!failures.has(label))failures.set(label,`${name} 行程 ${d.toFixed(1)} 米，高差 ${dy.toFixed(2)} 米`)
  }
  for(const reverse of [false,true]){
    const trip=fullTrip(line.id)
    if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
    const track=new Track(new Train('CQ0201',trip))
    const station=track.coveredStation
    const spacing=mono?24:28
    if(track.line.kind!=='tram'){
      const last=surveyAt(line.id,line.stations.length-1)
      for(let start=-2*BLOCK;start<track.length;start+=BLOCK){
        const bank=bankGeometry(track,start,BLOCK,space)
        if(!bank)continue
        const xyz=bank.getAttribute('position')
        const indices=bank.index!.array
        const uv=bank.getAttribute('uv')
        for(let i=0;i<indices.length;i+=3){
          const a=indices[i],b=indices[i+1],c=indices[i+2]
          const at=uv.getX(a)
          if(at<0 || at>last)continue
          bankFaces++
          const top=Math.max(xyz.getY(a),xyz.getY(b),xyz.getY(c))
          for(const [u,v] of [[a,b],[b,c],[c,a]]){
            for(const fraction of [0,.5]){
              const x=xyz.getX(u)+(xyz.getX(v)-xyz.getX(u))*fraction
              const z=xyz.getZ(u)+(xyz.getZ(v)-xyz.getZ(u))*fraction
              if(space.occupied(x,z,top,.18))bad('路堤覆盖车道','路堤',at,0)
              if(u%3===2 && v%3===2){
                const y=xyz.getY(u)+(xyz.getY(v)-xyz.getY(u))*fraction
                const soil=space.elevation(x,z)
                if(y>soil+.01)bad('坡脚悬空','路堤',at,y-soil)
              }
            }
          }
        }
        bank.dispose()
      }
    }
    for(let d=-track.trainLength-16;d<=track.length+20;d+=.75){
      for(const opposing of [false,true]){
        if(track.environment(d,opposing)==='tunnel')continue
        const f=track.frame(d,opposing)
        const center=key(f.x,f.z)
        const atBuilding=station && Math.abs(station.distance-d)<LIZIBA_SPAN.length*.5
        const reach=atBuilding?LIZIBA_SPAN.halfWidth-track.gap(d)*.5:2.22
        probes++
        for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
          const list=grid.get(center+1_000_000*i+j)
          if(!list)continue
          for(const s of list){
            if(Math.abs(s.left.x-f.x)>reach+26 || Math.abs(s.left.z-f.z)>reach+26)continue
            if(s.light && s.hi>f.y-11.9 && s.lo<f.y+5.4 && squareDistance(s.light[0],s.light[1],f)<5.76){
              bad('路灯或标牌',s.name,d,s.hi-f.y)
            }
            if(s.post && s.hi>f.y && Math.hypot(s.post.x-f.x,s.post.z-f.z)<3)bad('公路桥墩',s.name,d,s.hi-f.y)
            const limit=reach*reach
            if(!touches(s.left,s.right,s.nextLeft,f,limit) && !touches(s.nextLeft,s.right,s.nextRight,f,limit))continue
            if(atBuilding && s.hi>f.y-27.1 && s.lo<f.y+41)bad('李子坝站楼',s.name,d,s.hi-f.y)
            if(s.hi<f.y){
              const gap=f.y-s.hi
              if(station && Math.abs(d-station.distance)<1100){
                liziba=Math.min(liziba,gap)
                if(s.name.startsWith('李子坝正街'))street=Math.min(street,gap)
              }
              nearestBelow=Math.min(nearestBelow,gap)
              below++
              if(gap<6.85)bad('下穿路面',s.name,d,-gap)
            }else{
              nearestAbove=Math.min(nearestAbove,s.lo-f.y)
              above++
              if(s.lo-f.y<8.15)bad('上跨桥面',s.name,d,s.lo-f.y)
            }
          }
        }
      }
    }
    if(line.id==='dl13'){
      for(const span of dalianCrossings){
        const road=roads.find(r=>r.name===span.road)
        assert(road,span.road+' 缺少公路')
        assert.equal(track.environment(track.distanceAt(span.at)),'elevated',span.road+' 缺少短桥')
        for(const support of [span.from,span.interiorWall,span.to]){
          if(support===undefined)continue
          const abutment=track.frame(track.distanceAt(support))
          for(let offset=-4.85;offset<=4.85;offset+=.1){
            const point=abutment.local(offset-2.25,0)
            assert(!space.occupied(point.x,point.z,point.y,1.05),span.road+' 桥台位于车道内 '+support)
          }
        }
      }
    }
    const phase=pierPhase(track,spacing)
    const first=phase+Math.ceil((-track.trainLength-16-phase)/spacing)*spacing
    for(let d=first;d<track.length+24;d+=spacing){
      if(!regularPier(track,d) || crossingAt(track,d))continue
      if(station && Math.abs(station.distance-d)<27)continue
      const sites=pierSites(track,d,space,mono)
      if(!sites.length){spans++;continue}
      for(const site of sites){
        if(site.at!==d || site.columns[0]!==0)relocated++
        if(site.columns.length===2)portals++
        for(const x of site.columns){
          columns++
          const foot=site.frame.local(site.center+x,0)
          const beam=mono?2.67:2.36
          const depth=space.columnDepth(site.frame,site.center+x,beam,track.drop(site.at)+12)
          const penetration=terrainHeight(tiles,foot.x,foot.z)-(foot.y-beam-depth)
          embedment=Math.min(embedment,penetration)
          if(penetration<.5)bad('墩柱悬空','柱脚',d,penetration)
          const center=key(foot.x,foot.z)
          for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
            const list=grid.get(center+1_000_000*i+j)
            if(!list)continue
            for(const s of list){
              if(s.lo>foot.y+6)continue
              const margin=(mono?1.5:1.67)**2
              if(touches(s.left,s.right,s.nextLeft,foot,margin) || touches(s.nextLeft,s.right,s.nextRight,foot,margin)){
                bad('轨道桥墩',s.name,d,s.hi-foot.y)
              }
            }
          }
        }
      }
    }
  }
  if(line.id==='cq2'){
    assert(Number.isFinite(street))
    console.log('李子坝前后约 1.1 公里，轨面至下方道路最小高差',liziba.toFixed(2),'米，李子坝正街',street.toFixed(2),'米')
  }
  const row={line:line.id,probes,above,below,columns,relocated,portals,spans,bankFaces,embedment:+embedment.toFixed(2),
    roadBelow:Number.isFinite(nearestBelow)?+nearestBelow.toFixed(2):null,
    roadAbove:Number.isFinite(nearestAbove)?+nearestAbove.toFixed(2):null}
  reports.push(row)
  console.log(JSON.stringify(row))
}
assert(reports.length)
if(failures.size)console.error([...failures].slice(0,30))
assert.equal(failures.size,0,'存在道路与轨道净空冲突')
if(north && !only.length){
  assert.equal(reports.length,8)
  assert.equal(levels.length,39)
  assert.equal(levels.filter(item=>item.upper).length,32)
}
if(process.argv.includes('--report')){
  if(north)await Bun.write('docs/map-update/road-clearance.json',JSON.stringify({reports,levels,headroom},null,2)+'\n')
  else await Bun.write('docs/chongqing-clearance.json',JSON.stringify(reports,null,2)+'\n')
}
console.log(north?'大连、沈阳、青岛':'重庆',reports.length,'条线路和独立支段双向轨道、车道与桥墩净空检查通过')
