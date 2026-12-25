#!/usr/bin/env bun
/** 独立检查已发布的重庆植被层。按实际道路三角网的边和面核对树冠，另按两向轨道逐米取样。 */
import {strict as assert} from 'node:assert'
import {gunzipSync,gzipSync} from 'node:zlib'
import {copyFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {Group,Mesh} from 'three'
import {Train} from '../src/game/train'
import {fullTrip} from '../src/game/network'
import {Track} from '../src/world/track'
import {buildStreets,edgeAt,kerbArc,type Edge,type Road} from '../src/world/roads'
import {Materials,release} from '../src/world/primitives'
import type {StreetPlan} from '../src/world/road-plan'
import {streetScene,cacheStreets} from './geo/road_surface/rendered'
import {stationRoads,type RoadSurface} from '../src/world/station-roads'
import {groundAt,type GeoTile} from '../src/world/street-projection'
import {terracePlants} from '../src/world/terrace'
import {cityCrowns,cityTreeType,cityWoodHeight} from '../src/world/chongqing-trees'
import {cross,type GroundVertex,type Location} from '../src/world/terrain-grid'
import {Terrain} from './geo/chongqing/clearance'
import type PlantReport from '../docs/chongqing-vegetation.json'

type Kind='street'|'grove'|'forest'|'planted'
interface Crown extends Location {
  y:number;h:number;radius:number;source:string
  tile:string;kind?:Kind;index?:number
}
interface Region {tiles:Record<string,GeoTile>;roads?:Road[]}
type XYZ=Omit<GroundVertex,'index'>
type Patch=Pick<GeoTile,'cnBeds'|'cnExclude'|'cnPlants'>
const api=resolve(process.env.METRO_DIR??'public/api')
function read<T>(name:string):T{
  return JSON.parse(gunzipSync(readFileSync(join(api,name+'.gz'))).toString())
}

const gridSize=24
const code=(u:number,v:number)=>u*1_000_000+v
const cell=(meters:number)=>Math.floor(meters/gridSize)
function touching(p:Crown,a:Location,b:Location,c:Location){
  const u=cross(a,b,p),v=cross(b,c,p),w=cross(c,a,p)
  if((u>=0 && v>=0 && w>=0) || (u<=0 && v<=0 && w<=0))return true
  return onSegment(p,a,b) || onSegment(p,b,c) || onSegment(p,c,a)
}
function onSegment(p:Crown,a:Location,b:Location){
  const dx=b.x-a.x,dz=b.z-a.z
  const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.z-a.z)*dz)/(dx*dx+dz*dz || 1)))
  return (a.x+t*dx-p.x)**2+(a.z+t*dz-p.z)**2<=p.radius*p.radius
}
function side(edge:Edge,sign:number){
  return {x:edge.x+edge.rightX*edge.half*sign,y:edge.y,z:edge.z+edge.rightZ*edge.half*sign}
}

