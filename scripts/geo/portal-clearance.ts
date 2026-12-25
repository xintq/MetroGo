/** 刘家坪洞口有三层。覆土和道路在平面上本来就重合，需逐个比较重合区顶点的高程。 */
import {strict as assert} from 'node:assert'
import {Vector3} from 'three'
import {cross,type Location} from '../../src/world/terrain-grid'
import {approachSlope} from '../../src/world/approach-slope'
import {RoadSpace} from '../../src/world/viaduct'
import {BLOCK} from '../../src/world/infrastructure'
import {edgeAt,Pavement} from '../../src/world/roads'
import {crossingDepth,crossingFrames,type CrossingRail} from '../../src/world/railway-bridges'
import type {Track} from '../../src/world/track'
import {SpatialGrid} from './chongqing/clearance'
import {clip} from './terrain-intersection'
import type {CrossingScene} from './crossing-space'

type Face=[Vector3,Vector3,Vector3]

function height([a,b,c]:Face,p:Location){
  return (a.y*cross(b,c,p)+b.y*cross(c,a,p)+c.y*cross(a,b,p))/cross(a,b,c)
}

function separate(under:Face[],over:Face[],limit:number){
  const grid=new SpatialGrid<Face>(8)
  let padding=0
  for(const [a,b,c] of under){
    padding=Math.max(padding,Math.abs(a.x-b.x),Math.abs(a.z-b.z),Math.abs(a.x-c.x),Math.abs(a.z-c.z))
  }
  for(const [a,b,c] of over){
    const sign=cross(a,b,c)
    if(Math.abs(sign)<1e-8)continue
    grid.insert(sign>0?[a,b,c]:[a,c,b],Math.min(a.x,b.x,c.x),Math.min(a.z,b.z,c.z),
      Math.max(a.x,b.x,c.x),Math.max(a.z,b.z,c.z),padding)
  }
  let minimum=Infinity,contacts=0
  for(const bottom of under){
    if(Math.abs(cross(...bottom))<1e-8)continue
    for(const top of grid.at(bottom[0].x,bottom[0].z)??[]){
      const [a,b,c]=top
      let overlap=clip(bottom,a,b)
      if(overlap.length<3)continue
      overlap=clip(overlap,b,c)
      if(overlap.length<3)continue
      overlap=clip(overlap,c,a)
      if(overlap.length<3)continue
      for(const point of overlap){
        minimum=Math.min(minimum,height(top,point)-height(bottom,point))
        contacts++
      }
    }
  }
  assert(contacts>0 && minimum>limit,'刘家坪洞口分层不足 '+minimum+' 米，交点数 '+contacts)
  return {contacts,minimum:+minimum.toFixed(4)}
}

export function portalClearance(track:Track,scene:CrossingScene,rail:CrossingRail){
  assert.equal(rail.ways[0],555489352)
  const terrain=new RoadSpace(scene.roads,scene.tiles)
  const soil:Face[]=[],asphalt:Face[]=[],underside:Face[]=[]
  const approach=[track.distanceAt(5290),track.distanceAt(5610)]
  const first=Math.floor(Math.min(...approach)/BLOCK)
  const last=Math.ceil(Math.max(...approach)/BLOCK)
  for(let n=first;n<=last;n++){
    const shape=approachSlope(track,n*BLOCK,BLOCK,terrain)
    if(!shape)continue
    const geo=shape.geometry
    const index=geo.getIndex()!,position=geo.getAttribute('position')
    const point=(i:number)=>new Vector3().fromBufferAttribute(position,index.getX(i))
    for(let i=0;i<index.count;i+=3)soil.push([point(i),point(i+1),point(i+2)])
    geo.dispose()
  }
  // 810483252 在重庆 6 号线场景内对应地面街道 2909，取游戏实际路缘和对角线。
  const road=scene.roads[2909]
  assert(!road.retired && !road.bridge && road.width===7.12)
  const surface=new Pavement()
  for(let i=0;i<road.points.length/5;i++)surface.append(edgeAt(road,i),road.lanes,road.rank,i===0)
  const at=(i:number)=>new Vector3().fromArray(surface.xyz,surface.indices[i]*3)
  for(let i=0;i<surface.indices.length;i+=3)asphalt.push([at(i),at(i+1),at(i+2)])

  // 梁底按全桥面宽度保守外包，连两边挑出的薄翼板也按最厚的梁体处理。
  const frames=crossingFrames(rail)
  const depth=crossingDepth(rail.style)
  const half=rail.gap*.5+2.33
  for(let i=1;i<frames.length;i++){
    const a=frames[i-1].local(-half,-depth),b=frames[i-1].local(half,-depth)
    const c=frames[i].local(-half,-depth),d=frames[i].local(half,-depth)
    underside.push([a,b,c],[c,b,d])
  }
  return {roadAboveSoil:separate(soil,asphalt,.04),bridgeAboveSoil:separate(soil,underside,0),
    bridgeAboveRoad:separate(asphalt,underside,4.5)}
}
