#!/usr/bin/env bun
/** 立交补梁和选墩。只根据已确认的桥路投影建立局部支撑，不向平交道口添加桥。 */
import {strict as assert} from 'node:assert'
import {Group,InstancedMesh,Matrix4,Vector3} from 'three'
import {Batch,Materials,release} from '../../src/world/primitives'
import {readFileSync,writeFileSync} from 'node:fs'
import {fullTrip,lines} from '../../src/game/network'
import {Train} from '../../src/game/train'
import {Track,trackStructure} from '../../src/world/track'
import {type Road,edgeAt} from '../../src/world/roads'
import {roadPose} from '../../src/world/road-flow'
import {NO_ROAD_PIER} from '../../src/world/viaduct'
import {crossings,roadLevels} from './road-crossings'
import {crossingScene,CrossingSpace} from './crossing-space'
import {roadBoxGirder,type BridgeDeck} from '../../src/world/road-overpasses'

const precision=(n:number)=>Math.round(n*100)/100
const output:Record<string,Record<string,BridgeDeck>>={}
const report=[]
const materials=new Materials()

/** 只统计负责该路段的地块实际会绘制的柱体，检查脚下、沿柱及横梁净空。 */
function inspectDeck(scene:ReturnType<typeof crossingScene>,space:CrossingSpace,index:number,deck:BridgeDeck){
  const road=scene.roads[index]
  const batch=new Batch(materials)
  for(const tile of Object.values(scene.tiles)){
    for(const [key,from,to] of tile.ways??[]){
      if(key!==index)continue
      for(let i=from+1;i<=to;i++){
        const a=edgeAt(road,i-1),b=edgeAt(road,i)
        if(b.distance>deck.from && a.distance<deck.to)roadBoxGirder(batch,road,deck,a,b,false)
      }
    }
  }
  const group=new Group()
  batch.finish(group)
  let supports=0
  for(const mesh of group.children){
    if(!(mesh instanceof InstancedMesh) || mesh.geometry!==materials.cylinder)continue
    for(let i=0;i<mesh.count;i++){
      const matrix=new Matrix4()
      mesh.getMatrixAt(i,matrix)
      const size=new Vector3().setFromMatrixScale(matrix)
      if(size.y<1.38)continue
      const center=new Vector3().setFromMatrixPosition(matrix)
      const footprint=space.ground.ground(center.x,center.z)
      const foot=center.y-size.y*.5
      const label=[index,deck.way,center.x,center.z].join(' ')
      assert(footprint && footprint.y>foot+.41,label+' 桥柱脚悬空')
      const hits=space.obstacles(center.x,center.z,size.x*.5,footprint.y+.05,center.y+size.y*.5,index)
      assert(!hits.size,label+' 桥柱冲突 '+[...hits])
      supports++
    }
  }
  release(group)
  assert.equal(supports,deck.piers.length+2*(deck.portals?.length??0),'缺少柱位 '+index+' '+deck.way)
  return supports
}

function location(road:Road,frame:{x:number;z:number}){
  let at=0,best=Infinity
  let a=edgeAt(road,0)
  for(let i=1;i<road.points.length/5;i++){
    const b=edgeAt(road,i)
    const dx=b.x-a.x,dz=b.z-a.z
    const t=Math.max(0,Math.min(1,((frame.x-a.x)*dx+(frame.z-a.z)*dz)/Math.max(.001,dx*dx+dz*dz)))
    const distance=Math.hypot(frame.x-a.x-t*dx,frame.z-a.z-t*dz)
    if(distance<best){
      best=distance
      at=precision(a.distance+(b.distance-a.distance)*t)
    }
    a=b
  }
  assert(best<3.5)
  return at
}

function existingPiers(road:Road,space:CrossingSpace){
  const result=road.waterBridge?.supports.map(([meters])=>meters)??[]
  let a=edgeAt(road,0)
  for(let i=1;i<road.points.length/5;i++){
    const b=edgeAt(road,i)
    const ignore=road.points[5*i+4]&NO_ROAD_PIER
    if(!ignore && Math.floor(a.distance/26)!==Math.floor(b.distance/26)){
      const floor=space.ground.ground(b.x,b.z)?.y
      if(floor!==undefined && floor<b.y-1.26)result.push(b.distance)
    }
    a=b
  }
  return result.sort((a,b)=>a-b)
}

interface Candidate {
  at:number
  offset:number
  grade:number
  cost:number
  via:number
}

