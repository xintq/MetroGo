#!/usr/bin/env bun
/** 直接读取同一次导出的路面，筛选可能进入车辆净空的站房、轨道、挡墙和洞门。
 * 坐标仍为 Three.js 实例矩阵。member-checks.ts 按实际断面计算相交面积和净高。 */
import {join,resolve} from 'node:path'
import {Group,InstancedMesh,Matrix4,Texture,Vector3} from 'three'
import {fullTrip,lines} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {Materials} from '../../../src/world/primitives'
import {BLOCK,buildRightOfWay,disposeRightOfWay} from '../../../src/world/infrastructure'
import {StationStructure} from '../../../src/world/station'
import {pavementFaces} from './street-faces'
import {meshWriter} from './mesh-writer'

const cellSize=9
type Cell={low:number;high:number}

async function pavementIndex(file:string){
  const cells=new Map<number,Cell>()
  let faces=0
  for(const {points:xyz,indices} of await pavementFaces(file)){
    faces+=indices.length/3
    for(let i=0;i<indices.length;i+=3){
      const a=3*indices[i],b=3*indices[i+1],c=3*indices[i+2]
      const x0=Math.floor(Math.min(xyz[a],xyz[b],xyz[c])/cellSize)
      const x1=Math.floor(Math.max(xyz[a],xyz[b],xyz[c])/cellSize)
      const z0=Math.floor(Math.min(xyz[a+2],xyz[b+2],xyz[c+2])/cellSize)
      const z1=Math.floor(Math.max(xyz[a+2],xyz[b+2],xyz[c+2])/cellSize)
      const low=Math.min(xyz[a+1],xyz[b+1],xyz[c+1])-.01
      const high=Math.max(xyz[a+1],xyz[b+1],xyz[c+1])+4.25
      for(let x=x0;x<=x1;x++)for(let z=z0;z<=z1;z++){
        const key=x*100000+z
        const prior=cells.get(key)
        if(!prior)cells.set(key,{low,high})
        else{
          prior.low=Math.min(low,prior.low)
          prior.high=Math.max(high,prior.high)
        }
      }
    }
  }
  return {cells,faces}
}

function nearPavement(cells:Map<number,Cell>,transform:Matrix4){
  const v=transform.elements
  const dx=.026+.5*(Math.abs(v[0])+Math.abs(v[4])+Math.abs(v[8]))
  const dy=.026+.5*(Math.abs(v[1])+Math.abs(v[5])+Math.abs(v[9]))
  const dz=.026+.5*(Math.abs(v[2])+Math.abs(v[6])+Math.abs(v[10]))
  const lowX=Math.floor((v[12]-dx)/cellSize),highX=Math.floor((v[12]+dx)/cellSize)
  const lowZ=Math.floor((v[14]-dz)/cellSize),highZ=Math.floor((v[14]+dz)/cellSize)
  for(let x=lowX;x<=highX;x++)for(let z=lowZ;z<=highZ;z++){
    const item=cells.get(x*100000+z)
    if(item && v[13]+dy>=item.low && v[13]-dy<=item.high)return true
  }
  return false
}

type Part={at:number;reverse:boolean;station?:string;start?:number}

/** 正反方向都检查到洞内可见室外路网的距离。连续深埋区间的外景组不参加绘制。 */
function nearOpenAir(track:Track,start:number){
  for(let d=start+2;d<start+BLOCK;d+=4){
    if(d<track.railStart || d>track.railEnd)continue
    if(track.environment(d)!=='tunnel' || track.environment(d,true)!=='tunnel')return true
  }
  return track.daylight(start)>0 || track.daylight(start+BLOCK)>0
}

async function inspect(id:string,output:string){
  const {cells,faces}=await pavementIndex(join(output,id+'.rendered'))
  const materials=new Materials()
  const blank=new Texture()
  materials.image=()=>blank
  materials.surface=()=>materials.lit
  const out=await meshWriter(join(output,id+'.members'))
  const catalog:Part[]=[]
  const local=new Matrix4()
  const buffer=new Float32Array(16*4096)
  let quantity=0,near=0,sections=0,sites=0
  function extract(group:Group,label:Part){
    group.updateMatrixWorld(true)
    const source=catalog.push(label)-1
    group.traverse(mesh=>{
      if(!(mesh instanceof InstancedMesh) || mesh.geometry===materials.plane)return
      const geometry=mesh.geometry
      const kind=geometry===materials.cylinder?3:geometry===materials.pipe?4:2
      let bounds:Matrix4|undefined
      if(kind===2 && geometry!==materials.box){
        // 非标准拱肩和站房端墙按自己的局部包围盒检查，不将其当作一米方块。
        geometry.computeBoundingBox()
        const size=geometry.boundingBox!.getSize(new Vector3())
        const center=geometry.boundingBox!.getCenter(new Vector3())
        bounds=new Matrix4().makeScale(size.x,size.y,size.z).setPosition(center)
      }
      let length=0
      function flush(){
        if(!length)return
        out.write(new Uint32Array([kind,source,length,0]))
        out.write(buffer.slice(0,16*length))
        length=0
      }
      quantity+=mesh.count
      for(let i=0;i<mesh.count;i++){
        mesh.getMatrixAt(i,local)
        local.premultiply(mesh.matrixWorld)
        if(bounds)local.multiply(bounds)
        if(!nearPavement(cells,local))continue
        local.toArray(buffer,16*length)
        near++
        if(++length===4096)flush()
      }
      flush()
    })
    const lining=group.userData.lining
    if(lining){
      const vertices=lining.getAttribute('position').array
      const indices=lining.index.array
      out.write(new Uint32Array([1,source,vertices.length/3,indices.length/3]))
      out.write(vertices)
      out.write(Uint32Array.from(indices))
    }
  }
  for(const reverse of [false,true]){
    const trip=fullTrip(id)
    if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
    const track=new Track(new Train('T01',trip))
    for(const stop of track.stops){
      if(stop.type==='tunnel')continue
      const station=new StationStructure(materials,track,stop)
      const parent=new Group()
      station.attach(parent)
      extract(parent,{station:stop.name,at:stop.at,reverse})
      sites++
      station.dispose()
    }
    const first=Number.isFinite(track.railStart)?track.railStart:-track.trainLength-40
    const last=Number.isFinite(track.railEnd)?track.railEnd:track.length+40
    for(let start=Math.floor(first/BLOCK)*BLOCK;start<last;start+=BLOCK){
      if(!nearOpenAir(track,start))continue
      const group=buildRightOfWay(materials,track,start,true)
      extract(group,{start,at:track.chainage(start),reverse})
      disposeRightOfWay(group)
      sections++
    }
  }
  await out.end()
  const stats={id,sites,sections,faces,quantity,near}
  await Bun.write(join(output,id+'.members.json'),JSON.stringify({stats,catalog}))
  console.log(id,sites,'个站区',sections,'段轨道',quantity,'件结构',near,'件需精查')
  blank.dispose()
  materials.dispose()
}

if(import.meta.main){
  const output=resolve(process.argv[2])
  const selected=process.argv.slice(3)
  for(const line of lines){
    if(selected.length && !selected.includes(line.id))continue
    if(line.stations.every(s=>s.type==='tunnel') || line.kind==='tram')continue
    await inspect(line.id,output)
  }
}
