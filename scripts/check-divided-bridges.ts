#!/usr/bin/env bun
/** 用实际三角面和车体限界复核宽间距分幅段。隧道内也检查，不能让补出的山坡挡住车头。 */
import {strict as assert} from 'node:assert'
import {Box3,Triangle,Vector3} from 'three'
import {Train} from '../src/game/train'
import {fullTrip} from '../src/game/network'
import {Track} from '../src/world/track'
import {BLOCK} from '../src/world/infrastructure'
import {approachSlope} from '../src/world/approach-slope'
import {RoadSpace,pierPhase,pierSites,regularPier} from '../src/world/viaduct'
import {buildingPlots} from '../src/world/building-plots'
import {crossingScene} from './geo/crossing-space'
import {SpatialGrid,withinOutline} from './geo/chongqing/clearance'

const checks=[
  {id:'cq6',from:5290,to:5610},
  {id:'cq18',from:3250,to:4484},
  {id:'cqbt',from:0,to:1910},
]
const report=[]
const problems=new Set<string>()
for(const {id,from,to} of checks){
  const line=fullTrip(id)
  const first=new Track(new Train('T01',line))
  const back=new Track(new Train('T02',{...line,from:line.to,to:0}))
  const scene=crossingScene(id)
  const terrain=new RoadSpace(scene.roads,scene.tiles)
  const slopes=new SpatialGrid<Triangle>(6)
  const plots=new SpatialGrid<{base:number;top:number;bottom:number;coords:number[]}>(16)
  for(const tile of Object.values(scene.tiles)){
    for(const plot of buildingPlots(tile)){
      const {coords,base,bottom}=plot
      const x=coords.filter((_,i)=>!(i%2)),z=coords.filter((_,i)=>i%2)
      plots.insert({base,top:base+plot.height,bottom,coords},Math.min(...x),Math.min(...z),Math.max(...x),Math.max(...z),6)
    }
  }
  let faces=0,probes=0,collisions=0,supports=0,columns=0,shrubs=0
  let widest=0,jointDrift=0,headingDrift=0,shortest=Infinity,longest=0
  const plants=new SpatialGrid<Vector3>(8)
  for(let block=Math.floor(first.distanceAt(from)/BLOCK);block<=Math.ceil(first.distanceAt(to)/BLOCK);block++){
    const shape=approachSlope(first,block*BLOCK,BLOCK,terrain)
    if(!shape)continue
    for(const p of shape.plants){
      plants.insert(p,p.x,p.z,p.x,p.z,7)
      shrubs++
      for(const house of plots.at(p.x,p.z)??[]){
        if(p.y<house.top && p.y+6.2>house.bottom && withinOutline(p.x,p.z,house.coords,1.2)){
          problems.add(id+' 洞顶或路堑树根过于靠近建筑 '+p.x.toFixed(1)+' '+p.z.toFixed(1))
        }
      }
    }
    const geo=shape.geometry
    const xyz=geo.getAttribute('position')
    const index=geo.getIndex()!
    const point=(i:number)=>new Vector3().fromBufferAttribute(xyz,index.getX(i))
    for(let i=0;i<index.count;i+=3){
      const tri=new Triangle(point(i),point(i+1),point(i+2))
      const {a,b,c}=tri
      assert(Number.isFinite(tri.getArea()) && tri.getArea()>1e-7,id+' 坡面有退化三角形 '+i)
      slopes.insert(tri,Math.min(a.x,b.x,c.x),Math.min(a.z,b.z,c.z),Math.max(a.x,b.x,c.x),Math.max(a.z,b.z,c.z),3)
      for(const p of [a,b,c,tri.getMidpoint(new Vector3())]){
        if(p.y>terrain.elevation(p.x,p.z)+.1 && terrain.occupied(p.x,p.z,p.y,.32))problems.add(id+' 坡脚侵入道路')
        for(const house of plots.at(p.x,p.z)??[]){
          if(p.y>house.base+.07 && withinOutline(p.x,p.z,house.coords,.16))problems.add(id+' 坡面掩埋建筑 '+p.x.toFixed(1)+' '+p.z.toFixed(1))
        }
      }
      faces++
    }
    geo.dispose()
  }
  assert(faces>1000 && shrubs>5,id+' 缺少局部坡面')
  const box=new Box3(new Vector3(-2,-.44,-.45),new Vector3(2,6.17,.45))
  const tri=new Triangle()
  for(let s=from;s<to;s+=.5){
    const d=first.distanceAt(s)
    const r=back.distanceAt(s)
    widest=Math.max(widest,first.gap(d))
    for(const opposite of [false,true]){
      const f=first.frame(d,opposite)
      const same=back.frame(r,!opposite)
      jointDrift=Math.max(jointDrift,Math.hypot(f.x-same.x,f.y-same.y,f.z-same.z))
      headingDrift=Math.max(headingDrift,1+Math.cos(f.yaw-same.yaw))
      const sin=Math.sin(f.yaw),cos=Math.cos(f.yaw)
      const local=(v:Vector3,w:Vector3)=>{
        const x=v.x-f.x,z=v.z-f.z
        w.set(x*cos-z*sin,v.y-f.y,z*cos+x*sin)
      }
      for(const face of slopes.at(f.x,f.z)??[]){
        local(face.a,tri.a)
        local(face.b,tri.b)
        local(face.c,tri.c)
        collisions++
        if(box.intersectsTriangle(tri))problems.add(id+' 车体或受电弓穿入护坡 '+Math.floor(s))
      }
      if(first.environment(d,opposite)!=='tunnel'){
        for(const house of plots.at(f.x,f.z)??[]){
          if(house.top>f.y-2.65 && house.bottom<f.y+7 && withinOutline(f.x,f.z,house.coords,3.8)){
            problems.add(id+' 桥面与建筑相交 '+Math.floor(s))
          }
        }
        for(const p of plants.at(f.x,f.z)??[]){
          if(p.y>f.y+6.2 || p.y+6.22<f.y-1.6)continue
          if(Math.hypot(p.x-f.x,p.z-f.z)<5.4)problems.add(id+' 边坡植被侵入轨道 '+Math.floor(s))
        }
      }
      probes++
    }
    let previous=back.frame(back.carCenter(r,0))
    for(let i=1;i<back.line.cars;i++){
      const next=back.frame(back.carCenter(r,i))
      const length=Math.hypot(next.x-previous.x,next.y-previous.y,next.z-previous.z)
      shortest=Math.min(shortest,length)
      longest=Math.max(longest,length)
      previous=next
    }
  }
  for(let d=pierPhase(first,28);d<=first.distanceAt(to);d+=28){
    if(!first.divided(d) || !regularPier(first,d))continue
    for(const site of pierSites(first,d,terrain,false)){
      supports++
      for(const offset of site.columns){
        const p=site.frame.local(offset,0)
        if(terrain.occupied(p.x,p.z,p.y,1.81))problems.add(id+' 分幅柱位靠近路面 '+first.chainage(site.at))
        for(const house of plots.at(p.x,p.z)??[]){
          if(house.bottom<p.y-1.65 && withinOutline(p.x,p.z,house.coords,1.55))problems.add(id+' 分幅柱穿过建筑 '+first.chainage(site.at))
        }
        columns++
      }
    }
  }
  assert(jointDrift<.001 && headingDrift<1e-7 && shortest>19.18 && longest<19.22)
  const row={id,from,to,faces,shrubs,probes,collisions,supports,columns,widest:+widest.toFixed(2),
    maximumDrift:+jointDrift.toFixed(6),shortest:+shortest.toFixed(4),longest:+longest.toFixed(4)}
  console.log(JSON.stringify(row))
  report.push(row)
}
if(problems.size)console.error([...problems].slice(0,12))
assert.equal(problems.size,0)
if(process.argv.includes('--report'))await Bun.write('docs/map-update/divided.json',JSON.stringify(report,null,2)+'\n')
console.log('分幅两股轨道、编组、山体、附加植被及桥墩净空检查通过')
