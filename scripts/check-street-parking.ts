#!/usr/bin/env bun
/** 从游戏模型读取泊位、小客车底盘和轮胎，在实际上传的停车场三角面上逐点复核。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {BufferGeometry,Float32BufferAttribute,Group,InstancedMesh,Matrix4,Mesh,Vector3} from 'three'
import {lines} from '../src/game/network'
import {parkedVehicles} from '../src/world/parking'
import {Materials,release} from '../src/world/primitives'
import {WheelContact} from '../src/world/road-contact'
import type {StreetPlan} from '../src/world/road-plan'
import {areaOf} from '../src/world/street-data'
import {groundPatch,type StreetGround} from '../src/world/street-grounds'
import type {GeoTile} from '../src/world/street-projection'

const api=process.env.METRO_DIR??'public/api'
const materials=new Materials()
const records:ReturnType<typeof measure>[]=[]
const totals={lots:0,bays:0,parallel:0,cars:0,wheels:0,vertices:0,failures:0}
let lowest=Infinity,highest=-Infinity

function measure(key:string,site:StreetGround){
  const {bays,parked}=site
  assert(bays?.length&&parked,key+' 缺少停车布局')
  const data=groundPatch(site,site.frame,'parking')
  const lot=new BufferGeometry()
  lot.setAttribute('position',new Float32BufferAttribute(data.xyz,3))
  lot.setIndex(data.faces)
  const group=new Group()
  const surface=new Mesh(lot,materials.flat)
  surface.name='沿线实景路网'
  group.add(surface)
  const heights=new WheelContact()
  heights.add(key,group)
  parkedVehicles(group,materials,[site],false)
  const mesh=group.children.find(c=>c instanceof InstancedMesh) as InstancedMesh|undefined
  assert.equal(mesh?.count??0,parked.length)
  const [ox,oz,u,v]=site.frame
  const record={key,way:site.way,bays:bays.length,parallel:bays.filter(r=>Math.abs(r[2])===2).length,
    cars:parked.length,wheels:0,vertices:0,failures:0,maxGap:0}
  const matrix=new Matrix4(),point=new Vector3()
  for(let i=0;i<parked.length;i++){
    mesh!.getMatrixAt(i,matrix)
    const [s,t,side]=bays[parked[i][0]]
    const parallel=Math.abs(side)===2
    const vertices=mesh!.geometry.getAttribute('position')
    const contacts=new Set<number>()
    for(let j=0;j<vertices.count;j++){
      point.fromBufferAttribute(vertices,j)
      const {x,y,z}=point
      point.applyMatrix4(matrix)
      const ds=(point.x-ox)*u+(point.z-oz)*v-s*.001
      const dt=(point.z-oz)*u-(point.x-ox)*v-t*.001
      if(Math.abs(ds)>(parallel?3.1:1.3)||Math.abs(dt)>(parallel?1.3:2.6))record.failures++
      const floor=heights.height(point.x,point.z,point.y)
      assert(floor!==undefined,key+' 车身离开铺装')
      const gap=point.y-floor
      if(gap<-.00001)record.failures++
      if(Math.abs(y)<1e-6){
        const wheel=(x<0?0:1)+(z<0?0:2)
        contacts.add(wheel)
        if(gap>.012)record.failures++
        lowest=Math.min(lowest,gap)
        highest=Math.max(highest,gap)
        record.maxGap=Math.max(record.maxGap,gap)
      }
    }
    assert.equal(contacts.size,4)
    record.wheels+=contacts.size
    record.vertices+=vertices.count
  }
  record.maxGap=+record.maxGap.toFixed(6)
  if(record.failures)console.error('车轮或车身越界',record)
  totals.lots++
  for(const name of ['bays','parallel','cars','wheels','vertices','failures'] as const)totals[name]+=record[name]
  heights.remove(key)
  release(group)
  lot.dispose()
  return record
}

const exposed=lines.filter(line=>line.stations.some(stop=>stop.type!=='tunnel'))
const stations=new Set<number>()
for(const line of exposed){
  for(const stop of line.stations)if(stop.type!=='tunnel')stations.add(areaOf(line,stop).point)
}
for(const folder of ['paving','places']){
  const keys=folder==='paving'?exposed.map(line=>line.id):Array.from(stations,String)
  for(const key of keys){
    const file=Bun.file(join(api,folder,key+'.gz'))
    const raw=JSON.parse(new TextDecoder().decode(Bun.gunzipSync(await file.bytes())))
    const sites=folder==='paving'?Object.values((raw as StreetPlan).sites??{}):
      Object.values(raw.tiles as Record<string,GeoTile>).map(tile=>tile.streetSites)
    for(const entry of sites)for(const site of entry?.grounds??[]){
      if(site.kind==='parking')records.push(measure(key,site))
    }
  }
}
materials.dispose()
const result={lines:exposed.length,stations:stations.size,totals,minGap:+lowest.toFixed(6),maxGap:+highest.toFixed(6)}
console.log(JSON.stringify(result))
for(const key of ['dl202','456']){
  const terrace=records.find(r=>r.key===key&&r.way===-925497434)
  assert(terrace&&terrace.bays===10&&terrace.cars>0,'学苑广场路端停车场未正确放置')
}
assert.equal(totals.failures,0,'停车场的轮胎离地、车身越界或陷入车场')
if(process.argv.includes('--report')){
  await Bun.write('docs/road-network/parking.json',JSON.stringify({...result,records},null,2)+'\n')
}
