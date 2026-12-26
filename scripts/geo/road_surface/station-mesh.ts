#!/usr/bin/env bun
/** 直接读取鸟瞰图实际绘制的路网。高架、匝道和路堤按相同的坐标系进行交点计算。 */
import {stationRoads,type RoadSurface} from '../../../src/world/station-roads'
import {overground,stationForLine,stationAltitude,stationViaduct,returnRows,stationBridge,type SurfaceSite} from '../../../src/world/overground'
import {terrainHeight} from '../../../src/world/street-projection'
import {streetTerrain} from '../../../src/world/road-plan'
import {Group,InstancedMesh,Matrix4,Mesh} from 'three'
import {edgeAt,buildPlazaStreets} from '../../../src/world/roads'
import {Batch,Materials,release} from '../../../src/world/primitives'
import {stationEntry} from '../../../src/world/station-entry'
import {buildRoofCourts} from '../../../src/world/roof-courts'
import {buildSlopeWalls} from '../../../src/world/slope-wall'
import {streetFootprints} from './footprints'
import {stationCanopies} from './station-canopy'

interface MeshOptions {
  dense?:boolean
  models?:boolean
  railwork?:boolean
  plots?:boolean
  canopies?:string
}

export function stationMesh(site:SurfaceSite,options:MeshOptions={}) {
  const {tiles,rail,connections}=site
  // 路床补齐前预先细分。即便某个单元还没有高程偏移，也要约束下一次写入后
  // 才会出现的内插点。地表和道路在正式校验时均使用实际发布的稀疏网格。
  if(options.dense){
    const divisions=Object.values(tiles).find(t=>t.slopes)?.slopes?.divisions??8
    const zeros=new Array<number>((divisions+1)**2).fill(0)
    for(const tile of Object.values(tiles)){
      const slope=tile.slopes??={divisions,cells:{}}
      for(let i=0;i<64*64;i++)slope.cells[i]??=zeros
    }
  }
  const surface:RoadSurface={xyz:[],uv:[],lanes:[],indices:[]}
  const {ranges}=stationRoads(tiles,surface)
  const tracks=[]
  if(rail){
    for(const branch of [rail,...connections??[]]){
      const rows=stationViaduct(branch,tiles)
      const hall=stationAltitude(branch,rows,tiles)
      const bridges=hall.tram?rows.slice(1).map((p,i)=>stationBridge(branch,(p[3]+rows[i][3])*.5)):undefined
      tracks.push({line:branch.line,hall,lift:hall.lift,rows,other:returnRows(branch,rows),bridges})
    }
  }
  const decks=[]
  for(const tile of Object.values(tiles)){
    for(const road of tile.stationDecks??[]){
      const points=[]
      for(let i=0;i<road.points.length/5;i++){
        const section=edgeAt(road,i)
        for(const sign of [-1,1]){
          points.push(section.x+sign*section.rightX*section.half,section.y,section.z+sign*section.rightZ*section.half)
        }
      }
      decks.push({name:road.name,points,way:road.overpass?.way})
    }
  }
  const {xyz,indices,lanes}=surface
  const groups=ranges.map(({vertex,face,vertices,faces})=>{
    const coords=xyz.slice(vertex*3,(vertex+vertices)*3)
    const ground=[]
    for(let i=0;i<coords.length;i+=3)ground.push(terrainHeight(tiles,coords[i],coords[i+2]))
    const triangles=indices.slice(face*3,(face+faces)*3).map(i=>i-vertex)
    const classes=Array.from({length:faces},(_,i)=>lanes[indices[(face+i)*3]*4+2])
    return {coords,triangles,ground,classes}
  })
  const members:number[][]=[]
  const railwork:number[][]=[]
  const streetside:number[][]=[]
  const boundaries:{name:string;coords:number[];triangles:number[]}[]=[]
  const tramPlates:{name:string;coords:number[];triangles:number[];classes?:number[]}[]=[]
  const ramps:{coords:number[];triangles:number[]}[]=[]
  const sides:{coords:number[];triangles:number[]}[]=[]
  if(options.models){
    const materials=new Materials()
    for(const name of ['asphalt','station-asphalt','李子坝外墙','坡道毛石护面0'])materials.textures.set(name,materials.flat)
    const root=new Group()
    buildPlazaStreets(root,materials,tiles,false)
    root.updateMatrixWorld(true)
    const matrix=new Matrix4()
    function collect(object:InstancedMesh,output:number[][]){
      const shape=object.geometry
      const kind=shape===materials.box?2:shape===materials.cylinder?3:shape===materials.pipe?4:0
      if(!kind)return
      for(let i=0;i<object.count;i++){
        object.getMatrixAt(i,matrix)
        matrix.premultiply(object.matrixWorld)
        output.push([kind,...matrix.elements])
      }
    }
    root.traverse(object=>{
      if(object instanceof Mesh && !(object instanceof InstancedMesh)){
        const {geometry}=object
        const pavement=object.name==='沿线实景路网'
        if(!pavement || object.parent?.name==='站区公路洞门'){
          const coords=Array.from(geometry.getAttribute('position').array) as number[]
          const triangles=Array.from(geometry.getIndex()!.array) as number[]
          const collection=pavement?ramps:sides
          collection.push({coords,triangles})
        }
      }
      if(!(object instanceof InstancedMesh))return
      collect(object,members)
    })
    release(root)
    if(options.railwork){
      const surroundings=new Group()
      const canopy=new Batch(materials)
      for(const entry of site.streetEntries??[])if(entry)stationEntry(canopy,0x307498,entry)
      canopy.finish(surroundings)
      for(const tile of Object.values(tiles)){
        if(tile.courts)buildRoofCourts(surroundings,materials,tile.courts,false,false,tile.stationDecks)
        if(tile.slopeWalls)buildSlopeWalls(surroundings,materials,tile.slopeWalls,false,false)
      }
      surroundings.updateMatrixWorld(true)
      surroundings.traverse(object=>{
        if(object instanceof InstancedMesh)collect(object,streetside)
        else if(object instanceof Mesh){
          const {name,geometry}=object
          const coords=Array.from(geometry.getAttribute('position').array) as number[]
          const triangles=Array.from(geometry.getIndex()!.array) as number[]
          boundaries.push({name,coords,triangles})
        }
      })
      release(surroundings)
    }
    if(rail && options.railwork){
      for(const arm of [rail,...connections??[]]){
        const current=stationForLine(site,arm.line)
        const model=new Group()
        overground(materials,current.rail!,current.tiles,model)
        model.updateMatrixWorld(true)
        model.traverse(object=>{
          if(object instanceof InstancedMesh){
            collect(object,railwork)
            return
          }
          // 兴工街可选两条线，两次鸟瞰共享轨道，检查一次完整的铺装。
          if(!(object instanceof Mesh) || object.parent?.name!=='站区电车' || arm!==rail)return
          const {geometry,name}=object
          const coords=Array.from(geometry.getAttribute('position').array) as number[]
          const triangles=Array.from(geometry.getIndex()!.array) as number[]
          const stripes=geometry.getAttribute('stripes')
          const classes=stripes?Array.from({length:triangles.length/3},(_,j)=>stripes.getZ(triangles[j*3])):undefined
          tramPlates.push({name,coords,triangles,classes})
        })
        release(model)
      }
    }
    materials.dispose()
  }
  const footprints=options.plots?streetFootprints(tiles):undefined
  const canopies=options.canopies===undefined?undefined:stationCanopies(tiles,options.canopies)
  return {groups,tracks,decks,members,ramps,sides,footprints,railwork,tramPlates,streetside,boundaries,canopies}
}

if(import.meta.main) {
  const site=JSON.parse(await Bun.stdin.text()) as SurfaceSite
  const {tiles}=site
  const terrainFile=process.argv.indexOf('--terrain')
  if(terrainFile>=0){
    const file=Bun.file(process.argv[terrainFile+1])
    if(await file.exists())throw Error('地形输出已存在')
    const output=file.writer()
    for(const tile of Object.values(tiles)){
      const terrain=streetTerrain(tile)
      output.write(new Uint32Array([terrain.positions.length/3,terrain.indices.length/3]))
      output.write(Float32Array.from(terrain.positions))
      output.write(Uint32Array.from(terrain.indices))
    }
    await output.end()
  }
  const gardens=process.argv.indexOf('--canopies')
  const mesh=stationMesh(site,{
    dense:process.argv.includes('--dense'),
    models:process.argv.includes('--models'),
    railwork:process.argv.includes('--railwork'),
    plots:process.argv.includes('--plots'),
    canopies:gardens<0?undefined:process.argv[gardens+1],
  })
  process.stdout.write(JSON.stringify(mesh))
}