function findSupport(space:CrossingSpace,road:Road,index:number,at:number){
  if(road.waterBridge && at>=road.waterBridge.from-4 && at<=road.waterBridge.to+4)return
  const search=Math.min(3.2,road.width*.5+.35)
  const offsets=[0]
  for(let x=.8;x<=search;x+=.8)offsets.push(-x,x)
  for(const offset of offsets){
    const p=roadPose(road,at,offset)
    const base=space.ground.ground(p.x,p.z)?.y
    if(base===undefined || p.y-base<4.2 || space.water(p.x,base,p.z))continue
    if(space.obstacles(p.x,p.z,1.18,base-.5,p.y-1.66,index).size)continue
    let low=base,high=base
    for(const x of [-.94,.94])for(const z of [-.94,.94]){
      const grade=space.ground.ground(p.x+x,p.z+z)?.y
      if(grade===undefined)continue
      low=Math.min(low,grade)
      high=Math.max(high,grade)
    }
    if(high-low>2.65)continue
    // 墩帽在桥下跨出柱身，不能伸进下层车道、轨道净空或房屋内。
    let clear=true
    for(let x=-road.width*.4;x<=road.width*.4;x+=.75){
      const site=roadPose(road,at,x)
      const hits=space.obstacles(site.x,site.z,1.04,p.y-2.67,p.y-1.69,index)
      if(!hits.size)continue
      clear=false
      break
    }
    if(clear)return {at,offset:precision(offset),grade:precision(low-.63),cost:Infinity,via:-1}
  }
}

/** 大跨优先分成约 30 米的常规跨。道路阻挡时比较两端的组合，不为填满间距在车道里立柱。 */
function extraPiers(space:CrossingSpace,road:Road,index:number,left:number,right:number){
  const marker=(at:number):Candidate=>({at,offset:0,grade:0,cost:Infinity,via:-1})
  const sites=[marker(left)]
  sites[0].cost=0
  if(right-left>45){
    for(let at=Math.ceil(left+10);at<=right-10;at++){
      const site=findSupport(space,road,index,at)
      if(site)sites.push(site)
    }
  }
  sites.push(marker(right))
  for(let i=1;i<sites.length;i++){
    const site=sites[i]
    for(let j=0;j<i;j++){
      const span=site.at-sites[j].at
      if(span<10 && j>0)continue
      const cost=sites[j].cost+1+Math.abs(site.offset)*.24+
        (Math.max(0,span-35)/8)**2+(Math.max(0,19-span)/6)**2+Math.abs(span-29)*.016
      if(cost>=site.cost)continue
      site.cost=cost
      site.via=j
    }
  }
  const piers:number[][]=[]
  for(let i=sites.at(-1)!.via;i>0;i=sites[i].via){
    const {at,offset,grade}=sites[i]
    piers.unshift([at,offset,grade])
    const p=roadPose(road,at,offset)
    space.add({kind:'公路柱',bottom:grade,top:p.y,radius:.92,outline:[p.x,p.z],road:index})
  }
  return piers
}

/** 河口湾大桥斜跨电车街和黄浦路，两端车道在桥下逐渐分开。
 * 扫描柱脚和整条盖梁，可用位置不足时斜置门式墩，不能从车道中间穿出立柱。 */
function portalAt(space:CrossingSpace,road:Road,index:number,at:number){
  const center=roadPose(road,at,0)
  let best:{cost:number;values:number[]}|undefined
  for(let degrees=-70;degrees<=70;degrees+=5){
    const angle=Math.PI*degrees/180
    const dx=-center.dz*Math.cos(angle)-center.dx*Math.sin(angle)
    const dz=center.dx*Math.cos(angle)-center.dz*Math.sin(angle)
    const feet:number[]=[],bases:number[]=[]
    for(const side of [-1,1]){
      for(let span=2;span<=44;span++){
        const x=center.x+dx*side*span,z=center.z+dz*side*span
        const base=space.ground.ground(x,z)?.y
        if(base===undefined || center.y-base<4.64 || space.water(x,base,z))continue
        if(space.obstacles(x,z,.98,base-.5,center.y-1.94,index).size)continue
        const corners=[base]
        for(const sx of [-.88,.88])for(const sz of [-.88,.88])corners.push(space.ground.ground(x+sx,z+sz)?.y??base)
        if(Math.max(...corners)-Math.min(...corners)>1.91)continue
        feet.push(side*span)
        bases.push(precision(Math.min(...corners)-.68))
        break
      }
      if(!feet.length)break
    }
    if(feet.length!==2)continue
    const [left,right]=feet
    const width=right-left
    if(width>61 || width<7)continue
    const depth=width>41?1.87:width>28?1.28:.91
    const cost=width+Math.abs(degrees)*.092+Math.abs(right+left)*.14
    if(best && cost>=best.cost)continue
    let clear=true
    for(let offset=left;offset<=right;offset+=.66){
      const x=center.x+dx*offset,z=center.z+dz*offset
      if(space.obstacles(x,z,.995,center.y-1.94-depth,center.y-1.88,index).size){clear=false;break}
    }
    if(clear)best={cost,values:[at,degrees,left,bases[0],right,bases[1],depth]}
  }
  return best
}

