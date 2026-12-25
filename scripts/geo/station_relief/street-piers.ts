#!/usr/bin/env bun
/** 用两幅高架的实际路缘识别挡住下层车道的普通桥墩。只在离线阶段寻找替代位置。 */
import {strict as assert} from 'node:assert'
import {join,resolve} from 'node:path'
import {gzipSync,gunzipSync} from 'node:zlib'
import {rename} from 'node:fs/promises'
import {Group,InstancedMesh,Matrix4,Triangle,Vector3} from 'three'
import {fullTrip,lines} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {buildStreets,edgeAt,type Edge,type Road} from '../../../src/world/roads'
import {Materials,release} from '../../../src/world/primitives'
import {roadPose} from '../../../src/world/road-flow'
import {roadDecks} from '../../../src/world/road-overpasses'
import {groundAt} from '../../../src/world/street-projection'
import {NO_ROAD_PIER,RAISED_DECK} from '../../../src/world/viaduct'
import {crossingScene,CrossingSpace,type CrossingScene} from '../crossing-space'
import {SpatialGrid,type Site} from '../chongqing/clearance'
import {stationVicinity} from './vicinity'
import {Way} from '../rail-sites'

type Span=NonNullable<Road['pierSites']>[number]
interface Paving {id:number; a:Edge; b:Edge; triangles:Triangle[]}
interface Conflict {road:number;edge:number;lower:number|string;at:number;reach:number;level:number}
const root=resolve(process.env.METRO_DIR??'public/api')
const write=process.argv.includes('--write')
if(write)assert(![resolve('public/api'),resolve('dist/api')].includes(root),'只对独立地图副本运行')
const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const rows=[]
const stats={lines:0,regular:0,reviewed:0,overlap:0,moved:0,spanned:0,rendered:0}
const materials=new Materials()
materials.textures.set('asphalt',materials.flat)
const cm=(meters:number)=>Math.round(meters*100)||0

function buildIndex(roads:Road[],near:(p:Site)=>boolean){
  const grid=new SpatialGrid<Paving>(30)
  const tip=(p:Edge,side:number)=>new Vector3(p.x+p.rightX*p.half*side,0,p.z+p.rightZ*p.half*side)
  for(const [id,road] of roads.entries()){
    if(road.retired)continue
    let a=edgeAt(road,0)
    for(let i=1;i<road.points.length/5;i++){
      const b=edgeAt(road,i)
      if(near(a)||near(b)){
        const l=tip(a,-1),r=tip(a,1),u=tip(b,-1),v=tip(b,1)
        const surface={id,a,b,triangles:[new Triangle(l,r,u),new Triangle(u,r,v)]}
        grid.insert(surface,a.x,a.z,b.x,b.z,Math.max(a.half,b.half)+1.2)
      }
      a=b
    }
  }
  return grid
}

function pavements(grid:SpatialGrid<Paving>,x:number,z:number,ground:number,level:number,id:number){
  const point=new Vector3(x,0,z)
  const hit=new Vector3(),weights=new Vector3()
  let closest:number|undefined
  let reach=1.11,vertical=0
  for(const s of grid.at(x,z)??[]){
    if(id===s.id)continue
    for(const [index,tri] of s.triangles.entries()){
      tri.closestPointToPoint(point,hit)
      const distance=point.distanceTo(hit)
      if(distance>=reach || !tri.getBarycoord(hit,weights))continue
      const t=index===0?weights.z:1-weights.y
      const road=s.a.y+(s.b.y-s.a.y)*t
      // 上下桥的合流接头处铺装几乎等高。这里只处理柱身穿过下层道路的部分。
      if(level-road<1.38 || road<ground-.23)continue
      reach=distance
      vertical=level-road
      closest=s.id
    }
  }
  if(closest!==undefined)return {lower:closest,reach:cm(reach),level:cm(vertical)}
}

