#!/usr/bin/env bun
/** 使用与网页相同的模型矩阵，记录电车街的行人净空、路面接触与车流连续性。 */
import {strict as assert} from 'node:assert'
import {Group,MeshBasicMaterial} from 'three'
import {fullTrip} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'
import {Materials,release} from '../src/world/primitives'
import {buildStreets} from '../src/world/roads'
import {footways,intersections,TramTraffic} from '../src/world/tram-way'
import {Traffic} from '../src/world/traffic'
import {curbStart,drivewayAt,footwayRise,footwayWidth,streetKey,streetPoint} from '../src/world/tram-street'
import {streetPlan,transferredLanes} from '../src/world/tram-routes'
import {cacheStreets,streetScene} from './geo/road_surface/rendered'
import {TramSpace} from './geo/tram-space'
import {SpatialGrid} from './geo/chongqing/clearance'
import {type Car,carsInView} from './geo/road_surface/visible-cars'

function snapshot(street:TramTraffic,d:number,seconds:number){
  street.updateCars(d,seconds)
  return carsInView(street)
}

/** 离开电车街的普通道路会在路端淡出。已显示九成的车辆应在相邻时刻仍能找到。 */
function checkSideRoads(track:Track,traffic:Traffic,low:boolean){
  let matches=0
  let previousCenter=track.frame(0)
  traffic.update(previousCenter.x,previousCenter.z,low,0)
  let previous=carsInView(traffic,previousCenter)
  for(let d=1;d<=track.length;d++){
    const center=track.frame(d)
    traffic.update(center.x,center.z,low,d*.1)
    const current=carsInView(traffic,center)
    for(const [from,to,origin] of [[previous,current,previousCenter],[current,previous,center]] as const){
      for(const car of from){
        if(car.weight<.9 || Math.hypot(car.x-origin.x,car.z-origin.z)>115)continue
        const found=to.some(other=>other.family===car.family && other.weight>.35 &&
          Math.hypot(other.x-car.x,other.y-car.y,other.z-car.z)<5)
        if(!found)throw Error(streetKey(track)+' 普通道路车辆突然出现或消失 '+JSON.stringify({d,low,car}))
        matches++
      }
    }
    previous=current
    previousCenter=center
  }
  assert(matches>0)
  return matches
}