function portalPiers(space:CrossingSpace,road:Road,index:number,positions:number[]){
  const portals:number[][]=[]
  const pending=positions.slice(1).map((right,i)=>[positions[i],right])
  while(pending.length){
    const [from,to]=pending.pop()!
    if(to-from<=65)continue
    const target=from+(to-from)/Math.ceil((to-from)/56)
    let winner:ReturnType<typeof portalAt>
    for(let delta=0;delta<Math.min(42,to-from-19);delta+=2){
      for(const sign of [-1,1]){
        const at=Math.round(target+delta*sign)
        if(at-from<17 || to-at<17)continue
        const best=portalAt(space,road,index,at)
        if(!best)continue
        best.cost+=delta*1.17
        if(!winner || best.cost<winner.cost)winner=best
      }
      if(winner && delta*1.17>winner.cost)break
    }
    if(!winner)continue
    const [at,degrees,left,low,right,high,depth]=winner.values
    const center=roadPose(road,at,0)
    const yaw=Math.atan2(-center.dx,-center.dz)-degrees*Math.PI/180
    const x=(s:number)=>center.x+s*Math.cos(yaw)
    const z=(s:number)=>center.z-s*Math.sin(yaw)
    for(const [offset,bottom] of [[left,low],[right,high]]){
      space.add({kind:'公路柱',road:index,bottom,top:center.y-1.9,radius:1,outline:[x(offset),z(offset)]})
    }
    space.add({kind:'公路柱',road:index,bottom:center.y-1.94-depth,top:center.y-1.88,radius:1,
      outline:[x(left),z(left),x(right),z(right)]})
    portals.push(winner.values)
    positions.push(at)
    pending.push([from,at],[at,to])
  }
  positions.sort((a,b)=>a-b)
  return portals
}

for(const line of lines){
  const id=line.id
  if(!crossings[id].some(e=>e.tags.highway && e.tags.bridge && e.tags.bridge!=='no' &&
    e.tags.highway!=='construction' && trackStructure(id,e.start)!=='tunnel' &&
    Number(e.tags.layer??1)>Number(e.railLayer??0)))continue
  const scene=crossingScene(id)
  const levels=roadLevels(id,scene.roads).filter(e=>e.upper)
  if(!levels.length)continue
  const track=new Track(new Train('T01',fullTrip(id)))
  const space=new CrossingSpace(id,scene,levels.map(e=>e.start))
  const results:Record<string,BridgeDeck>={}
  for(const {start,way,index,name} of levels){
    const road=scene.roads[index]
    const axis=track.frame(track.distanceAt(start))
    const at=location(road,axis)
    const center=roadPose(road,at,0)
    const piers=existingPiers(road,space)
    const total=road.points.at(-2)!*.01
    const left=piers.filter(s=>s<=at).at(-1)??0
    const right=piers.find(s=>s>at)??total
    // 公铁合建部分共用跨江桥的钢桁架。曾家岩的另一方向另有 10 号线铁路层。
    const shared=(id==='cq3' && name==='菜园坝长江大桥') || (id==='cq10' && name==='曾家岩大桥')
    const stacked=id==='cq2' && name==='曾家岩大桥'
    const additions=shared || stacked?[]:extraPiers(space,road,index,left,right)
    const positions=[left,...additions.map(p=>p[0]),right]
    const portals=name==='河口湾大桥'?portalPiers(space,road,index,positions):[]
    const maxSpan=Math.max(...positions.slice(1).map((value,i)=>value-positions[i]))
    const horizon=shared?74:Math.max(74,right-at+7,at-left+7)
    const edge:BridgeDeck={
      way,at,from:precision(Math.max(0,at-horizon)),to:precision(Math.min(total,at+horizon)),
      piers:additions,depth:shared?1.39:(maxSpan>49 || portals.length)?1.91:1.55,
    }
    // 上跨铁路的普通引桥与过江桥共用端墩，主跨内不重复铺设第二套梁和柱。
    if(road.waterBridge){
      if(at<road.waterBridge.from)edge.to=Math.min(edge.to,road.waterBridge.from)
      if(at>road.waterBridge.to)edge.from=Math.max(edge.from,road.waterBridge.to)
    }
    if(portals.length)edge.portals=portals
    if(line.kind==='tram'){
      edge.shadow=[precision(center.x),precision(center.z),+center.dx.toFixed(5),+center.dz.toFixed(5),road.width*.5]
    }
    if(id==='dl201' && name==='东北路')edge.screen=true
    if(id==='dl202' && name==='五一路'){
      // 地图中五一路桥面没有匝道口，旧支路标记来自下方的平面路口。
      edge.continuous=true
      edge.warning=true
    }
    const supports=inspectDeck(scene,space,index,edge)
    results[index]=edge
    report.push({id,index,way,at:start,name,supports,shared,stacked,prior:precision(right-left),added:additions.length,portals:portals.length,maximum:precision(maxSpan)})
  }
  output[id]=results
}

materials.dispose()
assert.equal(report.length,70)
const raw=JSON.stringify(output)+'\n'
const dest=process.argv.slice(2).find(e=>!e.startsWith('--'))
if(dest)writeFileSync(dest,raw,{flag:'wx'})
else assert.equal(readFileSync('src/world/road-overpasses.json','utf8'),raw)
if(process.argv.includes('--report'))await Bun.write('docs/map-update/bridge-decks.json',JSON.stringify(report,null,2)+'\n')
console.log('公路桥',report.length,'处，新增柱位',report.reduce((n,r)=>n+r.added,0))
for(const row of report.filter(e=>e.maximum>50 && !e.shared))console.log(JSON.stringify(row))