function findConflicts(scene:CrossingScene,near:(p:Site)=>boolean,grid:SpatialGrid<Paving>){
  const conflicts:Conflict[]=[]
  const tracks=Object.values(scene.tiles).flatMap(tile=>tile.crossingStation?.tracks.map(track=>({
    name:track.name,
    line:new Way(track.points.map(([x,,z])=>[x*.01,z*.01])),
    heights:track.points.map(([,y])=>y*.01),
  }))??[])
  for(const tile of Object.values(scene.tiles)){
    for(const [index,from,to] of tile.ways??[]){
      const road=scene.roads[index]
      if(road.retired)continue
      for(let i=from+1;i<=to;i++){
        const flags=road.points[i*5+4]
        if(flags&NO_ROAD_PIER)continue
        if(!road.bridge && !((flags|road.points[i*5-1])&RAISED_DECK))continue
        const b=edgeAt(road,i)
        if(!near(b) || Math.floor(b.distance/26)===Math.floor(edgeAt(road,i-1).distance/26))continue
        const floor=groundAt(tile,b.x,b.z)??b.y-9
        if(b.y-floor<1.26)continue
        stats.regular++
        let contact:Pick<Conflict,'lower'|'reach'|'level'>|undefined=pavements(grid,b.x,b.z,floor,b.y,index)
        for(const track of tracks){
          const spot=track.line.nearest(b)
          if(spot.distance>=1.65+.69+.27)continue
          const next=track.line.meters.findIndex(m=>m>=spot.meter)
          const height=track.heights[next<0?track.heights.length-1:next]
          if(b.y<height-1.5 || floor>height+4.9)continue
          contact={lower:track.name,reach:cm(spot.distance-1.65),level:cm(b.y-height)}
        }
        if(!contact)continue
        conflicts.push({road:index,edge:i,at:b.distance,...contact})
      }
    }
  }
  return conflicts.sort((a,b)=>a.road-b.road||a.edge-b.edge)
}

/** 复测时按游戏实际绘制的柱体复核位置、埋深和路缘净距，避免只检查选墩表本身。 */
function verifyColumn(scene:CrossingScene,space:CrossingSpace,grid:SpatialGrid<Paving>,hit:Conflict,support:Span){
  const tile=Object.values(scene.tiles).find(t=>t.ways?.some(([id,a,b])=>id===hit.road && a<hit.edge && b>=hit.edge))
  assert(tile)
  const road=scene.roads[hit.road]
  const group=new Group()
  buildStreets(group,materials,{...tile,ways:[[hit.road,hit.edge-1,hit.edge]]},scene.roads,true,false,!!road.banks)
  let count=0
  for(const item of group.children){
    if(!(item instanceof InstancedMesh) || item.geometry!==materials.cylinder)continue
    for(let i=0;i<item.count;i++){
      const matrix=new Matrix4()
      item.getMatrixAt(i,matrix)
      const scale=new Vector3().setFromMatrixScale(matrix)
      if(Math.abs(scale.x-1.38)>.001)continue
      assert(support.length)
      const actual=new Vector3().setFromMatrixPosition(matrix)
      const expected=roadPose(road,support[0]*.01,support[1]*.01)
      assert(Math.hypot(actual.x-expected.x,actual.z-expected.z)<.004,'柱位偏离桥面')
      assert(Math.abs(actual.y+scale.y*.5-expected.y+.5)<.004,'柱顶脱离桥面')
      const floor=actual.y-scale.y*.5
      assert(Math.abs(floor-support[2]*.01)<.004)
      for(let j=0;j<12;j++){
        const x=actual.x+.69*Math.cos(j*Math.PI/6),z=actual.z+.69*Math.sin(j*Math.PI/6)
        const ground=space.ground.ground(x,z)?.y
        assert(ground!==undefined && ground-floor>.12,'柱脚悬空 '+hit.road+' '+hit.edge)
      }
      assert(!pavements(grid,actual.x,actual.z,floor,expected.y,hit.road),'新墩侵入下层车道')
      count++
    }
  }
  release(group)
  assert.equal(count,support.length?1:0,'渲染的柱数不匹配')
  stats.rendered+=count
}

