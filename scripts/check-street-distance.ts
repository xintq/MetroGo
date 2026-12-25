#!/usr/bin/env bun
/** 远景道路和行车铺装逐三角形比对。只比较实际传给显卡的单精度位置，三角面允许重排。 */
import {strict as assert} from 'node:assert'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {BufferGeometry,Group,InstancedMesh,Mesh} from 'three'
import {lines} from '../src/game/network'
import {Batch,Materials,release} from '../src/world/primitives'
import {distantGeometry} from '../src/world/distant-streets'
import {bridgeNeighbors,outerStreets,WHOLE_STREET_BLOCK} from '../src/world/street-stream'
import {at,buildStreets,streetSection,type Road} from '../src/world/roads'
import {ON_BRIDGE,STREET_GRID,REPLACED,LEFT_BANK,RIGHT_BANK,NO_LEFT,NO_RIGHT} from '../src/world/road-plan'
import {RAISED_DECK,NO_ROADSIDE_FENCE} from '../src/world/viaduct'
import type {GeoTile} from '../src/world/street-projection'
import {cacheStreets,streetScene} from './geo/road_surface/rendered'

const api=process.env.METRO_DIR??'public/api'
const paving=process.env.METRO_PAVING??join(api,'paving')
const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const walls=process.argv.find(s=>s.startsWith('--walls='))?.slice(8)
if(walls)mkdirSync(walls)
const records=[]
const m=new Materials()

function triangles(geo:BufferGeometry,bag:Map<string,number>,change:number){
  const vertices=geo.getAttribute('position').array
  const indices=geo.index!.array
  const count=geo.userData.surfaceIndices??indices.length
  assert(vertices instanceof Float32Array && count%3===0 && count<=indices.length)
  const bits=new Uint32Array(vertices.buffer,vertices.byteOffset,vertices.length)
  for(let i=0;i<count;i+=3){
    const a=3*indices[i],b=3*indices[i+1],c=3*indices[i+2]
    const key=bits[a]+'/'+bits[a+1]+'/'+bits[a+2]+'/'+bits[b]+'/'+bits[b+1]+'/'+bits[b+2]+
      '/'+bits[c]+'/'+bits[c+1]+'/'+bits[c+2]
    const n=(bag.get(key)??0)+change
    if(n===0)bag.delete(key)
    else bag.set(key,n)
  }
  return count/3
}

/** 逐个检查显卡收到的墙和梁底。上层匝道底板必须与路面逐点相对，距顶面恰好 900 毫米。 */
function checkStructure(geometry:BufferGeometry,tile:GeoTile,roads:Road[],label:string){
  const index=geometry.index!.array
  const xyz=geometry.getAttribute('position').array
  const finish=geometry.getAttribute('finish')
  assert(finish.normalized && finish.itemSize===2 && finish.array instanceof Uint8Array)
  const tone=finish.array
  let cursor=geometry.userData.surfaceIndices
  for(let i=0;i<cursor;i++){
    if(tone[2*index[i]]>150)assert.fail(label+' 车道出现挡墙材质')
  }
  for(let i=cursor;i<index.length;i++){
    if(tone[2*index[i]]<205)assert.fail(label+' 梁或边墙混入路面材质')
  }
  const sheet=tile.junctions
  let upperEdges=0,deepEdges=0,wallEdges=0,shortEdges=0
  if(sheet){
    const {faces,sides,points,soffit}=sheet
    const verify=(original:number,depth:number)=>{
      const id=index[cursor++]
      const source=7*original
      if(xyz[3*id]!==Math.fround(points[source]/STREET_GRID)
        || xyz[3*id+1]!==Math.fround(points[source+1]*.001-depth)
        || xyz[3*id+2]!==Math.fround(points[source+2]/STREET_GRID)
        || tone[2*id+1]!==255-((points[source+6]>>9)&255)){
        assert.fail(label+' 第 '+original+' 号路缘的横向、埋深或显隐权重不匹配')
      }
    }
    for(const face of soffit){
      for(let j=0;j<3;j++)verify(faces[face*3+j],.9)
    }
    for(let i=0;i<sides.length;i+=5){
      const a=sides[i],b=sides[i+1]
      const upper=!!(sides[i+4]&1)
      const deepest=Math.max(sides[i+2],sides[i+3])
      if(!upper && !deepest)continue
      if(!upper && deepest<78)shortEdges++
      if(upper){
        upperEdges++
        if(deepest>90)deepEdges++
      }
      wallEdges++
      const left=upper?.9:sides[i+2]*.01,right=upper?.9:sides[i+3]*.01
      verify(a,0)
      verify(b,0)
      verify(a,left)
      verify(a,left)
      verify(b,0)
      verify(b,right)
    }
  }
  let lane=sheet?.faces.length??0
  let sections=0,plain=0
  const checkEdge=(lanePoint:number,wallPoint:number,minimum:number,exact:boolean)=>{
    const top=index[lanePoint],side=index[wallPoint]
    const drop=xyz[3*top+1]-xyz[3*side+1]
    if(xyz[3*top]!==xyz[3*side] || xyz[3*top+2]!==xyz[3*side+2] || tone[2*top+1]!==tone[2*side+1]
      || drop<minimum-.0001 || (exact && drop>minimum+.0001)){
      assert.fail(label+' 第 '+lanePoint+' 个铺装索引和对应边墙的坐标、高差或渐隐不符')
    }
  }
  for(const [id,from,to] of tile.ways??[]){
    const road=roads[id]
    if(road.retired || !road.street)continue
    for(let i=from+1;i<=to;i++){
      const rule=road.street.flags[i-1]
      if(rule&REPLACED)continue
      const quay=road.street.quayStart!==undefined && i>road.street.quayStart
      const bridge=!quay && (road.bridge || !!(rule&ON_BRIDGE) || !!((road.points[i*5+4]|road.points[i*5-1])&RAISED_DECK))
      const bank=rule&(LEFT_BANK|RIGHT_BANK)
      if(!bridge && !quay && !bank && !road.banks?.[i])plain++
      for(let edge=0;edge<2;edge++){
        const depth=quay?.49:bridge?.9:Math.max(1.92,(road.banks?.[i]?.[edge]??0)*.01)
        const start=quay && i>1 && i-1===road.street.quayStart?1.65:depth
        const end=lane+(edge?5:2)
        checkEdge(lane+edge,cursor,0,true)
        checkEdge(end,cursor+1,0,true)
        checkEdge(lane+edge,cursor+2,start,quay||bridge)
        checkEdge(end,cursor+5,depth,quay||bridge)
        cursor+=6
      }
      if(bridge)cursor+=6
      if(!quay && !road.gates && !(road.points[i*5+4]&NO_ROADSIDE_FENCE)){
        if((bridge || bank&LEFT_BANK) && !(rule&NO_LEFT))cursor+=6
        if((bridge || bank&RIGHT_BANK) && !(rule&NO_RIGHT))cursor+=6
      }
      lane+=6
      sections++
    }
  }
  assert.equal(lane,geometry.userData.surfaceIndices,label+' 直段未完整复核')
  assert.equal(cursor,index.length,label+' 墙、梁底或护栏数量不符')
  return {soffits:sheet?.soffit.length??0,upperEdges,deepEdges,wallEdges,shortEdges,sections,plain}
}

