#!/usr/bin/env bun
/** 独立检查码头板面、引桥、砌石护岸和中坝江滩道路。用行车画面同款网格和轮迹求交器。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {BufferGeometry,Float32BufferAttribute,Group,Mesh} from 'three'
import {WheelContact} from '../src/world/road-contact'
import {roadPose} from '../src/world/road-flow'
import {ON_BRIDGE,streetTerrain,expandRoadBanks} from '../src/world/road-plan'
import {buildStreets,edgeAt,type Road} from '../src/world/roads'
import type {GeoTile} from '../src/world/street-projection'
import {Materials,release} from '../src/world/primitives'
import {cacheStreets,quaySurface,streetScene} from './geo/road_surface/rendered'

const api=process.env.METRO_DIR??'public/api'
const paving=process.env.METRO_PAVING??join(api,'paving')
const m=new Materials()

/** 复制到独立的查询索引。每个面都以游戏实际提交的单精度位置为准。 */
function heights(vertices:ArrayLike<number>,indices?:number[]){
  const group=new Group(),surface=new WheelContact()
  const geo=new BufferGeometry()
  geo.setAttribute('position',new Float32BufferAttribute(vertices,3))
  geo.setIndex(indices??Array.from({length:vertices.length/3},(_,i)=>i))
  const sheet=new Mesh(geo,m.flat)
  sheet.name='沿线实景路网'
  group.add(sheet)
  surface.add('单块实绘',group)
  geo.dispose()
  return surface
}

function foundations(tile:GeoTile){
  assert(tile.streetSites?.portalGround,'接岸处缺少护坡')
  const packed=expandRoadBanks(tile.streetSites.portalGround)
  const xyz=[]
  for(let i=0;i<packed.xyz.length;i+=6)xyz.push(packed.xyz[i]*.001,packed.xyz[i+1]*.001,packed.xyz[i+2]*.001)
  const {positions,indices}=streetTerrain(tile)
  return [heights(positions,indices),heights(xyz,[...packed.soil,...packed.walls])]
}

function roadSurface(roads:Road[],tile:GeoTile,low:boolean){
  const group=new Group(),surface=new WheelContact()
  cacheStreets(m,roads)
  buildStreets(group,m,tile,roads,low,false,true)
  surface.add('单独加载道路归属块',group)
  for(const node of group.children)if(node instanceof Mesh && node.name==='沿线实景路网')node.geometry.dispose()
  release(group)
  return surface
}

function samples(start:number,end:number,spacing:number){
  const steps=Math.ceil((end-start)/spacing)
  return Array.from({length:steps+1},(_,i)=>start+(end-start)*i/steps)
}

function deck(roads:Road[],tiles:Record<string,GeoTile>,low:boolean){
  const key='26086-13559',tile=tiles[key]
  const plate=quaySurface(m,tile,low)
  assert(plate && plate.length===49*9,'寸滩港缺少高桩承台或引桥')
  const slab=heights(plate)
  const [ground,bank]=foundations(tile)
  const road=roadSurface(roads,tile,low)
  let above=Infinity,depth=0,probes=0,abutment=0
  for(const [row,first] of [[837,0],[838,137]]){
    const piece=roads[row]
    assert.equal(piece.street?.quayStart,first)
    const last=piece.points.length/5-1
    const owners=Object.entries(tiles).flatMap(([label,block])=>
      (block.ways??[]).filter(part=>part[0]===row && part[2]>first).map(part=>[label,...part]))
    assert.deepEqual(owners,[[key,row,first,last]],'码头铺装应随承台一起装卸')
    const start=edgeAt(piece,first).distance,end=edgeAt(piece,last).distance
    for(const s of samples(start,end,.20)){
      for(const lateral of [-1.96,-.79,0,.79,1.96]){
        const {x,y,z}=roadPose(piece,s,lateral)
        const height=road.height(x,z,y)
        const where=[row,s.toFixed(2),lateral].join(' / ')
        assert(height!==undefined,'独立加载承台时路面缺失 '+where)
        const deck=slab.height(x,z,height)
        if(deck===undefined){
          assert(row===838 && s-start<1.8,'道路伸出了码头边界 '+where)
          const base=Math.max(ground.height(x,z,height)??-Infinity,bank.height(x,z,height)??-Infinity)
          const side=1.65-(1.65-.49)*(s-start)/(edgeAt(piece,first+1).distance-start)
          assert(height>base && height-base<side,'接岸口没有接到实地 '+where)
          abutment++
        }else{
          const gap=height-deck
          assert(gap>.035 && gap<.93,'路面埋进承台或离开支承 '+where+' '+gap)
          above=Math.min(above,gap)
          depth=Math.max(depth,gap)
        }
        probes++
      }
    }
  }
  assert(above<.17 && depth>.25 && abutment>0)
  return {low,probes,abutment,minimum:+above.toFixed(6),maximum:+depth.toFixed(6)}
}

