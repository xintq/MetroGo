#!/usr/bin/env bun
/** 3 号线车外看到的牛角沱下层车站。保留 OSM 1112279223 的完整占地，柱脚从三角网单独取高。 */
import {strict as assert} from 'node:assert'
import {join,resolve} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {RailFrame} from '../../../src/world/track'
import {crossingFrames,type CrossingRail} from '../../../src/world/railway-bridges'
import type {GeoTile} from '../../../src/world/street-projection'
import {NO_ROAD_PIER} from '../../../src/world/viaduct'
import {crossingScene,CrossingSpace,type CrossingScene} from '../crossing-space'
import {distribute,reserveSupports} from '../rail-supports'
import {Way} from '../rail-sites'
import {save} from '../level-tiles'
import {intersectTerrain} from '../terrain-intersection'
import {measurePlot} from '../footings'
import {roadPose} from '../../../src/world/road-flow'

type Hall=NonNullable<GeoTile['crossingStation']>
const root=resolve(process.env.METRO_DIR??'public/api')
const write=process.argv.includes('--write')
if(write)assert(![resolve('public/api'),resolve('dist/api')].includes(root),'只能对独立地图副本运行')
const file=join(root,'scenes/cq3.gz')
const scene=crossingScene('cq3')
const key='26081-13565'
const index=149
const tile=scene.tiles[key]
const feeder=tile.railBridges?.find(item=>item.ways[0]===825814199)
assert(feeder?.lower && feeder.ways[1]===825814197 && feeder.style==='beam')
const tip=crossingFrames(feeder).at(-1)!
const [,,a,b,c,d,e,f,g,h]=tile.b[index]
assert(a===3285.1 && b===-20464.2 && c===3332.7 && f===-20588.9)
const frame=new RailFrame(tip.x,tip.z,Math.atan2(a+g-c-e,b+h-d-f),tip.y-.08)
const cm=(n:number)=>Math.round(n*100)

// 选柱时暂时隐藏原矩形楼体。嘉陵江大桥第 6 个断面的原柱位与 2 号线列车相交，
// 用 street-piers.ts 按新股道重选。复测时直接对正式柱位做独立的距离检查。
tile.railBuildings=[index]
const avenue=scene.roads[35]
assert(avenue.name==='嘉陵江大桥' && avenue.points[33]===3106)
avenue.points[34]|=NO_ROAD_PIER
const space=new CrossingSpace('cq3',scene,feeder.at,900)
reserveSupports(space,scene,feeder.at,[feeder])
const overlap=intersectTerrain(scene.tiles)
const stats={pillars:0,stationTests:0,approachTests:0,minEmbed:Infinity,highestBearingRange:0,maxSpan:0,
  maxSlope:0,mainRoad:0,roadPierMargin:0,joinError:0}

const columns:Hall['columns']=[]
const foundation=tile.footings![index*2]*.01
for(let meter=14;meter<135;meter+=23){
  const bases=[]
  for(const side of [-4.6,8.35]){
    const center=frame.local(side,0,-meter)
    const ring=[[-1,-.93],[1,-.93],[1,.93],[-1,.93]].map(([x,z])=>frame.local(side+x,0,z-meter))
    const bearing=measurePlot(ring,overlap)
    assert(bearing.coverage>3.7)
    const foot=Math.floor((Math.min(foundation,bearing.min)-.67)*100)*.01
    const blocked=space.obstacles(center.x,center.z,1.56,foot,frame.y-6.25)
    assert.equal(blocked.size,0,'站房柱脚与周边结构相交 '+[...blocked].join('、'))
    stats.highestBearingRange=Math.max(stats.highestBearingRange,bearing.max-bearing.min)
    stats.minEmbed=Math.min(stats.minEmbed,bearing.min-foot)
    bases.push(foot)
    stats.pillars++
  }
  columns.push([meter,bases[0],bases[1]])
}

for(let depth=8;depth<=134;depth+=.5){
  for(let lateral=-9.2;lateral<=11.7;lateral+=.5){
    const p=frame.local(lateral,0,-depth)
    const hits=space.obstacles(p.x,p.z,.36,frame.y-6.25,frame.y+6.84)
    assert(hits.size===0,'站房与周围地物相交 '+[depth,lateral,...hits].join(' '))
    stats.stationTests++
  }
}