function compare(tile:GeoTile,roads:Road[],label:string,order:number,writer?:Bun.FileSink){
  const group=new Group()
  const bag=new Map<string,number>()
  buildStreets(group,m,tile,roads,false,false,true)
  let near=0
  for(const node of group.children){
    if(!(node instanceof Mesh)||node instanceof InstancedMesh)continue
    if(node.name==='沿线实景路网')near+=triangles(node.geometry,bag,1)
    node.geometry.dispose()
  }
  release(group)
  group.clear()
  const supports=new Batch(m),bridges=new Batch(m)
  const geometry=distantGeometry(tile,roads,supports,bridges)
  const far=triangles(geometry,bag,-1)
  assert.equal(near,far,label+' 道路面总数改变')
  assert.equal(bag.size,0,label+' 两套铺装有不同顶点或重复面')
  const positions=geometry.getAttribute('position')
  assert(positions.count===geometry.getAttribute('finish').count)
  assert(positions.array.every(Number.isFinite) && geometry.index!.array.every(id=>id<positions.count))
  const details=geometry.index!.count/3-far
  const structure=checkStructure(geometry,tile,roads,label)
  if(writer && details){
    writer.write(new Uint32Array([1,order,positions.count,details]))
    writer.write(positions.array as Float32Array)
    writer.write(Uint32Array.from(geometry.index!.array.subarray(geometry.userData.surfaceIndices)))
  }
  geometry.dispose()
  supports.finish(group,false,false)
  bridges.finish(group,false,false)
  let instances=0
  for(const mesh of group.children)if(mesh instanceof InstancedMesh){
    assert(mesh.instanceMatrix.array.every(Number.isFinite))
    instances+=mesh.count
  }
  release(group)
  return {faces:near,details,instances,...structure}
}

/** 把接缝中心和两个路缘投影到远景地块。三点均须处于着色器的完全可见区域。 */
function checkFade(tile:GeoTile,mask:number,road:Road,joint:number,label:string){
  if(mask===WHOLE_STREET_BLOCK)return 0
  const c=tile.c
  const u=Math.hypot(c[2]-c[0],c[3]-c[1]),v=Math.hypot(c[4]-c[0],c[5]-c[1])
  const edge=streetSection(road,joint)
  for(const offset of [-edge.half,0,edge.half]){
    const [x,,z]=at(edge,offset)
    const dx=x-c[0],dz=z-c[1]
    const a=(dx*(c[2]-c[0])+dz*(c[3]-c[1]))/u
    const b=(dx*(c[4]-c[0])+dz*(c[5]-c[1]))/v
    const left=Math.max(0,a),right=Math.max(0,u-a),top=Math.max(0,b),bottom=Math.max(0,v-b)
    const gaps=[left,right,top,bottom,Math.hypot(left,top),Math.hypot(right,top),
      Math.hypot(left,bottom),Math.hypot(right,bottom)]
    assert(gaps.some((value,i)=>value<=102 && mask&(1<<i)),label+' 接缝在路缘处过早淡出')
  }
  return 3
}

