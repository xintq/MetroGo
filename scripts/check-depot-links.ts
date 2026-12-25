#!/usr/bin/env bun
/** 直接读取游戏地块中的车场接线。检查高架与正线两端的接缝、渡线、支撑和实际渲染材质。 */
import {strict as assert} from 'node:assert'
import {Group,Mesh,Vector3,type BufferGeometry} from 'three'
import {Materials,release} from '../src/world/primitives'
import {TrackClearance} from '../src/world/clearance'
import {junctions,turnoutSide} from '../src/world/turnouts'
import {buildCrossingRails,crossingFrames} from '../src/world/railway-bridges'
import {edgeAt,type Road} from '../src/world/roads'
import {NO_OVERHEAD} from '../src/world/viaduct'
import {crossingScene,CrossingSpace} from './geo/crossing-space'
import {Way,railContacts} from './geo/rail-sites'
import {portalClearance} from './geo/portal-clearance'

const meter=([x,y,z]:number[])=>new Vector3(x*.01,y*.01,z*.01)
const axis=(points:number[][])=>new Way(points.map(([x,,z])=>[x*.01,z*.01]))

/** 只查实际绘制的路灯和路牌。灯臂比立柱更靠近行车线，沿横臂每 25 厘米查一次。 */
function checkLights(roads:Road[],points:number[][],mono:boolean,gap=0){
  const center=axis(points)
  const half=gap*.5+(mono?1.1:2.33)
  const extent=center.length+25
  const origin=meter(points[0])
  let probes=0
  for(const [index,road] of roads.entries()){
    if(road.retired || road.rank<3)continue
    for(let i=1;i<road.points.length/5;i++){
      if(Math.abs(road.points[i*5]*.01-origin.x)>extent || Math.abs(road.points[i*5+2]*.01-origin.z)>extent)continue
      const a=edgeAt(road,i-1),b=edgeAt(road,i)
      if(a.junction || b.junction || (road.points[i*5+4]|road.points[i*5-1])&NO_OVERHEAD)continue
      const through=(step:number,phase:number)=>Math.floor((a.distance+phase)/step)!==Math.floor((b.distance+phase)/step)
      const fittings=[]
      if(through(41,8))fittings.push({length:3,top:9.22})
      if(road.name && through(635,391))fittings.push({length:6.62,top:7.46})
      for(const fixture of fittings)for(let offset=0;offset<=fixture.length;offset+=.25){
        const side=b.half+.5-offset
        const hit=center.nearest({x:b.x+side*b.rightX,z:b.z+side*b.rightZ})
        if(hit.distance>half+.12)continue
        const next=Math.max(1,center.meters.findIndex(d=>d>=hit.meter))
        const before=center.meters[next-1]
        const t=(hit.meter-before)/(center.meters[next]-before)
        const y=(points[next-1][1]*(1-t)+points[next][1]*t)*.01
        const clear=y-(mono?1.49:1.96)-b.y-fixture.top
        assert(clear>0 || y+(mono?4.7:6.5)<b.y,'路灯或路牌侵入引桥 '+index+' '+i)
        probes++
      }
    }
  }
  return probes
}

function closestVertex(geo:BufferGeometry,point:Vector3){
  const positions=geo.getAttribute('position')
  const vertex=new Vector3()
  let squared=Infinity
  for(let i=0;i<positions.count;i++){
    vertex.fromBufferAttribute(positions,i)
    squared=Math.min(squared,point.distanceToSquared(vertex))
  }
  return Math.sqrt(squared)
}