// 预览版的植被与对应统计必须从同一个工作目录读取。
const reportFile=process.env.METRO_VEGETATION??'docs/chongqing-vegetation.json'
const report=JSON.parse(readFileSync(reportFile,'utf8')) as typeof PlantReport
const selection=process.argv.slice(2)
function directory(flag:string){
  const index=selection.indexOf(flag)
  if(index<0)return
  const name=selection[index+1]
  assert(name && !name.startsWith('--'),flag+' 缺少目录')
  selection.splice(index,2)
  return resolve(name)
}
const paving=directory('--paving')
const setbacks=directory('--setbacks')
if(setbacks){
  assert(paving && setbacks!==paving,'需使用独立的候选路网')
  mkdirSync(setbacks)
}
const revised:Record<string,Crown[]>={}
const pending=new Set(selection)
const errors=new Map<Crown,string>()
let triangles=0,probes=0,instances=0,compared=0,added=0,beds=0
let slopeTrees=0,excludedOnCliffs=0
let trackMargin=Infinity,soilDelta=0
for(const row of [...report.scenes,...report.areas]){
  if(paving && !('id' in row))continue
  const id='id' in row?row.id:String(row.point)
  if(selection.length && !selection.includes(id))continue
  pending.delete(id)
  const data:Region=paving?await streetScene(id,join(api,'scenes'),paving)
    :read<Region>(('id' in row?'scenes/':'places/')+id)
  const ground=new Terrain(data.tiles)
  let checkRoots=false
  excludedOnCliffs+=Number('slope' in row.conflicts?row.conflicts.slope:0)
  const patches=read<Record<string,Patch>>('parks/'+id)
  const plants=new Map<number,Crown[]>()
  const beginning=instances
  let adjusted=0
  function plant(x:number,y:number,z:number,h:number,type:number,source:string,tile:string,kind?:Kind,index?:number){
    if(type!==3 && checkRoots){
      slopeTrees++
      assert(ground.treeSupport(x,y,z),id+' '+source+' 乔木处于陡直崖面 '+[x,z])
    }
    // 实际立体顶点的最大半径，包含最宽的随机变体和风动位移。
    const radius=cityCrowns[type].radius*1.07*h+.0055*Math.min(10,h)
    const p={x,y,z,h,radius,source,tile,kind,index}
    instances++
    for(let i=cell(x-radius);i<=cell(x+radius);i++)for(let j=cell(z-radius);j<=cell(z+radius);j++){
      const index=code(i,j)
      let group=plants.get(index)
      if(!group)plants.set(index,group=[])
      group.push(p)
    }
  }
  for(const [key,tile] of Object.entries(data.tiles)){
    checkRoots=!!tile.slopes
    const patch=patches[key]
    const removed=patch?.cnExclude??{}
    const street=new Set(removed.street),sparse=new Set(removed.grove),hidden=new Set(removed.forest)
    const avoid=paving?tile.streetSites?.trees:undefined
    for(const i of avoid?.street??[])street.add(i)
    for(const i of avoid?.grove??[])sparse.add(i)
    for(const i of avoid?.forest??[])hidden.add(i)
    for(const indices of Object.values(avoid??{}))adjusted+=indices.length
    for(const [i,[x,y,z,h]] of tile.t.entries()){
      if(!street.has(i))plant(x,y,z,h,cityTreeType(x,z,y,h,true),'行道树',key,'street',i)
    }
    const grove=tile.grove??[]
    for(let i=0;i<grove.length;i+=4){
      if(sparse.has(i/4))continue
      const x=grove[i]*.1,y=grove[i+1]*.1,z=grove[i+2]*.1,h=grove[i+3]*.1
      plant(x,y,z,h,cityTreeType(x,z,y,h,false),'站区林地',key,'grove',i/4)
    }
    if(tile.forest){
      const bytes=gunzipSync(readFileSync(join(api,'woodland',tile.forest+'.gz')))
      const words=new Uint16Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/2)
      const c=tile.c
      for(let i=0;i<words.length;i+=4){
        if(hidden.has(i/4))continue
        const u=words[i]/65535,v=words[i+1]/65535
        const x=c[0]+u*(c[2]-c[0])+v*(c[4]-c[0])
        const z=c[1]+u*(c[3]-c[1])+v*(c[5]-c[1])
        const y=words[i+2]*.1,h=cityWoodHeight(words[i+3])
        const type=(words[i+3]&3)===3?3:cityTreeType(x,z,y,h,false)
        plant(x,y,z,h,type,'沿途林地',key,'forest',i/4)
      }
    }
    for(const [i,[a,b,c,h,type]] of (patch?.cnPlants??[]).entries()){
      if(avoid?.planted?.includes(i))continue
      const x=a*.1,y=b*.01,z=c*.1
      const ground=groundAt(tile,x,z)
      assert(ground!==undefined)
      soilDelta=Math.max(soilDelta,Math.abs(y-ground))
      plant(x,y,z,h*.01,type,'补植',key,'planted',i)
      added++
    }
    for(const bed of patch?.cnBeds??[])for(const {x,y,z,h} of terracePlants(bed)){
      plant(x,y,z,h,3,'花台',key)
      beds++
    }
  }
  assert.equal(instances-beginning+adjusted,row.retained+row.added+row.bedShrubs)
  function triangle(a:XYZ,b:XYZ,c:XYZ){
    if(Math.abs(cross(a,b,c))<1e-8)return
    triangles++
    const floor=Math.min(a.y,b.y,c.y)-.905
    const right=cell(Math.max(a.x,b.x,c.x)),bottom=cell(Math.max(a.z,b.z,c.z))
    for(let u=cell(Math.min(a.x,b.x,c.x));u<=right;u++)for(let v=cell(Math.min(a.z,b.z,c.z));v<=bottom;v++){
      const block=plants.get(code(u,v))
      if(!block)continue
      for(const p of block){
        if(p.y+p.h<floor)continue
        compared++
        if(touching(p,a,b,c))errors.set(p,id+' 道路')
      }
    }
  }
  function cap(p:Edge,direction:number){
    let prev=kerbArc(p,p.half,direction,0)
    for(let i=1;i<=12;i++){
      const q=kerbArc(p,p.half,direction,i)
      triangle(p,{x:prev[0],y:prev[1],z:prev[2]},{x:q[0],y:q[1],z:q[2]})
      prev=q
    }
  }
  const surfaces=paving?[]:data.roads??Object.values(data.tiles).flatMap(tile=>tile.stationDecks??[])
  for(const road of surfaces){
    let a=edgeAt(road,0)
    const round=!road.bridge && road.rank<3
    if(round && road.points[4]&4)cap(a,-1)
    for(let i=1;i<road.points.length/5;i++){
      const b=edgeAt(road,i)
      triangle(side(a,-1),side(a,1),side(b,-1))
      triangle(side(b,-1),side(a,1),side(b,1))
      a=b
    }
    if(round && road.points.at(-1)!&4)cap(a,1)
  }
  if(data.roads){
    if(paving){
      // 加入路口、回车弧和真实桥面后的单精度网格。展平的原始道路另由默认模式核查。
      const m=new Materials()
      cacheStreets(m,data.roads)
      for(const tile of Object.values(data.tiles)){
        const group=new Group()
        buildStreets(group,m,tile,data.roads,false,false,true)
        for(const node of group.children){
          if(!(node instanceof Mesh) || node.name!=='沿线实景路网')continue
          const pos=node.geometry.getAttribute('position')
          const faces=node.geometry.getIndex()!
          const vertex=(j:number)=>{
            const i=faces.getX(j)
            return {x:pos.getX(i),y:pos.getY(i),z:pos.getZ(i)}
          }
          for(let j=0;j<faces.count;j+=3)triangle(vertex(j),vertex(j+1),vertex(j+2))
        }
        release(group)
      }
      m.dispose()
    }
    for(const reverse of [false,true]){
      const trip=fullTrip(id)
      if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
      const track=new Track(new Train('CQ0201',trip))
      for(let d=-Math.round(track.trainLength);d<=track.length;d++){
        for(const second of [false,true]){
          if(track.environment(d,second)==='tunnel')continue
          const frame=track.frame(d,second)
          probes++
          const center=code(cell(frame.x),cell(frame.z))
          for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++){
            const group=plants.get(center+code(a,b))
            if(!group)continue
            for(const tree of group){
              if(tree.y+tree.h<frame.y-2 || tree.y>frame.y+6.6)continue
              const margin=Math.hypot(tree.x-frame.x,tree.z-frame.z)-tree.radius-1.6
              trackMargin=Math.min(trackMargin,margin)
              if(margin<0)errors.set(tree,id+' 轨道')
            }
          }
        }
      }
    }
    if(setbacks && paving){
      const previous=join(paving,id+'.gz'),next=join(setbacks,id+'.gz')
      if(!errors.size)copyFileSync(previous,next)
      else{
        const layer=JSON.parse(gunzipSync(readFileSync(previous)).toString()) as StreetPlan
        const sites=layer.sites??={}
        revised[id]=[]
        for(const [tree,name] of errors){
          assert(name===id+' 道路' && tree.kind && tree.index!==undefined,'轨道或花台冲突需单独处理')
          const block=sites[tree.tile]??={}
          const excluded=block.trees??={}
          const list=excluded[tree.kind]??=[]
          assert(!list.includes(tree.index))
          list.push(tree.index)
          revised[id].push(tree)
        }
        writeFileSync(next,gzipSync(JSON.stringify(layer),{level:6}),{flag:'wx'})
        errors.clear()
      }
      console.log(id,'本次路侧树冠避让',revised[id]?.length??0)
    }else console.log(id,instances-beginning,'累计冲突',errors.size)
  }else{
    const road:RoadSurface={xyz:[],indices:[],uv:[],lanes:[]}
    stationRoads(data.tiles,road)
    const point=(k:number)=>({x:road.xyz[k*3],y:road.xyz[k*3+1],z:road.xyz[k*3+2]})
    for(let i=0;i<road.indices.length;i+=3)triangle(point(road.indices[i]),point(road.indices[i+1]),point(road.indices[i+2]))
  }
}
if(setbacks){
  writeFileSync(join(setbacks,'../street-canopies.json'),JSON.stringify(revised,null,2)+'\n',{flag:'wx'})
}
if(errors.size)for(const [tree,name] of [...errors.entries()].slice(0,9))console.log(name,JSON.stringify(tree))
console.log(JSON.stringify({instances,added,beds,slopeTrees,excludedOnCliffs,triangles,compared,probes,trackMargin,soilDelta,conflicts:errors.size}))
assert.equal(pending.size,0,'未识别的线路或站区编号 '+[...pending].join('、'))
assert(instances>0 && triangles>0,'没有读取到可检查的植被和路面')
assert(soilDelta<=.00501)
assert.equal(errors.size,0)
