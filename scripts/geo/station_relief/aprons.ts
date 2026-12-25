#!/usr/bin/env bun
/** 低侧立面前的小台地。用真实楼脚和外沿投影求埋深，不会把建筑底层延伸到土里。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {join,resolve} from 'node:path'
import {requireMapCopy} from './map-copy'
import {buildingPlots} from '../../../src/world/building-plots'
import {type GeoTile} from '../../../src/world/street-projection'
import {stationWorks} from '../../../src/world/station-roads'
import {type Road,edgeAt} from '../../../src/world/roads'
import {fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {avenueSection} from '../../../src/world/tram-avenue'
import type {SurfaceRail} from '../../../src/world/overground'
import {Setbacks,SpatialGrid,withinOutline,type Site} from '../chongqing/clearance'
import {intersectTerrain} from '../terrain-intersection'
import {measurePlot} from '../footings'
import {save} from '../level-tiles'

const root=resolve(process.env.METRO_DIR??'public/api')
const write=process.argv.includes('--write')
if(write)requireMapCopy(root)
const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
interface Area{
  tiles:Record<string,GeoTile>
  roads?:Road[]
  rail?:SurfaceRail
  connections?:SurfaceRail[]
  exits?:[string,number,number,number][]
}
const cm=(meters:number)=>Math.round(meters*100) || 0
const load=async(name:string)=>gunzipSync(await Bun.file(join(root,name+'.gz')).bytes())
const report={districts:0,aprons:0,buildings:0,lowestEmbed:Infinity,lowestClearance:Infinity}

async function prepare(data:Area,group:string,id:string){
  const guard=new Setbacks()
  const stems=new SpatialGrid<Site>(8)
  const put=(x:number,z:number)=>stems.insert({x,z},x,z,x,z,2)
  const onLine=group==='scenes'
  const parksFile=Bun.file(join(root,'parks',id+'.gz'))
  const parks=await parksFile.exists()?JSON.parse(gunzipSync(await parksFile.bytes()).toString()):{}
  if(onLine){
    const track=new Track(new Train('T01',fullTrip(id)))
    for(let d=-130;d<=track.length+130;d+=8){
      for(const back of [false,true]) {
        const a=track.frame(d,back),b=track.frame(d+8,back)
        guard.add('rail',a,b,track.line.kind==='tram'?21:17)
      }
      if(id==='dl202')guard.add('road',avenueSection(track,d),avenueSection(track,d+8),18.6)
    }
    for(const road of data.roads??[]){
      let a=edgeAt(road,0)
      for(let index=1;index<road.points.length/5;index++){
        const b=edgeAt(road,index)
        guard.add('road',a,b,Math.max(a.half,b.half)+1.4)
        a=b
      }
    }
  }else{
    stationWorks(data.tiles,(a,b,radius)=>guard.add('road',a,b,radius+1.6))
    for(const rail of [data.rail,...data.connections??[]]){
      if(!rail)continue
      const {rows}=rail
      for(let i=1;i<rows.length;i++){
        const [x,,z]=rows[i-1],[u,,v]=rows[i]
        guard.add('rail',{x,z},{x:u,z:v},25)
      }
    }
    for(const [,x,,z] of data.exits??[])guard.add('exit',{x,z},{x,z},5.7)
  }
  for(const [key,tile] of Object.entries(data.tiles)){
    for(const row of tile.b)guard.wall(row.slice(2))
    if(!onLine)for(const [width,x,,z,u,,v] of tile.r)guard.add('road',{x,z},{x:u,z:v},width*.5+1.6)
    for(const [x,,z,,width] of tile.frontages??[])guard.add('exit',{x,z},{x,z},width*.5+1.5)
    for(const bridge of tile.railBridges??[]){
      for(const [x,,z] of bridge.points){
        const p={x:x*.01,z:z*.01}
        guard.add('rail',p,p,bridge.gap+9)
      }
    }
    if(!tile.slopes)continue
    for(const [x,,z] of tile.t)put(x,z)
    const grove=tile.grove??[]
    for(let i=0;i<grove.length;i+=4)put(grove[i]*.1,grove[i+2]*.1)
    for(const [x,,z] of parks[key]?.cnPlants??[])put(x*.1,z*.1)
    for(const [x,,z,,width] of parks[key]?.cnBeds??[]){
      const p={x:x*.01,z:z*.01}
      guard.add('pier',p,p,width*.005+2.3)
    }
    if(tile.forest){
      const file=await load('woodland/'+tile.forest)
      const rows=new Uint16Array(file.buffer,file.byteOffset,file.byteLength/2)
      const {c}=tile
      for(let i=0;i<rows.length;i+=4){
        const u=rows[i]/65535,v=rows[i+1]/65535
        put(c[0]+u*(c[2]-c[0])+v*(c[4]-c[0]),c[1]+u*(c[3]-c[1])+v*(c[5]-c[1]))
      }
    }
  }
  return {guard,stems}
}

async function processArea(group:string,id:string){
  const name=group+'/'+id
  const area:Area=JSON.parse((await load(name)).toString())
  const {tiles}=area
  if(!Object.values(tiles).some(tile=>tile.slopes))return
  const {guard,stems}=await prepare(area,group,id)
  const contact=intersectTerrain(tiles)
  let count=0,dirty=false
  for(const [key,tile] of Object.entries(tiles)){
    if(!tile.slopes)continue
    const accepted:NonNullable<GeoTile['aprons']>=[]
    const buildings=new Set<number>()
    for(const {coords,base,bottom,index,height,station} of buildingPlots(tile)){
      if(station || tile.waterPlots?.includes(index) || tile.towerBases?.[index])continue
      const usage=tile.surveyed?.[index]?.[1]
      if(height<5 || base-bottom<3.36 || usage==='transportation' || usage==='carpark')continue
      const footprint=tile.b[index].slice(2)
      for(let i=0;i<coords.length;i+=2){
        const j=(i+2)%coords.length
        const dx=coords[j]-coords[i],dz=coords[j+1]-coords[i+1]
        const length=Math.hypot(dx,dz)
        if(length<6.45)continue
        const parts=Math.ceil(length/18)
        for(let part=0;part<parts;part++){
          const ratio=(part+.5)/parts
          const x=cm(coords[i]+dx*ratio),z=cm(coords[i+1]+dz*ratio)
          const side=withinOutline(x*.01-dz/length*.15,z*.01+dx/length*.15,footprint,0)?-1:1
          const turn=Math.round(Math.atan2(-side*dz,side*dx)*10000) || 0
          const cos=Math.cos(turn*.0001),sin=Math.sin(turn*.0001)
          const half=Math.floor(length*50/parts)-48
          const depth=base-bottom>4.5?215:167
          const at=(u:number,v:number)=>({x:.01*(x+cos*u+sin*v),z:.01*(z-sin*u+cos*v)})
          // 排除内部分栋线，挡墙仅沿原有外轮廓。留出公路、站厅、树干和出入口。
          const edge=at(0,14)
          if(withinOutline(edge.x,edge.z,footprint,0))continue
          let occupied=false
          const steps=Math.ceil(half/24)
          for(let k=0;k<=steps && !occupied;k++){
            const along=(k/steps*2-1)*half
            for(const outward of [72,depth-28]){
              const p=at(along,outward)
              if(guard.conflicts({...p,y:base,h:.1,type:3}) ||
                stems.at(p.x,p.z)?.some(s=>Math.hypot(s.x-p.x,s.z-p.z)<1.02)){
                occupied=true
                break
              }
            }
          }
          if(occupied)continue
          const shape=[at(-half,-9),at(half,-9),at(half,depth),at(-half,depth)]
          const surface=measurePlot(shape,contact)
          if(!surface.adjusted || Math.abs(surface.coverage-surface.area)>.001)continue
          const floor=base-.18
          const drop=floor-surface.max
          if(drop<.73 || floor-surface.min<2.39)continue
          const top=cm(floor-Math.floor((drop-.41)/3.12)*3.12)
          if(top*.01-surface.min>6.2)continue
          const foot=Math.floor(surface.min*100)-39
          report.lowestEmbed=Math.min(report.lowestEmbed,surface.min-foot*.01)
          report.lowestClearance=Math.min(report.lowestClearance,top*.01-surface.max)
          accepted.push([index,x,z,turn,half,depth,foot,top])
          buildings.add(index)
          guard.add('pier',at(-half,depth*.5),at(half,depth*.5),depth*.005+.4)
        }
      }
    }
    if(!write)assert.deepEqual(tile.aprons??[],accepted,name+' '+key+' 低侧台地发生变化')
    else if(JSON.stringify(tile.aprons??[])!==JSON.stringify(accepted)){
      dirty=true
      if(accepted.length)tile.aprons=accepted
      else delete tile.aprons
    }
    count+=accepted.length
    report.buildings+=buildings.size
  }
  if(dirty)await save(join(root,name+'.gz'),new TextEncoder().encode(JSON.stringify(area)))
  if(!count)return
  report.districts++
  report.aprons+=count
  if(group==='scenes')console.log(id,'坡脚台地',count)
}
for(const group of ['scenes','places']){
  const files=[...new Bun.Glob('*.gz').scanSync(join(root,group))].sort()
  for(const file of files){
    const id=file.slice(0,-3)
    if(!selected.length || selected.includes(id))await processArea(group,id)
  }
}
console.log('台地落脚复核',JSON.stringify(report))
