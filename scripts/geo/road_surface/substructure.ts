#!/usr/bin/env bun
/** 用实际两次行车的梁墩、盖梁、填方路堤和洞口护坡复核公路净空。 */
import {join,resolve} from 'node:path'
import {meshWriter} from './mesh-writer'
import {gunzipSync} from 'node:zlib'
import {Group,InstancedMesh,Mesh} from 'three'
import {Train} from '../../../src/game/train'
import {fullTrip,lines} from '../../../src/game/network'
import {Batch,Materials,release} from '../../../src/world/primitives'
import {BLOCK,buildPiers} from '../../../src/world/infrastructure'
import {RoadSpace} from '../../../src/world/viaduct'
import {Track} from '../../../src/world/track'
import {tramPiers} from '../../../src/world/tram-bridge'
import {streetScene} from './rendered'

export async function railStructures(id:string,source:string,plans:string,dir:string){
  const {roads,tiles}=plans?await streetScene(id,source,plans):
    JSON.parse(gunzipSync(await Bun.file(join(source,id+'.gz')).bytes()).toString())
  const out=await meshWriter(join(dir,id+'.substructure'))
  const materials=new Materials()
  for(const name of ['railway-earthworks','grove-deciduous','grove-shrub']){
    materials.textures.set(name,materials.flat)
  }
  let members=0,faces=0
  for(const direction of [1,-1]){
    const trip=fullTrip(id)
    if(direction<0)[trip.from,trip.to]=[trip.to,trip.from]
    const track=new Track(new Train('T01',trip))
    const space=new RoadSpace(roads,tiles,undefined,track)
    const first=Number.isFinite(track.railStart)?track.railStart:-track.trainLength-40
    const last=Number.isFinite(track.railEnd)?track.railEnd:track.length+40
    for(let start=Math.floor(first/BLOCK)*BLOCK;start<last;start+=BLOCK){
      const group=new Group()
      if(track.line.kind!=='tram')buildPiers(group,materials,track,start,space)
      else if(id==='dl202'){
        const deck=new Batch(materials)
        tramPiers(deck,track,start,BLOCK)
        deck.finish(group)
      }
      const block=Math.round(start/BLOCK)+20+(direction<0?100000:0)
      group.traverse(mesh=>{
        if(mesh instanceof InstancedMesh){
          const kind=mesh.geometry===materials.box?2:mesh.geometry===materials.cylinder?3:mesh.geometry===materials.pipe?4:0
          if(!kind)return
          out.write(new Uint32Array([kind,block,mesh.count,0]))
          out.write(mesh.instanceMatrix.array.subarray(0,mesh.count*16))
          members+=mesh.count
          return
        }
        if(!(mesh instanceof Mesh) || !mesh.geometry.index)return
        if(mesh.name!=='铁路填方路堤和挡墙' && mesh.name!=='洞口覆土和路堑护坡')return
        const positions=mesh.geometry.getAttribute('position').array
        const index=mesh.geometry.index.array
        out.write(new Uint32Array([0,block,positions.length/3,index.length/3]))
        out.write(positions)
        out.write(Uint32Array.from(index))
        faces+=index.length/3
      })
      release(group)
    }
  }
  await out.end()
  materials.dispose()
  console.log(id,members,'块结构件',faces,'个路堤面')
}

if(import.meta.main){
  const source=resolve(process.env.METRO_DIR??'public/api','scenes')
  const plans=process.argv[2]==='--base'?'':resolve(process.argv[2])
  const dir=resolve(process.argv[3])
  const selected=process.argv.slice(4)
  for(const line of lines){
    if(selected.length && !selected.includes(line.id))continue
    if(line.stations.every(s=>s.type==='tunnel'))continue
    await railStructures(line.id,source,plans,dir)
  }
}