const report=[]
for(const id of ['dl201','dl202']){
  const scene=await streetScene(id,process.env.METRO_SCENES_IN??'public/api/scenes',
    process.env.METRO_PAVING??'public/api/paving')
  for(const reverse of [false,true]){
    const route=fullTrip(id)
    if(reverse)[route.from,route.to]=[route.to,route.from]
    const track=new Track(new Train('T01',route))
    const key=streetKey(track)
    const space=new TramSpace(track)
    assert.equal(JSON.stringify(streetPlan(track).lanes),JSON.stringify(space.lanes.conflicts))
    const cuts=streetPlan(track).cuts
    for(const dir of [-1,1])assert.deepEqual(cuts[dir<0?0:1],space.driveways(track,dir,intersections[id]))
    const routes=footways(track)
    let walkingSamples=0,minSeparation=Infinity
    const footprints=new SpatialGrid<{x:number;z:number;index:number}>(4)
    for(const [index,walk] of routes.entries()){
      const steps=Math.ceil((walk.end-walk.start)/.15)
      for(let i=0;i<=steps;i++){
        const d=walk.start+(walk.end-walk.start)*i/steps
        const p=streetPoint(track,d,walk.side,walk.offset,footwayRise)
        const issue=space.blocked(p,.68)
        if(issue)throw Error(`${key} ${d} 米，行人接近${issue}`)
        assert.equal(drivewayAt(cuts[walk.side<0?0:1],track.chainage(d),2).ramp,0)
        assert.equal(track.environment(d),'ground')
        assert(walk.offset>curbStart+.65 && walk.offset<curbStart+footwayWidth-.65)
        for(const other of footprints.at(p.x,p.z)??[]){
          if(index===other.index)continue
          const gap=Math.hypot(p.x-other.x,p.z-other.z)
          minSeparation=Math.min(minSeparation,gap)
          assert(gap>1.3,key+' 相邻步行路线过近 '+d+' '+gap)
        }
        footprints.insert({x:p.x,z:p.z,index},p.x,p.z,p.x,p.z,5)
        walkingSamples++
      }
    }

    const material=new Materials()
    material.textures.set('underbody',new MeshBasicMaterial())
    const street=new TramTraffic(material,track,false)
    const bridges:number[]=[]
    let prior=track.environment(0)
    for(let d=1;d<track.length;d++){
      const next=track.environment(d)
      if(next!==prior)bridges.push(d)
      prior=next
    }
    let distributions=0,samples=0,maxJump=0,bridgeCrossings=0,maxTurn=0
    const near=(a:Car,b:Car)=>Math.hypot(a.x-b.x,a.z-b.z,a.y-b.y)
    function checkContinuity(d:number,seconds:number){
      const old=snapshot(street,d,seconds)
      const current=snapshot(street,d+1,seconds+.1)
      assert(old.length>10)
      for(const [from,to] of [[old,current],[current,old]]){
        for(const a of from){
          if(a.weight<.03)continue
          const b=to.find(other=>other.family===a.family && near(a,other)<2)
          if(!b)throw Error(key+' 电车街车辆突然消失或出现 '+JSON.stringify({d,seconds,a}))
          assert(Math.abs(a.weight-b.weight)<.069)
          maxJump=Math.max(maxJump,near(a,b))
          const angle=Math.atan2(a.dx*b.dz-a.dz*b.dx,a.dx*b.dx+a.dz*b.dz)
          maxTurn=Math.max(maxTurn,Math.abs(angle))
          samples++
        }
      }
      distributions++
    }
    // 跟车机位每米推进一次，另在每个高架口停留 16 秒看两个方向的社会车辆驶过。
    for(let d=0;d<track.length;d++)checkContinuity(d,d*.1)
    for(const d of bridges){
      const camera=track.frame(d)
      for(let n=0;n<160;n++){
        checkContinuity(d,n*.1)
        const a=snapshot(street,d,n*.1)
        const b=snapshot(street,d,n*.1+.1)
        for(const i of a){
          const along=(camera.x-i.x)*Math.sin(camera.yaw)+(camera.z-i.z)*Math.cos(camera.yaw)
          if(Math.abs(along)>2)continue
          const j=b.find(other=>other.family===i.family && near(i,other)<2)
          assert(j && i.weight===1 && j.weight===1)
          const after=(camera.x-j.x)*Math.sin(camera.yaw)+(camera.z-j.z)*Math.cos(camera.yaw)
          if(along*after<0)bridgeCrossings++
        }
      }
    }
    assert(bridgeCrossings>=bridges.length*4)
    assert(maxTurn<.04 && maxJump<1.005)
    street.dispose()
    const traffic=new Traffic(material,false,space.scene.roads,streetPlan(track).lanes)
    for(const [name,tile] of Object.entries(space.scene.tiles))traffic.enable(name,tile)
    const sideRoadChecks={
      standard:checkSideRoads(track,traffic,false),
      low:checkSideRoads(track,traffic,true),
    }
    traffic.dispose()
    // 再按已发布的道路、排班和车轮贴地结果检查一次。轮迹随坡面变化，
    // 两向行驶时分别使用转入电车街的车道清单。
    cacheStreets(material,scene.roads)
    const active=new Traffic(material,false,scene.roads,transferredLanes(track,scene.tramLanes))
    const blocks:Group[]=[]
    for(const [name,tile] of Object.entries(scene.tiles)){
      const block=new Group()
      buildStreets(block,material,tile,scene.roads,false,false,true)
      active.enable(name,tile,block)
      blocks.push(block)
    }
    const pavedRoadChecks={
      standard:checkSideRoads(track,active,false),
      low:checkSideRoads(track,active,true),
    }
    active.dispose()
    for(const block of blocks)release(block)
    material.dispose()
    const entry={key,walks:routes.length,walkingSamples,minSeparation,distributions,samples,
      maxJump,maxTurn,bridges,bridgeCrossings,sideRoadChecks,pavedRoadChecks,driveways:cuts.map(side=>side.length),
      originalLanes:space.lanes.total,replacedLanes:space.lanes.removed}
    console.log(JSON.stringify(entry))
    report.push(entry)
  }
}
if(process.argv.includes('--report'))await Bun.write('docs/tram-streets.json',JSON.stringify(report,null,2)+'\n')
