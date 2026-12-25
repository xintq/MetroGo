#!/usr/bin/env bun
/** 按游戏同款三角网复查全部站外鸟瞰图的边界高程及路面。 */
import { strict as assert } from 'node:assert'
import { gunzipSync } from 'node:zlib'
import { lines } from '../src/game/network.ts'
import { areaOf } from '../src/world/street-data.ts'
import { groundAt, type GeoTile } from '../src/world/street-projection.ts'
import { stationRoads, type RoadSurface } from '../src/world/station-roads.ts'
import { roadContacts } from './geo/road-contact'

const root=process.env.METRO_AREA_DIR??'public/api/places'
const done=new Set<number>()
const results=[]
const errors:string[]=[]
let edges=0,failedEdges=0,below=0,missing=0,samples=0,pieces=0,allChains=0,absent=0
let upperPieces=0,upperContacts=0,layered=0
let lowest=Infinity,highest=-Infinity
const durations:number[]=[]
for(const line of lines)for(const station of line.stations){
  const area=areaOf(line,station)
  if(done.has(area.point))continue
  done.add(area.point)
  const data=await Bun.file(root+'/'+area.point+'.gz').bytes()
  const {tiles}=JSON.parse(gunzipSync(data).toString()) as {tiles:Record<string,GeoTile>}
  for(const [key,tile] of Object.entries(tiles)){
    const [zoom,x,y]=key.split('-').map(Number)
    const n=Math.round(Math.sqrt(tile.e.length))
    const east=tiles[`${zoom}-${x+1}-${y}`],south=tiles[`${zoom}-${x}-${y+1}`]
    for(let i=0;i<n;i++){
      if(east){
        edges++
        if(tile.e[i*n+n-1]!==east.e[i*n])failedEdges++
      }
      if(south){
        edges++
        if(tile.e[n*(n-1)+i]!==south.e[i])failedEdges++
      }
    }
  }
  const surface:RoadSurface={xyz:[],uv:[],lanes:[],indices:[]}
  const start=performance.now()
  const {chains,segments,elevated,uncovered,ends,ranges}=stationRoads(tiles,surface)
  const flyovers=ranges.slice(1).reduce((sum,level)=>sum+
    Object.values(level.plan?.rows??{}).reduce((count,rows)=>count+rows.length,0),0)
  layered+=flyovers
  durations.push(performance.now()-start)
  pieces+=segments+elevated
  if(elevated){
    const upper=Object.entries(tiles).flatMap(([key,tile])=>
      (tile.stationDecks??[]).filter(road=>!ranges[0].owner?.get(key)?.[road.rows[0]]))
    assert.equal(upper.reduce((n,deck)=>n+deck.points.length/5-1,0),elevated)
    const contacts=roadContacts(tiles,upper)
    assert.equal(contacts.missing,0)
    assert.equal(contacts.buried,0)
    assert(contacts.min>.06,station.name+' 站区桥面被地形覆盖')
    upperContacts+=contacts.contacts
    upperPieces+=elevated
  }
  absent+=uncovered
  allChains+=chains
  assert.ok(segments>0 && chains>0)
  assert.equal(surface.xyz.length/3,surface.lanes.length/4)
  assert.equal(surface.xyz.length/3,surface.uv.length/2)
  let min=Infinity,max=-Infinity,covered=0,gaps=0
  const list=Object.entries(tiles)
  const {xyz,indices}=surface
  function testPoint(x:number,y:number,z:number,layer:Record<string,GeoTile>){
    let h:number|undefined
    let soil:number|undefined
    for(const [key,tile] of list) {
      h=groundAt(tile,x,z)
      if(h===undefined)continue
      soil=h
      if(layer[key]!==tile)h=groundAt(layer[key],x,z)
      break
    }
    if(h===undefined || soil===undefined){gaps++;return}
    const clearance=y-h
    // 路堤和高架的设计面与原地面独立验收。面层应高出自己的路床 12 厘米，
    // 也必须始终高于原地面，不允许用抬高道路的方式掩盖穿模。
    if(clearance<.06 || y-soil<.06)covered++
    min=Math.min(min,clearance)
    max=Math.max(max,clearance)
    samples++
  }
  for(const {vertex,face,vertices,faces,tiles:layer} of ranges){
    for(let i=vertex*3;i<(vertex+vertices)*3;i+=3)testPoint(xyz[i],xyz[i+1],xyz[i+2],layer)
    for(let i=face*3;i<(face+faces)*3;i+=3){
      const a=indices[i]*3,b=indices[i+1]*3,c=indices[i+2]*3
      testPoint((xyz[a]+xyz[b]+xyz[c])/3,(xyz[a+1]+xyz[b+1]+xyz[c+1])/3,(xyz[a+2]+xyz[b+2]+xyz[c+2])/3,layer)
    }
  }
  below+=covered
  missing+=gaps
  lowest=Math.min(lowest,min)
  highest=Math.max(highest,max)
  if(gaps || covered || uncovered || max>.22 || !Number.isFinite(min))errors.push(
    `${area.point} ${station.name} 遮挡 ${covered} 点，地形缺失 ${gaps} 点，未绘制 ${uncovered} 段，路面高差 ${min} 到 ${max} 米`)
  results.push({point:area.point,station:station.name,city:line.city,segments:segments+elevated,chains,ends,
    ...elevated||flyovers?{elevated:elevated+flyovers}:{},
    triangles:indices.length/3,samples:(xyz.length+indices.length)/3,uncovered,gaps,covered})
}
durations.sort((a,b)=>a-b)
console.log({stations:done.size,edges,failedEdges,pieces,upperPieces,upperContacts,layered,allChains,absent,samples,below,missing,lowest,highest,
  medianMs:durations[Math.floor(durations.length/2)],p95Ms:durations[Math.floor(durations.length*.95)],maxMs:durations.at(-1)})
if(errors.length)console.error(errors.slice(0,8))
assert.equal(done.size,737)
assert.equal(failedEdges,0)
assert.equal(errors.length,0)
if(process.argv.includes('--report'))await Bun.write('docs/station-ground-audit.json',JSON.stringify(results,null,2)+'\n')
console.log('站区地形高程、路网衔接与坡面净空复查通过')