function protectStructures(line:string,scene:CrossingScene,space:CrossingSpace){
  for(const tile of Object.values(scene.tiles))for(const track of tile.crossingStation?.tracks??[]){
    for(let i=1;i<track.points.length;i++){
      const [x,y,z]=track.points[i-1],[u,v,w]=track.points[i]
      space.add({kind:'铁路桥',bottom:Math.min(y,v)*.01-1.5,top:Math.max(y,v)*.01+4.9,
        radius:1.75,outline:[x*.01,z*.01,u*.01,w*.01]})
    }
    for(const [index,...columns] of track.piers){
      const [x,y,z]=track.points[index]
      for(let j=0;j<columns.length;j+=2){
        space.add({kind:'铁路桥',bottom:columns[j+1]*.01,top:y*.01,radius:1.1+Math.abs(columns[j])*.01,outline:[x*.01,z*.01]})
      }
    }
  }
  for(const [index,span] of Object.entries(roadDecks[line]??{})){
    const road=scene.roads[Number(index)]
    for(const [meter,offset,base] of span.piers){
      const p=roadPose(road,meter,offset)
      space.add({kind:'公路柱',bottom:base,top:p.y,radius:1.04,outline:[p.x,p.z]})
    }
    for(const [meter,angle,left,,right] of span.portals??[]){
      const p=roadPose(road,meter,0)
      const yaw=Math.atan2(-p.dx,-p.dz)-angle*Math.PI/180
      const outline=[left,right].flatMap(x=>[p.x+Math.cos(yaw)*x,p.z-Math.sin(yaw)*x])
      space.add({kind:'公路柱',bottom:-Infinity,top:p.y,radius:1.07,outline})
    }
  }
  for(const tile of Object.values(scene.tiles))for(const bridge of tile.railBridges??[]){
    for(let i=1;i<bridge.points.length;i++){
      const [x,,z]=bridge.points[i-1],[u,,v]=bridge.points[i]
      space.add({kind:'铁路桥',bottom:-Infinity,top:Infinity,radius:bridge.gap+5.9,outline:[x*.01,z*.01,u*.01,v*.01]})
    }
  }
}

function relocate(scene:CrossingScene,space:CrossingSpace,grid:SpatialGrid<Paving>,
                  hit:Conflict,accepted:number[]):Span{
  const road=scene.roads[hit.road]
  const end=road.points.at(-2)!*.01
  const shifts=[0]
  for(let i=1;i<=16;i++)shifts.push(-i,i)
  function landing(meter:number,offset:number){
    const p=roadPose(road,meter,offset)
    const ground=space.ground.ground(p.x,p.z)?.y
    if(ground===undefined || p.y-ground<1.6 || space.water(p.x,-Infinity,p.z))return
    const hits=space.obstacles(p.x,p.z,1.04,ground-.65,p.y-.58,hit.road)
    if(hits.size || pavements(grid,p.x,p.z,ground,p.y,hit.road))return
    let low=ground,high=ground
    for(const dx of [-.7,.7])for(const dz of [-.7,.7]){
      const grade=space.ground.ground(p.x+dx,p.z+dz)?.y
      if(grade===undefined)return
      low=Math.min(low,grade)
      high=Math.max(high,grade)
    }
    if(high-low>2.65 || p.y-high<1.28)return
    return cm(low-.52)
  }
  for(const type of ['standard','edge'])for(const shift of shifts){
    const meter=cm(hit.at+shift)*.01
    if(meter<2 || meter>end-2 || accepted.some(other=>Math.abs(other-meter)<8.7))continue
    if(road.waterBridge && meter>road.waterBridge.from-3 && meter<road.waterBridge.to+3)continue
    const i=road.points.findIndex((length,k)=>k%5===3 && length>=cm(meter))
    if(i<5)continue
    const flag=road.points[i+1]
    if(flag&NO_ROAD_PIER || !road.bridge && !((flag|road.points[i-4])&RAISED_DECK))continue
    const half=Math.min(edgeAt(road,(i-3)/5-1).half,edgeAt(road,(i-3)/5).half)
    const offsets=type==='standard'?[0]:[]
    const begin=type==='edge'?Math.max(.5,Math.ceil((half-.92)*2)/2):.75
    const limit=type==='edge'?half+1.6:half-.93
    for(let x=begin;x<=limit;x+=.5)offsets.push(-x,x)
    for(const offset of offsets){
      const floor=landing(meter,offset)
      if(floor===undefined)continue
      if(type==='edge'){
        const end=roadPose(road,meter,offset+Math.sign(offset)*.8)
        if(space.obstacles(end.x,end.z,.94,end.y-.94,end.y-.37,hit.road).size)continue
      }
      return [cm(meter),cm(offset),floor]
    }
  }
  return []
}

