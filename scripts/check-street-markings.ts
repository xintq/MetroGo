#!/usr/bin/env bun
/** 直接读取上传到显卡的路面属性，检查分段标线、回车半径及两侧的泊位。 */
import {strict as assert} from 'node:assert'
import {Group,Mesh,type BufferGeometry} from 'three'
import {lines} from '../src/game/network'
import type {StreetPlan} from '../src/world/road-plan'
import {buildStreets,edgeAt,type Road} from '../src/world/roads'
import {Materials,release} from '../src/world/primitives'
import {cacheStreets,streetScene} from './geo/road_surface/rendered'
import {SpatialGrid} from './geo/chongqing/clearance'

interface Sample {
  row:number
  x:number
  y:number
  z:number
  u:number
  v:number
  kind:'street'|'parking'|'turning_circle'|'turning_loop'
  error:number
  height?:number
  fade?:number
  coverage?:number
  expected?:number
}

function probes(roads:Road[],areas:NonNullable<StreetPlan['endAreas']>,stripes:NonNullable<StreetPlan['stripes']>){
  const samples:Sample[]=[]
  for(const area of areas){
    const road=roads[area.row]
    const end=edgeAt(road,area.end?road.points.length/5-1:0)
    const orientation=area.end || area.role==='parking'?1:-1
    const a=orientation*end.rightX,b=orientation*end.rightZ
    const add=(u:number,v:number,y:number)=>{
      samples.push({row:area.row,x:end.x+a*u+b*v,z:end.z+b*u-a*v,y,u,v,kind:area.role,error:Infinity})
    }
    if(area.role==='parking'){
      assert.equal(road.name,'巴同路')
      assert.equal(area.way,1083078605)
      assert.equal(area.spaces,42)
      assert(Math.abs(road.width*.5-area.half)<.001)
      assert(Math.abs(2*area.length/area.spaces-2.6)<.001)
      for(let j=0;j<=area.spaces;j++){
        const d=area.first+j*area.length/area.spaces
        let k=1
        while(road.points[5*k+3]*.01<d)k++
        const start=edgeAt(road,k-1),stop=edgeAt(road,k)
        const y=start.y+(stop.y-start.y)*(d-start.distance)/(stop.distance-start.distance)
        for(const lateral of [.19,1.52,2.77,4.08,area.depth]){
          for(const sign of [-1,1])add(sign*(area.half+lateral),d,y)
        }
      }
    }else{
      assert(area.node>0 && area.radius>road.width*.5+1.2)
      add(0,0,end.y)
      for(const r of [.32,.71,.96]){
        for(let i=0;i<64;i++){
          const angle=2*Math.PI*i/64
          add(Math.cos(angle)*r*area.radius,Math.sin(angle)*r*area.radius,end.y)
        }
      }
    }
  }
  let previous:Road|undefined
  let group=-1
  let distance=0
  let namedBridges=0
  for(const [row,first,shift,head,tail] of stripes){
    const road=roads[row]
    assert(road.street?.stripe)
    if(head){
      assert(previous?.street?.stripe?.[2] && group===first && distance===shift)
      assert(previous.points.at(-5)===road.points[0] && previous.points.at(-3)===road.points[2])
      assert(Math.abs(previous.points.at(-4)!-road.points[1])<1.5)
      assert(previous.one===road.one && previous.rank===road.rank &&
        previous.lanes===road.lanes && previous.width===road.width)
      if(previous.name!==road.name){
        assert(previous.bridge!==road.bridge,'普通路口不能因名称相近而延续标线')
        namedBridges++
      }
    }else{
      assert(!previous?.street?.stripe?.[2] && first===row && shift===0)
      group=first
    }
    previous=road
    distance=shift+road.points.at(-2)!
    const n=road.points.length/5
    for(const direction of [1,-1]){
      if(direction>0?!head:!tail)continue
      const end=edgeAt(road,direction>0?0:n-1)
      const next=edgeAt(road,direction>0?1:n-2)
      for(const d of [.14,1.4,3.8]){
        const t=Math.min(.91,d/Math.abs(next.distance-end.distance))
        const x=end.x+(next.x-end.x)*t,y=end.y+(next.y-end.y)*t,z=end.z+(next.z-end.z)*t
        const v=shift*.01+end.distance+t*(next.distance-end.distance)
        const outer=road.street?.outside??0
        const [before,after]=road.street?.fadeRange??[outer&1?0:83,outer&2?0:83]
        const meter=v-shift*.01
        const expected=Math.min(1,(before+meter)/83,(after+road.points.at(-2)!*.01-meter)/83)
        samples.push({row,x,y,z,u:0,v,kind:'street',expected,error:Infinity})
      }
    }
  }
  assert(!previous?.street?.stripe?.[2])
  return {samples,namedBridges}
}

interface RoadMaterials {
  vertices:number
  median:number
  approach:number
  gravel:number
  invalid:number
}