const report=[]
let joins=0,crossovers=0,columns=0,wayCount=0
for(const plan of junctions){
  const id=plan.line
  const scene=crossingScene(id)
  const space=new CrossingSpace(id,scene,[plan.near],630)
  const all=Object.values(scene.tiles).flatMap(tile=>tile.railBridges??[])
  const candidates=all.filter(rail=>rail.ways[0]===plan.way)
  assert.equal(candidates.length,1,id+' 车场桥丢失或重复 '+plan.way)
  const rail=candidates[0],link=rail.turnout
  assert(link && rail.ends[plan.head?0:1]==='switch',rail.name+' 缺少接轨段')
  const mono=rail.style==='beam'
  const frames=crossingFrames(rail)
  const mouth=plan.head?frames[0]:frames.at(-1)!
  const contacts=railContacts(id).filter(e=>e.returnRail && rail.ways.includes(e.way))
  assert.deepEqual(contacts.map(e=>e.way).sort(),[...rail.ways].sort())
  assert(contacts.every(e=>e.service==='yard' && e.relation===(rail.lower?'below':'above')))
  wayCount+=contacts.length
  const exits=[plan.main,plan.back].flatMap((at,side)=>at===undefined?[]:[{at,back:side===1}])
  assert.equal(link.tracks.length,exits.length)
  const track=space.primary
  const directions=[track,space.reverse]
  const materials=new Materials(),group=new Group()
  const clear=new TrackClearance(track)
  clear.watch(group)
  buildCrossingRails(group,materials,[rail],false)
  const deck=group.children.find(mesh=>mesh.userData.railBridge)
  const tip=group.getObjectByProperty('name',rail.name+'接轨段')?.children.find(mesh=>mesh.userData.turnout===plan.way)
  assert(deck instanceof Mesh && tip instanceof Mesh && tip.geometry.index.count>0)
  assert(tip.material.userData.railTurnout && !tip.material.customProgramCacheKey().includes('rail-clearance'))
  assert(deck.material.customProgramCacheKey().includes('rail-clearance'),'引桥主体意外取消了地表裁切')
  let startError=0,endError=0,wireError=0,grade=0,probes=0
  let lights=checkLights(scene.roads,rail.points,mono,rail.gap)
  for(const [i,{at,back}] of exits.entries()){
    const points=link.tracks[i]
    const first=meter(points[0]),last=meter(points.at(-1)!)
    const offset=rail.gap*.5
    const side=first.distanceTo(mouth.local(offset,0))<first.distanceTo(mouth.local(-offset,0))?offset:-offset
    startError=Math.max(startError,first.distanceTo(mouth.local(side,0)))
    if(!mono){
      // 直读两块已生成的网格。接触线和承力索的接缝应落在同一个单精度顶点上。
      for(const [x,y] of [[.0245,5.092],[.019,5.66]]){
        for(const sign of [-1,1]){
          const vertex=mouth.local(side+x*sign,y)
          wireError=Math.max(wireError,closestVertex(deck.geometry,vertex),closestVertex(tip.geometry,vertex))
        }
      }
    }
    for(const direction of directions){
      const d=direction.distanceAt(at)
      const other=direction.isReturn()!==back
      const end=direction.frame(d,other)
      endError=Math.max(endError,last.distanceTo(end.local(0,0)))
      assert.equal(turnoutSide(id,direction.chainage(d),back),plan.outside?'outer':'inner')
      assert.equal(direction.environment(d,other),'elevated',rail.name+' 岔尖脱离主线高架')
    }
    joins++
  }
  assert(startError<.01 && endError<.01 && wireError<.005,rail.name+' 接缝错误 '+[startError,endError,wireError])
  if(plan.first!==undefined){
    assert(link.cross && link.cross.length===2)
    const tracks=link.tracks.map(axis)
    for(const [index,points] of link.cross.entries()){
      assert(tracks[index].nearest(meter(points[0])).distance<.02)
      assert(tracks[1-index].nearest(meter(points.at(-1)!)).distance<.02)
    }
    crossovers++
  }
  for(const points of [...link.tracks,...link.cross??[]]){
    lights+=checkLights(scene.roads,points,mono)
    for(const [i,coords] of points.entries()){
      const p=meter(coords)
      if(i){
        const a=meter(points[i-1])
        const span=Math.hypot(p.x-a.x,p.z-a.z)
        assert(span>0 && span<2,rail.name+' 岔轨不连续')
        grade=Math.max(grade,Math.abs(p.y-a.y)/span)
      }
      const soil=space.ground.ground(p.x,p.z)
      assert(soil && p.y-soil.y>1.96,rail.name+' 接轨段穿入边坡')
      const occupied=space.obstacles(p.x,p.z,mono?1.1:2.33,p.y-(mono?1.49:1.88),p.y+5.66)
      for(const kind of ['公路','公路柱','站台','建筑'] as const)assert(!occupied.has(kind),rail.name+' 接轨冲突 '+kind)
      probes++
    }
  }
  assert(grade<.052)
  for(const [x,y,z,,,bottom] of link.supports){
    const ground=space.ground.ground(x*.01,z*.01)
    assert(ground && ground.y>bottom*.01+.5,rail.name+' 接轨柱脚悬空')
    const hits=space.obstacles(x*.01,z*.01,1.21,bottom*.01,y*.01-2.6)
    for(const kind of ['公路','公路柱','站台','建筑'] as const)assert(!hits.has(kind),rail.name+' 柱脚侵入 '+kind)
    columns++
  }
  const cover=plan.way===555489352?portalClearance(track,scene,rail):undefined
  const row={line:id,name:rail.name,ways:rail.ways,contacts:rail.at,joins:exits.length,
    crossover:!!link.cross,columns:link.supports.length,probes,lights,startError:+startError.toFixed(5),
    endError:+endError.toFixed(5),wireError:mono?null:+wireError.toFixed(5),grade:+grade.toFixed(5),cover}
  report.push(row)
  console.log(JSON.stringify(row))
  tip.geometry.dispose()
  deck.geometry.dispose()
  release(group)
  clear.dispose()
  materials.dispose()
}
assert.deepEqual([report.length,wayCount,joins,crossovers,columns],[5,7,8,2,15])
if(process.argv.includes('--report'))await Bun.write('docs/map-update/depot-links.json',JSON.stringify(report,null,2)+'\n')
console.log('五处车辆段引桥与八处正线接入点通过，含两组交叉渡线和十五个支承')