for(const line of lines){
  if(selected.length && !selected.includes(line.id))continue
  if(line.stations.every(s=>s.type==='tunnel'))continue
  const scene=crossingScene(line.id)
  const track=new Track(new Train('T01',fullTrip(line.id)))
  const near=stationVicinity(track)
  const grid=buildIndex(scene.roads,near)
  const conflicts=findConflicts(scene,near,grid)
  const repairs=new Map<number,NonNullable<Road['pierSites']>>()
  stats.lines++
  if(conflicts.length){
    const locations=new Set<number>()
    for(const p of conflicts){
      const b=edgeAt(scene.roads[p.road],p.edge)
      let best=Infinity,at=0
      for(let d=0;d<track.length;d+=100){
        const f=track.frame(d)
        const dist=(f.x-b.x)**2+(f.z-b.z)**2
        if(dist<best){best=dist;at=track.chainage(d)}
      }
      locations.add(at)
    }
    const space=new CrossingSpace(line.id,scene,[...locations],385)
    protectStructures(line.id,scene,space)
    const placed=new Map<number,number[]>()
    for(const hit of conflicts){
      const road=scene.roads[hit.road]
      if(!placed.has(hit.road))placed.set(hit.road,[])
      const used=placed.get(hit.road)!
      const support=relocate(scene,space,grid,hit,used)
      if(write || process.argv.includes('--preview'))(road.pierSites??={})[hit.edge]=support
      verifyColumn(scene,space,grid,hit,support)
      if(support.length){
        used.push(support[0]*.01)
        const p=roadPose(road,support[0]*.01,support[1]*.01)
        space.add({kind:'公路柱',bottom:support[2]*.01,top:p.y,radius:1,outline:[p.x,p.z]})
      }else{
        // 东北路的这处接头距桥尾仅 5.17 米。桥尾与前一墩合成一跨，
        // 不允许普通跨中因无候选点而直接省略支撑。
        assert(road.points.at(-2)!*.01-hit.at<6 && (road.points.at(-1)!&1),
          line.id+' 需要为本段另行选墩 '+hit.road+' '+hit.edge)
      }
      if(!repairs.has(hit.road))repairs.set(hit.road,{})
      repairs.get(hit.road)![hit.edge]=support
      const below=typeof hit.lower==='string'?hit.lower:scene.roads[hit.lower].name
      rows.push({line:line.id,upper:road.name,below,...hit,at:cm(hit.at),support})
      stats.reviewed++
      if(hit.reach<69)stats.overlap++
      if(support.length===3)stats.moved++
      else stats.spanned++
    }
  }
  const file=join(root,'scenes',line.id+'.gz')
  if(write){
    // crossingScene 会加载独立植被层。只写回原压缩包中的道路，避免把树木重复存一遍。
    const raw=JSON.parse(gunzipSync(await Bun.file(file).bytes()).toString()) as CrossingScene
    let changed=false
    for(const [id,road] of raw.roads.entries()){
      const replacement=repairs.get(id)
      if(JSON.stringify(road.pierSites)===JSON.stringify(replacement))continue
      changed=true
      if(replacement)road.pierSites=replacement
      else delete road.pierSites
    }
    if(changed){
      const next=file+'.piers-new'
      await Bun.write(next,gzipSync(JSON.stringify(raw),{level:6}))
      await rename(next,file)
    }
  }else if(!process.argv.includes('--preview')){
    for(const [id,road] of scene.roads.entries())assert.deepEqual(road.pierSites,repairs.get(id),line.id+' 桥墩计划与当前地形或路面不一致 '+id)
  }
  console.log(line.id,'核对柱位',conflicts.length,'处')
}
materials.dispose()
console.log('站旁道路桥墩核查',JSON.stringify(stats))
if(process.argv.includes('--report'))await Bun.write('docs/station-relief/street-piers.json',JSON.stringify({stats,rows},null,2)+'\n')
