#!/usr/bin/env bun
/** 使用与驾驶画面相同的模型构造器。检查的是 BufferGeometry 中的单精度顶点。 */
import {join,resolve} from 'node:path'
import {meshWriter} from './mesh-writer'
import {gunzipSync} from 'node:zlib'
import {Group,InstancedMesh,Matrix4,Mesh} from 'three'
import {Materials,originalShape,release} from '../../../src/world/primitives'
import {buildBerths} from '../../../src/world/berths'
import {applyStreetPlan,streetTerrain,type StreetPlan} from '../../../src/world/road-plan'
import {buildStreets,type Road} from '../../../src/world/roads'
import {roadDecks} from '../../../src/world/road-overpasses'
import {connectWalkway} from '../../../src/world/liujiaping'
import {NO_OVERHEAD,NO_ROADSIDE_FENCE} from '../../../src/world/viaduct'
import tramLighting from '../../../src/world/tram-lighting.json'
import type {GeoTile} from '../../../src/world/street-projection'

export async function streetScene(id:string,source:string,plans:string){
  const load=async (filename:string)=>JSON.parse(gunzipSync(await Bun.file(filename).bytes()).toString())
  const {roads,tiles}=await load(join(source,id+'.gz')) as {roads:Road[];tiles:Record<string,GeoTile>}
  const plan=await load(join(plans,id+'.gz')) as StreetPlan
  applyStreetPlan(roads,tiles,plan)
  for(const [number,span] of Object.entries(roadDecks[id]??{}))roads[Number(number)].overpass=span
  if(id==='cq6'||id==='cq6b')connectWalkway(roads,id)
  const lighting=tramLighting[id as keyof typeof tramLighting]
  if(lighting){
    for(const [key,index] of lighting.omit)roads[key].points[5*index+4]|=NO_OVERHEAD
    for(const [key,from,to] of lighting.fences){
      for(let index=from;index<=to;index++)roads[key].points[5*index+4]|=NO_ROADSIDE_FENCE
    }
  }
  return {roads,tiles,tramLanes:plan.tramLanes,endAreas:plan.endAreas??[],stripes:plan.stripes??[]}
}

/** 离线核查无需 Canvas。保留路牌轮廓、灯柱、护栏和桥墩的真实坐标。 */
export function cacheStreets(materials:Materials,roads:Road[]){
  for(const key of ['asphalt','tram-road-shade','outer-asphalt','station-asphalt','asphalt-turns','outer-asphalt-turns']){
    materials.textures.set(key,materials.flat)
  }
  for(const road of roads){
    if(road.name)materials.textures.set('road-label-'+road.name+road.ref,materials.flat)
  }
}

/** 只导出接岸坡道与高桩承台顶板。封底板和竖直侧面不能代替路基。 */
export function quaySurface(m:Materials,tile:GeoTile,low=false){
  const entries=tile.berths?.filter(berth=>berth.kind==='pier')
  if(!entries?.length)return
  const group=new Group()
  buildBerths(group,m,entries,low,false)
  const xyz:number[]=[]
  group.traverse(mesh=>{
    if(!(mesh instanceof Mesh) || mesh.name!=='高桩承台')return
    const data=mesh.geometry
    const position=data.getAttribute('position'),top=data.getAttribute('panel')
    for(let i=0;i<data.index!.count;i+=3){
      const indices=[0,1,2].map(j=>data.index!.getX(i+j))
      if(indices.every(n=>top.getZ(n)===1)){
        for(const n of indices)xyz.push(position.getX(n),position.getY(n),position.getZ(n))
      }
    }
    data.dispose()
  })
  release(group)
  if(!xyz.length)throw new Error('码头顶面导出为空')
  return new Float32Array(xyz)
}

export async function extract(id:string,source:string,plans:string,dir:string,low=false){
  const {roads,tiles}=await streetScene(id,source,plans)
  const out=await meshWriter(join(dir,id+'.rendered'))
  const ground=await meshWriter(join(dir,id+'.ground'))
  const m=new Materials()
  cacheStreets(m,roads)
  let total=0,borders=0,objects=0
  const transform=new Matrix4()
  const plates:Float32Array[]=[]
  for(const [index,tile] of Object.values(tiles).entries()){
    if(tile.berths){
      const top=quaySurface(m,tile,low)
      if(top)plates.push(top)
    }
    const terrain=streetTerrain(tile)
    ground.write(new Uint32Array([terrain.positions.length/3,terrain.indices.length/3]))
    ground.write(Float32Array.from(terrain.positions))
    ground.write(Uint32Array.from(terrain.indices))
    const group=new Group()
    buildStreets(group,m,tile,roads,low,false,true)
    for(const mesh of group.children){
      if(mesh instanceof InstancedMesh){
        const shape=originalShape(mesh.geometry)
        const type=shape===m.box?2:shape===m.cylinder?3:shape===m.pipe?4:5
        out.write(new Uint32Array([type,index,mesh.count,0]))
        const items=new Float32Array(mesh.count*16)
        for(let i=0;i<mesh.count;i++){
          mesh.getMatrixAt(i,transform)
          transform.toArray(items,i*16)
        }
        out.write(items)
        objects+=mesh.count
        continue
      }
      if(!(mesh instanceof Mesh) || !mesh.geometry.index)throw new Error('未知道路物体 '+mesh.name)
      const {geometry}=mesh
      const points=geometry.getAttribute('position').array
      const indices=geometry.index.array
      const surface=mesh.name==='沿线实景路网'
      out.write(new Uint32Array([surface?0:1,index,points.length/3,indices.length/3]))
      out.write(points)
      out.write(Uint32Array.from(indices))
      if(surface)total+=indices.length/3
      else borders+=indices.length/3
    }
    release(group)
  }
  await out.end()
  await ground.end()
  if(plates.length){
    const plate=await meshWriter(join(dir,id+'.quay'))
    for(const vertices of plates)plate.write(vertices)
    await plate.end()
  }
  m.dispose()
  console.log(id,total,'个路面',borders,'个侧面与桥板',objects,'个道路附属模型')
}

if(import.meta.main){
  const source=resolve(process.env.METRO_DIR??'public/api','scenes')
  const plans=resolve(process.argv[2])
  const output=resolve(process.argv[3])
  const selected=process.argv.slice(4).filter(arg=>arg!=='--low')
  const routes=selected.length?selected:[...new Bun.Glob('*.gz').scanSync(source)].map(f=>f.slice(0,-3)).sort()
  for(const id of routes)await extract(id,source,plans,output,process.argv.includes('--low'))
}
