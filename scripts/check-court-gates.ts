#!/usr/bin/env bun
/** 用实际单精度模型从坡面跨过门线。三份站图各自有斜截面，不能按驾驶图的宽度推算。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {DoubleSide,Group,Mesh,Raycaster,Vector3} from 'three'
import {buildRoofCourts,type RoofCourt} from '../src/world/roof-courts'
import {buildStreets,edgeAt,type Road} from '../src/world/roads'
import {Materials,release} from '../src/world/primitives'
import type {GeoTile} from '../src/world/street-projection'
import {streetScene,cacheStreets} from './geo/road_surface/rendered'

const api=process.env.METRO_DIR??'public/api'
const paving=process.env.METRO_PAVING??join(api,'paving')
const materials=new Materials()
materials.flat.side=DoubleSide
const ray=new Raycaster()
const up=new Vector3(0,1,0),down=new Vector3(0,-1,0)
const records=[]

async function load(site:number|string){
  if(site==='dl201'){
    const {roads,tiles}=await streetScene(site,join(api,'scenes'),paving)
    const tile=Object.values(tiles).find(t=>t.courts)!
    const ramps=roads.filter(road=>road.street?.courtEntry)
    return {ramps,tile}
  }
  const bytes=await Bun.file(join(api,'places',site+'.gz')).bytes()
  const {tiles}=JSON.parse(gunzipSync(bytes).toString()) as {tiles:Record<string,GeoTile>}
  const tile=Object.values(tiles).find(t=>t.courts)!
  return {ramps:tile.stationDecks!,tile}
}

function verify(site:string|number,tile:GeoTile,ramps:Road[],low:boolean){
  assert(tile.courts && ramps.length===2,site+' 应接入两处庭院')
  const streets=new Group(),court=new Group()
  const ways:NonNullable<GeoTile['ways']>=ramps.map((road,id)=>{
    const end=road.points.length/5-1
    return [id,end-2,end]
  })
  cacheStreets(materials,ramps)
  buildStreets(streets,materials,{...tile,ways,junctions:undefined,roadbed:undefined,streetSites:undefined},ramps,low,false)
  buildRoofCourts(court,materials,tile.courts,low,false,tile.stationDecks)
  streets.updateMatrixWorld(true)
  court.updateMatrixWorld(true)
  const deck=court.getObjectByName('沁园入口与庭院铺面') as Mesh
  const roadSurface=streets.getObjectByName('沿线实景路网') as Mesh
  assert(deck && roadSurface)
  let samples=0
  let step=0
  let clearance=Infinity
  const obstacles=[...court.children,...streets.children].filter(mesh=>mesh!==roadSurface && mesh!==deck)
  for(const ramp of ramps){
    const end=edgeAt(ramp,ramp.points.length/5-1)
    const yard:RoofCourt|undefined=tile.courts.find(c=>c.entrances.some(([x,z])=>Math.hypot(x-end.x,z-end.z)<.004))
    assert(yard && Math.abs(yard.top-end.y)<.001)
    // 沿门线的正交方向探查全宽，再穿过门内约两米。两侧各留 12 厘米路缘。
    for(let i=0;i<=40;i++){
      const lateral=(end.half-.12)*(i/20-1)
      for(const depth of [-.013,.013,.35,.72,1.3,1.9]){
        const width=depth>.013?Math.min(end.half-.12,2.38):end.half-.12
        const u=Math.min(width,Math.max(-width,lateral))
        const x=end.x+end.rightX*u+end.rightZ*depth
        const z=end.z+end.rightZ*u-end.rightX*depth
        const p=new Vector3(x,end.y+.025,z)
        ray.set(p,down)
        const surface=ray.intersectObject(depth<0?roadSurface:deck,false)[0]
        const message:string=[site,yard.way,i,depth,x,z].join(' ')
        assert(surface,message+' 接缝两侧应有实铺')
        assert(!ray.intersectObject(depth<0?deck:roadSurface,false).length,message+' 铺装和庭院重叠')
        step=Math.max(step,Math.abs(surface.point.y-end.y))
        ray.set(p,up)
        const obstacle=ray.intersectObjects(obstacles,false)[0]
        if(obstacle)clearance=Math.min(clearance,obstacle.distance+.025)
        samples++
      }
    }
  }
  assert(step<.006,site+' 入口接缝过大 '+step)
  assert(clearance>4.5 && clearance<5.1,site+' 门内有障碍或缺少门架 '+clearance)
  for(const group of [streets,court]){
    group.traverse(object=>{if(object instanceof Mesh && !('isInstancedMesh' in object))object.geometry.dispose()})
    release(group)
  }
  return {site,low,gates:ramps.length,samples,step:+step.toFixed(6),clearance:+clearance.toFixed(4)}
}

for(const site of ['dl201',430,431,432]){
  const {tile,ramps}=await load(site)
  for(const low of [false,true])records.push(verify(site,tile,ramps,low))
}
materials.dispose()
console.log('庭院斜接与入口净空',JSON.stringify(records))
if(process.argv.includes('--report'))await Bun.write('docs/road-network/court-entries.json',JSON.stringify(records,null,2)+'\n')