function links(tiles:Record<string,GeoTile>,roads:Road[],line:string){
  const groups=bridgeNeighbors(tiles,roads)
  const parts=new Map<number,[string,number,number][]>()
  const visible=new Map<string,Map<string,number>>()
  for(const [key,tile] of Object.entries(tiles)){
    const outer=outerStreets(tiles,new Set([key]),groups)
    assert(!outer.has(key),line+' 重复显示近景道路')
    visible.set(key,outer)
    for(const [id,a,b] of tile.ways??[]){
      if(roads[id].retired)continue
      const rows=parts.get(id)??[]
      rows.push([key,a,b])
      parts.set(id,rows)
    }
  }
  let bridges=0,seams=0,crossings=0,longest=0,partial=0,quays=0,edgeSamples=0
  for(const [id,runs] of parts){
    const labels=new Set(runs.map(row=>row[0]))
    runs.sort((a,b)=>a[1]-b[1])
    const road=roads[id]
    if(labels.size<2)continue
    assert.equal(runs[0][1],0)
    assert.equal(runs.at(-1)![2],road.points.length/5-1)
    if(road.bridge){
      bridges++
      longest=Math.max(longest,labels.size)
      for(const key of labels)for(const other of labels){
        if(key===other)continue
        assert.equal(visible.get(key)!.get(other),WHOLE_STREET_BLOCK,[line,id,key,other].join(' ')+' 长桥未接通')
      }
    }
    for(let i=1;i<runs.length;i++){
      const [a,,last]=runs[i-1],[b,first]=runs[i]
      const label=[line,id,a,b,first].join(' ')
      assert.equal(last,first,label+' 接续里程不符')
      if(a===b)continue
      assert(visible.get(a)!.has(b) && visible.get(b)!.has(a),label+' 相邻地块未接上')
      const next=visible.get(a)!.get(b)!,prior=visible.get(b)!.get(a)!
      const raised=[first,first+1].some(i=>{
        const flags=road.points[5*i+4]|road.points[5*i-1]
        if((flags&RAISED_DECK) || (road.street!.flags[i-1]&ON_BRIDGE))return true
        return [road.overpass,road.waterBridge].some(span=>span &&
          road.points[5*i+3]*.01>span.from && road.points[5*i-2]*.01<span.to)
      })
      if(!road.bridge && raised)partial++
      if(road.street?.quayStart!==undefined)quays++
      if(raised || road.street?.quayStart!==undefined){
        assert(next===WHOLE_STREET_BLOCK && prior===WHOLE_STREET_BLOCK,label+' 局部高架或码头引道未联动')
      }
      edgeSamples+=checkFade(tiles[b],next,road,first,label)
      edgeSamples+=checkFade(tiles[a],prior,road,first,label)
      seams++
      if(road.bridge)crossings++
    }
  }
  return {bridges,seams,crossings,longest,partial,quays,edgeSamples}
}

for(const line of lines){
  if(selected.length && !selected.includes(line.id))continue
  if(line.stations.every(stop=>stop.type==='tunnel'))continue
  const {roads,tiles}=await streetScene(line.id,join(api,'scenes'),paving)
  cacheStreets(m,roads)
  const network=links(tiles,roads,line.id)
  const counts={faces:0,details:0,instances:0,soffits:0,upperEdges:0,deepEdges:0,wallEdges:0,
    shortEdges:0,sections:0,plain:0}
  const writer=walls?Bun.file(join(walls,line.id+'.rendered')).writer():undefined
  let order=0
  for(const [key,tile] of Object.entries(tiles)){
    const block=compare(tile,roads,line.id+' '+key,order++,writer)
    for(const key of Object.keys(counts) as (keyof typeof counts)[])counts[key]+=block[key]
  }
  await writer?.end()
  const record={id:line.id,tiles:Object.keys(tiles).length,...counts,...network}
  records.push(record)
  console.log(line.id,counts.faces,'片实铺',network.seams,'处地块边界',network.bridges,'座跨区桥面',counts.soffits,'片路口封底')
}
m.dispose()
const summary={lines:records.length,longest:Math.max(...records.map(row=>row.longest)),tiles:0,
  bridges:0,seams:0,crossings:0,partial:0,quays:0,edgeSamples:0,faces:0,details:0,instances:0,
  soffits:0,upperEdges:0,deepEdges:0,wallEdges:0,shortEdges:0,sections:0,plain:0}
for(const label of ['tiles','bridges','seams','crossings','partial','quays','edgeSamples','faces','details','instances',
  'soffits','upperEdges','deepEdges','wallEdges','shortEdges','sections','plain'] as const){
  summary[label]=records.reduce((n,row)=>n+row[label],0)
}
console.log('远近景逐面核对',JSON.stringify(summary))
if(process.argv.includes('--report')){
  assert(!selected.length && records.length===26)
  await Bun.write('docs/road-network/distance.json',JSON.stringify({...summary,records},null,2)+'\n')
}