function measure(geometry:BufferGeometry,grid:SpatialGrid<Sample>,materials:RoadMaterials){
  const points=geometry.getAttribute('position'),indices=geometry.getIndex()!
  const bay=geometry.getAttribute('bay')
  const stripe=geometry.getAttribute('stripes')
  const coverage=geometry.getAttribute('coverage')
  const uv=geometry.getAttribute('uv')
  const detail=geometry.getAttribute('edgeInfo')
  assert(detail.normalized && detail.itemSize===2 && detail.count===points.count)
  for(let i=0;i<points.count;i++){
    const rank=stripe.getZ(i)
    if(rank<0)materials.gravel++
    if(detail.getY(i)){
      materials.median++
      // 只允许在单行主路的左侧路缘延伸分隔线，不能绕到支路或切过车道。
      if(rank<3 || stripe.getY(i)<=0 || Math.abs(uv.getX(i)+stripe.getX(i))>.0301)materials.invalid++
    }
    if(detail.getX(i)){
      materials.approach++
      if(Math.abs(stripe.getW(i))>1)materials.invalid++
    }
    if(coverage && !(coverage.getX(i)>=0 && coverage.getX(i)<=1))materials.invalid++
  }
  materials.vertices+=points.count
  for(let i=0;i<indices.count;i+=3){
    const a=indices.getX(i),b=indices.getX(i+1),c=indices.getX(i+2)
    const x=points.getX(a),z=points.getZ(a)
    const nearby=grid.at(x,z)
    if(!nearby)continue
    const dx=points.getX(b)-x,dz=points.getZ(b)-z,ex=points.getX(c)-x,ez=points.getZ(c)-z
    const det=dx*ez-ex*dz
    if(Math.abs(det)<1e-8)continue
    for(const sample of nearby){
      const u=((sample.x-x)*ez-(sample.z-z)*ex)/det
      const v=((sample.z-z)*dx-(sample.x-x)*dz)/det
      if(u<-.00001 || v<-.00001 || u+v>1.00001)continue
      const w=1-u-v
      const y=w*points.getY(a)+u*points.getY(b)+v*points.getY(c)
      if(Math.abs(y-sample.y)>2.35)continue
      const street=sample.kind==='street'
      if(!street){
        if(!bay)continue
        const weight=w*bay.getW(a)+u*bay.getW(b)+v*bay.getW(c)
        const radius=w*bay.getZ(a)+u*bay.getZ(b)+v*bay.getZ(c)
        if((sample.kind==='parking'?-weight:weight)<.999)continue
        if((sample.kind==='turning_loop')!==(radius<0))continue
      }
      const attr=street?uv:bay
      const across=w*attr.getX(a)+u*attr.getX(b)+v*attr.getX(c)
      const along=w*attr.getY(a)+u*attr.getY(b)+v*attr.getY(c)
      const error=Math.hypot(across-sample.u,along-sample.v)
      if(error>=sample.error)continue
      sample.error=error
      sample.height=y
      sample.fade=w*stripe.getW(a)+u*stripe.getW(b)+v*stripe.getW(c)
      sample.coverage=coverage?w*coverage.getX(a)+u*coverage.getX(b)+v*coverage.getX(c):1
    }
  }
}

const options=process.argv.slice(2)
const selected=options.filter(value=>!value.startsWith('--'))
const records=[]
for(const line of lines){
  if(selected.length && !selected.includes(line.id))continue
  if(line.stations.every(s=>s.type==='tunnel'))continue
  const scene=await streetScene(line.id,process.env.METRO_SCENES_IN??'public/api/scenes',process.env.METRO_PAVING??'public/api/paving')
  const {roads,tiles,endAreas,stripes}=scene
  const materials=new Materials()
  cacheStreets(materials,roads)
  const {samples,namedBridges}=probes(roads,endAreas,stripes)
  const surface:RoadMaterials={vertices:0,median:0,approach:0,gravel:0,invalid:0}
  const areas=samples.filter(row=>row.kind!=='street')
  const seam=samples.filter(row=>row.kind==='street')
  const grid=new SpatialGrid<Sample>(16)
  for(const spot of samples)grid.insert(spot,spot.x,spot.z,spot.x,spot.z,18)
  for(const tile of Object.values(tiles)){
    const group=new Group()
    buildStreets(group,materials,tile,roads,true,false)
    for(const mesh of group.children){
      if(mesh instanceof Mesh && mesh.name==='沿线实景路网'){
        measure(mesh.geometry,grid,surface)
        mesh.geometry.dispose()
      }
    }
    release(group)
  }
  materials.dispose()
  const missing=areas.filter(s=>s.error>.028)
  const unpainted=seam.filter(s=>s.error>1.1 || (s.fade??1)>.78)
  const fades=seam.filter(s=>s.expected!<1)
  const discontinuous=seam.filter(s=>Math.abs(s.expected!-(s.coverage??0))>.03)
  const spaces=endAreas.reduce((n,r)=>n+(r.role==='parking'?r.spaces:0),0)
  const readout={id:line.id,areas:endAreas.length,spaces,probes:areas.length,...surface,
    joins:stripes.filter(s=>s[3]>0).length,namedBridges,stripeSamples:seam.length,missing:missing.length,
    unpainted:unpainted.length,fadeSamples:fades.length,discontinuous:discontinuous.length,
    examples:[...missing.slice(0,3),...unpainted.slice(0,3),...discontinuous.slice(0,3)]}
  records.push(readout)
  console.log(JSON.stringify(readout))
}
const total={areas:0,spaces:0,probes:0,joins:0,namedBridges:0,stripeSamples:0,missing:0,unpainted:0,
  fadeSamples:0,discontinuous:0,vertices:0,median:0,approach:0,gravel:0,invalid:0}
for(const row of records)for(const key of Object.keys(total) as (keyof typeof total)[])total[key]+=row[key]
console.log(JSON.stringify(total))
assert(!total.missing && !total.unpainted && !total.discontinuous,'回车场、泊位、连续路段标线或渐隐区不完整')
assert(total.invalid===0,'路缘标线、洞口明暗或地图边界属性有误')
if(!selected.length){
  assert(total.joins>0 && total.spaces===42 && total.areas>1 && total.namedBridges>0)
  assert(total.median>0 && total.approach>0 && total.gravel>0 && records.every(row=>row.vertices>0))
  if(options.includes('--report'))await Bun.write('docs/road-network/markings.json',JSON.stringify({total,records},null,2)+'\n')
}