// 以旧跨线梁末端为原点，纵向为实测 2 号线往曾家岩的方向。
// 815816609 与 815816610 离站后逐渐分开，分别从滨江路的不同车道上方通过。
const axes=[
  [[-1.6,135.1],[-1.7,175.1],[-2.7,208.8],[-5.5,248.9],[-9,295.9],[-9.9,316.1],[-9.6,326],[-8.5,336.4],[-6.7,346.4],[-4.2,356.3],[-.9,366.3],[6.5,384.9],[129.4,663.2]],
  [[2.08,135.1],[2.5,312.6],[3.2,342.9],[4.9,357.7],[6.3,366],[8.4,374.1],[12.8,388.6],[24.4,416.3],[130.7,657.1]],
]
const tracks:CrossingRail[]=[]
for(const [side,coordinates] of axes.entries()){
  const route=new Way(coordinates)
  const rail:CrossingRail={name:'牛角沱站内单轨'+(side+1),style:'beam',ways:[815816609+side],
    at:feeder.at,gap:0,ends:['open','open'],points:[],piers:[]}
  for(let i=0;i<=142;i++){
    const step=route.sample(i*3)
    const {x,z}=frame.local(step.x,0,-step.z)
    const y=frame.y+Math.max(0,Math.min(1,(step.z-153)/130))*4.79+
      Math.max(0,Math.min(1,(step.z-380)/175))*4
    rail.points.push([cm(x),cm(y),cm(z)])
  }
  const spans=crossingFrames(rail)
  for(let i=1;i<spans.length;i++){
    const prior=spans[i-1],next=spans[i]
    const slope=Math.abs(next.y-prior.y)/Math.hypot(next.x-prior.x,next.z-prior.z)
    stats.maxSlope=Math.max(stats.maxSlope,slope)
    for(let k=0;k<8;k++){
      const t=k/8
      const x=prior.x+(next.x-prior.x)*t,z=prior.z+(next.z-prior.z)*t
      const y=prior.y+(next.y-prior.y)*t
      const obstacles=space.obstacles(x,z,1.68,y-1.5,y+4.9)
      assert(!obstacles.size,'站外单轨净空不足 '+[side,i,k,...obstacles].join(' '))
      stats.approachTests++
    }
  }
  distribute(rail,space)
  const points=[0,...rail.piers.map(r=>r[0]),rail.points.length-1]
  stats.maxSpan=Math.max(stats.maxSpan,...points.slice(1).map((v,i)=>(v-points[i])*3))
  assert(rail.piers[0][0]<=4 && points.at(-1)!-points.at(-2)!<=4)

  // 站内支承来自站厅横梁。钢轨从原梁端点连续通过车站，原梁至站房之间留出 8 米明段。
  const sign=side===0?-1:1
  const joint=tip.local(sign*feeder.gap*.5,0)
  const offset=sign*feeder.gap*.5
  const approach=[[cm(joint.x),cm(joint.y),cm(joint.z)]]
  for(let i=1;i<45;i++){
    const distance=i*135.1/45
    const x=offset+(coordinates[0][0]-offset)*i/45
    const p=frame.local(x,0,-distance)
    approach.push([cm(p.x),cm(frame.y),cm(p.z)])
  }
  for(const support of rail.piers)support[0]+=approach.length
  rail.points.unshift(...approach)
  const head=crossingFrames(rail)[0]
  stats.joinError=Math.max(stats.joinError,Math.hypot(head.x-joint.x,head.y-joint.y,head.z-joint.z))
  tracks.push(rail)
}
assert(stats.maxSlope<.045 && stats.maxSpan<=63 && stats.joinError<.009)
const hall:Hall={index,axis:[frame.x,frame.z,frame.yaw,frame.y],columns,tracks,
  bearingRange:Math.ceil(stats.highestBearingRange*100)*.01}

if(write){
  const district=JSON.parse(gunzipSync(await Bun.file(file).bytes()).toString()) as CrossingScene
  const output=district.tiles[key]
  output.crossingStation=hall
  output.b[index][1]=13.08
  if(output.terraces)delete output.terraces[index]
  ;(output.surveyed??={})[index]=[1112279223,'train_station']
  await save(file,new TextEncoder().encode(JSON.stringify(district)))
}else{
  assert.deepEqual(tile.crossingStation,hall)
  assert.equal(tile.b[index][1],13.08)
  assert(!tile.terraces?.[index])
  const support=avenue.pierSites?.[6]
  assert(support?.length===3,'上层嘉陵江大桥缺少避让单轨的柱位')
  const pillar=roadPose(avenue,support[0]*.01,support[1]*.01)
  stats.roadPierMargin=Math.min(...tracks.map(r=>new Way(r.points.map(([x,,z])=>[x*.01,z*.01])).nearest(pillar).distance))-.69-1.65
  assert(stats.roadPierMargin>.2)
}
// 在嘉陵江大桥中心线和两股单轨的实际平面交点取高，不能用站台水平面替代爬坡后的梁顶。
function crossingHeights(route:CrossingRail){
  const rail=crossingFrames(route)
  const street=avenue.points
  const hits:{streetAt:number;separation:number}[]=[]
  for(let i=5;i<street.length;i+=5){
    const x=street[i-5]*.01,z=street[i-3]*.01
    const u=street[i]*.01-x,v=street[i+2]*.01-z
    for(let j=1;j<rail.length;j++){
      const a=rail[j-1],b=rail[j]
      const dx=b.x-a.x,dz=b.z-a.z
      const determinant=u*dz-v*dx
      if(Math.abs(determinant)<1e-8)continue
      const s=((a.x-x)*dz-(a.z-z)*dx)/determinant
      const t=((a.x-x)*v-(a.z-z)*u)/determinant
      if(s<0 || s>=1 || t<0 || t>=1)continue
      const streetAt=(street[i-2]+s*(street[i+3]-street[i-2]))*.01
      const separation=roadPose(avenue,streetAt,0).y-a.y-t*(b.y-a.y)
      hits.push({streetAt,separation})
    }
  }
  assert.equal(hits.length,1,route.name+' 未找到唯一大桥交点')
  const {streetAt,separation}=hits[0]
  assert(separation>6.5,route.name+' 上方桥路高差不足')
  return {streetAt:+streetAt.toFixed(3),separation:+separation.toFixed(3)}
}
const crossings=tracks.map(crossingHeights)
stats.mainRoad=Math.min(...crossings.map(hit=>hit.separation))
for(const property of Object.keys(stats) as (keyof typeof stats)[])stats[property]=Math.round(stats[property]*10000)/10000
console.log('牛角沱下层站厅及双股跨线梁',JSON.stringify(stats))
if(process.argv.includes('--report')){
  assert(!write)
  await Bun.write('docs/station-relief/niujiaotuo.json',JSON.stringify({...stats,crossings},null,2)+'\n')
}
