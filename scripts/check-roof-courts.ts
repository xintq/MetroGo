#!/usr/bin/env bun
/** 复测五一广场的分层地基、庭院顶板、住宅首层和上下两层便道。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {Group,Mesh,Raycaster,Vector3} from 'three'
import {buildingPlots} from '../src/world/building-plots'
import {buildRoofCourts,housingFloor} from '../src/world/roof-courts'
import {Materials,release} from '../src/world/primitives'
import {edgeAt,type Road} from '../src/world/roads'
import {stationRoads,type RoadSurface} from '../src/world/station-roads'
import type {GeoTile} from '../src/world/street-projection'
import {withinOutline} from './geo/chongqing/clearance'
import {intersectTerrain} from './geo/terrain-intersection'
import {asPoints,measurePlot} from './geo/footings'

const root=process.env.METRO_DIR??'public/api'
const reports=[]
const material=new Materials()
const up=new Vector3(0,1,0)
const ray=new Raycaster()
for(const site of ['dl201',430,431,432]){
  const resource=join(root,typeof site==='string'?'scenes':'places',site+'.gz')
  const {tiles,roads}=JSON.parse(gunzipSync(await Bun.file(resource).bytes()).toString()) as
    {tiles:Record<string,GeoTile>;roads?:Road[]}
  const tile=Object.values(tiles).find(t=>t.courts)
  assert(tile?.courts && tile.courts.length===3)
  const {courts}=tile
  const area=intersectTerrain(tiles)
  const group=new Group()
  buildRoofCourts(group,material,courts,false,false,tile.stationDecks)
  group.updateMatrixWorld(true)
  const model=group.getObjectByName('沁园住宅和庭院顶板') as Mesh
  const vertices=model.geometry.getAttribute('position')
  assert(vertices.count>100 && model.geometry.index)
  const stats={site,supports:0,wallSections:0,towers:0,roofGardens:0,measured:0,roadPoints:0,
    lowestRoadClearance:Infinity,lowestEmbedment:Infinity,maxVertexGap:0,rampEnds:0}
  const foundations=[...buildingPlots(tile)]
  let start=0
  function confirmShell(outline:number[],bottom:number,top:number){
    for(let i=0;i<outline.length;i+=2){
      for(const [delta,y] of [top,bottom].entries()){
        const vertex=start+i+delta
        const error=Math.hypot(vertices.getX(vertex)-outline[i],vertices.getY(vertex)-y,vertices.getZ(vertex)-outline[i+1])
        stats.maxVertexGap=Math.max(stats.maxVertexGap,error)
        stats.measured++
      }
    }
    start+=outline.length*3
  }
  for(const court of courts){
    const ceiling=court.top-court.thickness
    confirmShell(court.outline,ceiling,court.top)
    for(const i of court.pads){
      const plots=foundations.filter(p=>p.index===i)
      assert(plots.length)
      for(const plot of plots){
        assert(plot.height>0 && Math.abs(plot.base+plot.height-ceiling-.04)<.0001)
        const surface=measurePlot(asPoints([0,0,...plot.coords]),area)
        assert(surface.min>plot.bottom+.37 && surface.max<plot.base-.19)
        assert(Math.abs(surface.coverage-surface.area)<.002)
        stats.lowestEmbedment=Math.min(stats.lowestEmbedment,surface.min-plot.bottom)
        stats.wallSections++
      }
      stats.supports++
    }
    for(const building of court.towers){
      confirmShell(building.outline,court.top,court.top+building.storeys*housingFloor)
      for(let i=0;i<building.outline.length;i+=2){
        assert(withinOutline(building.outline[i],building.outline[i+1],court.outline,.008))
      }
      stats.towers++
    }
    for(const [x,z] of court.gardens){
      assert(withinOutline(x,z,court.outline,0))
      assert(!court.towers.some(house=>withinOutline(x,z,house.outline,4)))
      stats.roofGardens++
    }
  }
  assert.equal(stats.towers,10)
  assert.equal(stats.supports,7)
  assert.equal(start,vertices.count)
  assert(stats.maxVertexGap<.001)
  const padRows=tile.courts.flatMap(court=>court.pads.map(index=>tile.b[index].slice(2)))
  const centerX=courts[0].outline[0]+90,centerZ=courts[0].outline[1]+85
  function inspect(x:number,y:number,z:number){
    if(Math.abs(x-centerX)>115 || Math.abs(z-centerZ)>125)return
    assert(!padRows.some(outline=>withinOutline(x,z,outline,.04)),site+' 车库墙体与路面相交 '+[x,z])
    const deck=courts.find(court=>withinOutline(x,z,court.outline,0))
    if(!deck)return
    ray.set(new Vector3(x,y,z),up)
    const result=ray.intersectObject(model,false)[0]
    assert(result && Math.abs(result.point.y-deck.top+deck.thickness)<.004,site+' 车道上方缺少连廊或庭院 '+[x,y,z,deck.way,result?.point.y])
    assert(result.distance>4.45,site+' 庭院梁底净空不足 '+[x,z,result.distance])
    stats.roadPoints++
    stats.lowestRoadClearance=Math.min(stats.lowestRoadClearance,result.distance)
  }
  if(roads){
    for(const road of roads){
      if(road.retired || road.bridge)continue
      for(let i=1;i<road.points.length/5;i++){
        const a=edgeAt(road,i-1),b=edgeAt(road,i)
        if(Math.abs(a.x-centerX)>155 || Math.abs(a.z-centerZ)>155)continue
        const n=Math.ceil(Math.hypot(a.x-b.x,a.z-b.z)/.5)
        for(let j=0;j<=n;j++){
          const t=j/n
          for(const side of [-.99,-.5,0,.5,.99]){
            const x=(a.x+a.rightX*a.half*side)*(1-t)+(b.x+b.rightX*b.half*side)*t
            const z=(a.z+a.rightZ*a.half*side)*(1-t)+(b.z+b.rightZ*b.half*side)*t
            inspect(x,a.y*(1-t)+b.y*t,z)
          }
        }
      }
    }
    for(const [i,index] of [1318,1319].entries()){
      const ramp:Road=roads[index]
      const end=edgeAt(ramp,ramp.points.length/5-1)
      assert(ramp.bridge && Math.abs(end.y-courts[i].top)<.01)
      assert(courts[i].entrances.some(([x,z])=>Math.hypot(x-end.x,z-end.z)<.05))
      stats.rampEnds++
    }
  }else{
    assert.equal(tile.stationDecks?.length,2)
    for(const [i,deck] of tile.stationDecks!.entries()){
      const end=edgeAt(deck,deck.points.length/5-1)
      assert(Math.abs(end.y-courts[i].top)<.01)
      assert(courts[i].entrances.some(([x,z])=>Math.hypot(x-end.x,z-end.z)<.01))
      stats.rampEnds++
    }
    // 鸟瞰路面沿地形三角形裁切，用实际顶点和面心复测。上层便道不计入下方道路。
    const surface:RoadSurface={xyz:[],uv:[],lanes:[],indices:[]}
    stationRoads(tiles,surface)
    const {xyz,indices}=surface
    for(let i=0;i<xyz.length;i+=3)inspect(xyz[i],xyz[i+1],xyz[i+2])
    for(let i=0;i<indices.length;i+=3){
      const a=indices[i]*3,b=indices[i+1]*3,c=indices[i+2]*3
      inspect((xyz[a]+xyz[b]+xyz[c])/3,(xyz[a+1]+xyz[b+1]+xyz[c+1])/3,(xyz[a+2]+xyz[b+2]+xyz[c+2])/3)
    }
  }
  assert(stats.roadPoints>500)
  model.geometry.dispose()
  release(group)
  const summary={...stats,lowestRoadClearance:+stats.lowestRoadClearance.toFixed(3),
    maxVertexGap:+stats.maxVertexGap.toFixed(6),lowestEmbedment:+stats.lowestEmbedment.toFixed(4)}
  console.log('沁园上下层复核',JSON.stringify(summary))
  reports.push(summary)
}
material.dispose()
if(process.argv.includes('--report'))await Bun.write('docs/station-relief/courts.json',JSON.stringify(reports,null,2)+'\n')