function shore(roads:Road[],tiles:Record<string,GeoTile>,low:boolean){
  const tile=tiles['26073-13562']
  const road=roadSurface(roads,tile,low)
  const [ground,bank]=foundations(tile)
  const support=expandRoadBanks(tile.streetSites!.portalGround!)
  const vertices=support.xyz
  const bases=new Set<number>()
  for(const i of support.walls){
    const x=vertices[6*i]*.001,y=vertices[6*i+1]*.001,z=vertices[6*i+2]*.001
    if(x>-13090 && x< -12970 && z>-1902 && z< -1827 && y<169.23-.5)bases.add(i)
  }
  assert(bases.size>80,'护岸坡脚没有伸入水下')
  let probes=0,contact=0,depth=0
  for(const [row,from,to] of [[190,0,49.71],[186,-9,10]]){
    const piece=roads[row]
    const center=row===186?edgeAt(piece,30).distance:0
    for(const s of samples(center+from,center+to,.125)){
      const offsets=row===186?[-1.88,-1.68]:s<3?[-1.2,0,1.2]:[-1.78,-.79,0,.79,1.78]
      for(const offset of offsets){
        const {x,y,z}=roadPose(piece,s,offset)
        const lane=road.height(x,z,y)
        const where=[row,s.toFixed(2),offset].join(' / ')
        assert(lane!==undefined,'护岸上缺少铺装 '+where)
        const soil=ground.height(x,z,lane),stone=bank.height(x,z,lane)
        const base=Math.max(soil??-Infinity,stone??-Infinity)
        assert(lane>base && lane-base<1.92,'护岸与路缘未衔接 '+where+' '+[lane,base])
        if(soil===undefined)contact++
        depth=Math.max(depth,lane-base)
        probes++
      }
    }
  }
  assert(contact>1000,'岸线投影不符')
  return {low,probes,contact,submerged:bases.size,maximum:+depth.toFixed(6)}
}

function approaches(id:string,roads:Road[],tiles:Record<string,GeoTile>,low:boolean){
  const [span,north,south]=id==='cq6'?[2866,1271,1272]:[796,1320,1326]
  const bridge=roads[span]
  assert(bridge.bridge && bridge.waterBridge && bridge.waterBridge.supports.length===2)
  const road=roadSurface(roads,tiles['26084-13563'],low)
  let probes=0
  for(const [row,tail] of [[north,0],[south,1]]){
    const piece=roads[row]
    const end=tail?piece.points.length/5-1:0
    assert(piece.street!.flags[tail?end-1:0]&ON_BRIDGE,'桥头路段应保持架空')
    const joint=edgeAt(piece,end)
    const opposite=edgeAt(bridge,tail?0:bridge.points.length/5-1)
    assert(Math.hypot(joint.x-opposite.x,joint.z-opposite.z)<.03 && Math.abs(joint.y-opposite.y)<.02)
    for(const d of samples(0,3.8,.10)){
      for(const offset of [-1.85,-.79,0,.79,1.85]){
        const {x,y,z}=roadPose(piece,tail?joint.distance-d:d,offset)
        assert(road.height(x,z,y)!==undefined,id+' 江滩便桥缺少接岸铺装')
        probes++
      }
    }
  }
  return {low,probes,span,posts:bridge.waterBridge.supports.length}
}

function islandRoad(roads:Road[],tiles:Record<string,GeoTile>,low:boolean){
  const piece=roads[1102]
  assert(!piece.bridge && !piece.retired && piece.width===4)
  const blocks=['26081-13570','26080-13570'].map(key=>{
    const tile=tiles[key]
    const [ground,stone]=foundations(tile)
    return {road:roadSurface(roads,tile,low),ground,stone}
  })
  const level=169.23
  let probes=0,wet=0,submerged=0,minimum=Infinity,maximum=0
  for(const s of samples(570,840,.125)){
    for(const offset of [-1.83,-.79,0,.79,1.83]){
      const {x,y,z}=roadPose(piece,s,offset)
      const where='雅巴洞服务路 '+s+' / '+offset
      const height=(source:'road'|'ground'|'stone')=>Math.max(...blocks.map(block=>
        block[source].height(x,z,y)??-Infinity))
      const lane=height('road')
      assert(Number.isFinite(lane),where+' 缺少连续铺装')
      const ground=height('ground')
      const soil=height('stone')
      if(!Number.isFinite(ground)){
        assert(Number.isFinite(soil),where+' 涉水段缺失坡肩')
        minimum=Math.min(minimum,lane-level)
        wet++
      }
      const gap=lane-Math.max(ground,soil)
      assert(gap>.02 && gap<1.92,where+' 沥青与路床不相接 '+gap)
      maximum=Math.max(maximum,gap)
      probes++
    }
    if(s>=640 && s<=768){
      for(const side of [-1,1]){
        const {x,z}=roadPose(piece,s,side*5.45)
        const foot=Math.max(...blocks.map(block=>block.stone.height(x,z,level)??-Infinity))
        assert(Number.isFinite(foot) && foot<level-.32,'中坝弯道坡脚未没入水下 '+s+' / '+side)
        submerged++
      }
    }
  }
  assert(wet>5000 && minimum>1 && submerged>2000)
  return {low,probes,wet,submerged,minimum:+minimum.toFixed(5),maximum:+maximum.toFixed(5)}
}

const result=[]
const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
assert(!selected.length || !process.argv.includes('--report'))
for(const id of ['cq4','cq1','cq6','cqloop']){
  if(selected.length && !selected.includes(id))continue
  const {roads,tiles}=await streetScene(id,join(api,'scenes'),paving)
  for(const low of [false,true]){
    const record=id==='cq4'?deck(roads,tiles,low):id==='cq1'?shore(roads,tiles,low):approaches(id,roads,tiles,low)
    result.push({id,...record})
    if(id==='cqloop')result.push({id,way:1198300368,...islandRoad(roads,tiles,low)})
  }
}
m.dispose()
assert(result.length>0)
const summary={probes:result.reduce((sum,row)=>sum+row.probes,0),records:result}
if(process.argv.includes('--report'))await Bun.write('docs/road-network/quays.json',JSON.stringify(summary,null,2)+'\n')
console.log('码头、便道护岸和引桥',JSON.stringify(summary))
