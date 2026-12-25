#!/usr/bin/env bun
/** 直接读取游戏的模型矩阵，核对车辆段、临坡大屋面、岸边码头与实际地面的位置。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {Group,InstancedMesh,Matrix4,Mesh,Raycaster,ShapeUtils,Vector2,Vector3} from 'three'
import {buildingFootprints} from '../src/world/building-plots'
import {buildBerths} from '../src/world/berths'
import {depotWall} from '../src/world/transport-hall'
import {Batch,Materials,release} from '../src/world/primitives'
import {terrainHeight,type GeoTile} from '../src/world/street-projection'
import {riverBanks} from '../src/world/river-city'
import {Track} from '../src/world/track'
import {fullTrip} from '../src/game/network'
import {Train} from '../src/game/train'
import {withinOutline} from './geo/chongqing/clearance'
import {type Road} from '../src/world/roads'

const root=process.env.METRO_DIR??'public/api'
type District={tiles:Record<string,GeoTile>;roads:Road[]}
type Berth=NonNullable<GeoTile['berths']>[number]
async function load(id:string|number){
  const folder=typeof id==='string'?'scenes':'places'
  return JSON.parse(gunzipSync(await Bun.file(join(root,folder,id+'.gz')).bytes()).toString()) as District
}
const docks={masked:0,pontoons:0,walkways:0,piers:0,columns:0,landings:0,railChecks:0,
  maxJoint:0,smallestFootDepth:Infinity,maxWalkGrade:0}
const map=new Set<number>()
const sites:{line:string;area:number;way:number;height:number;floor:number[];rise:number[];gates?:number}[]=[]
const material=new Materials()
const transform=new Matrix4()
const position=new Vector3()
const dimensions=new Vector3()
const at=(mesh:InstancedMesh,i:number)=>{
  mesh.getMatrixAt(i,transform)
  dimensions.setFromMatrixScale(transform)
  position.setFromMatrixPosition(transform)
}

function checkWorkshop(outline:number[],base:number,height:number,expected:number){
  const body=new Group()
  const b=new Batch(material)
  const corners:Vector2[]=[]
  for(let i=0;i<outline.length;i+=2)corners.push(new Vector2(outline[i],outline[i+1]))
  assert.equal(corners.length,4)
  for(const [i,p] of corners.entries()){
    depotWall(b,p,corners[(i+1)%4],base,height,ShapeUtils.isClockWise(corners),false,false)
  }
  b.finish(body)
  let count=0
  for(const mesh of body.children){
    if(!(mesh instanceof InstancedMesh) || mesh.geometry!==material.box)continue
    for(let i=0;i<mesh.count;i++){
      at(mesh,i)
      if(Math.abs(dimensions.y-6.05)>.001 || Math.abs(dimensions.z-.38)>.001)continue
      assert(Math.abs(position.y-base-3.025)<.001)
      assert(withinOutline(position.x,position.z,outline,.21))
      count++
    }
  }
  release(body)
  assert.equal(count,expected,'入库股道与库门数不符')
  return count
}

const references:[string,number,number,number,number,number?][]=[
  ['cq4',569,1066841328,14,.32,4],['cq4',569,658745474,14,.55,14],
  ['cq6',619,486221629,25,4.1],['cq6',619,486221622,158,10.3],
  ['dl202',460,219328459,14,4.6],['cq3',544,703447513,3.2,4.5],['cq5',610,736571421,14,7.3],
]
for(const [line,area,way,height,limit,doors] of references){
  const floor:number[]=[],rise:number[]=[]
  let gates:number|undefined
  for(const code of [line,area]){
    const {tiles}=await load(code)
    const matches=Object.values(tiles).flatMap(tile=>Object.entries(tile.surveyed??{})
      .filter(([,label])=>label[0]===way).map(([row])=>[tile,Number(row)] as const))
    assert.equal(matches.length,1,code+' 缺少楼栋 '+way)
    const [tile,index]=matches[0]
    const [ground,h,...ring]=tile.b[index]
    const levels=tile.footings!
    const range=(levels[2*index+1]-levels[2*index])*.01
    floor.push(ground)
    rise.push(+range.toFixed(2))
    assert.equal(height,h)
    assert(range<=limit,code+' '+way+' 场坪高差异常 '+range)
    if(doors){
      assert(!tile.terraces?.[index],code+' 库房应为连续屋面')
      gates=checkWorkshop(ring,levels[2*index+1]*.01+.2,h,doors)
    }
  }
  assert(Math.abs(floor[0]-floor[1])<.05,line+' 楼栋中心在驾驶与鸟瞰中不一致')
  sites.push({line,area,way,height,floor,rise,gates})
}

function inspectPier(group:Group,dock:Berth,scene:District){
  const hull=group.getObjectByName('高桩承台') as Mesh
  assert(hull?.geometry.index)
  const outline=dock.points.flatMap(([x,,z])=>[x,z])
  const ray=new Raycaster()
  const down=new Vector3(0,-1,0)
  for(const mesh of group.children){
    if(!(mesh instanceof InstancedMesh) || mesh.geometry!==material.cylinder)continue
    for(let i=0;i<mesh.count;i++){
      at(mesh,i)
      if(dimensions.y<5)continue
      const {x,y,z}=position
      const base=y-dimensions.y*.5
      const top=y+dimensions.y*.5
      const ground=terrainHeight(scene.tiles,x,z)
      const depth=Math.min(ground,dock.level)-base
      docks.smallestFootDepth=Math.min(docks.smallestFootDepth,depth)
      assert(depth>.1,'码头桩脚外露 '+[x,z,base,ground])
      assert(withinOutline(x,z,outline,0),'码头桩柱超过平台范围')
      ray.set(new Vector3(x,250,z),down)
      const hit=ray.intersectObject(hull,false)[0]
      assert(hit,'承台缺少顶面')
      const gap=hit.point.y-top
      // 上方另有横梁，顶面低于铺装约 2.3 米。检查桩柱、横梁和承台能相接。
      assert(gap>1.3 && gap<3.12,'承台与高桩断开 '+[i,gap])
      docks.maxJoint=Math.max(docks.maxJoint,Math.abs(gap-2.3))
      docks.columns++
    }
  }
}

function inspectDock(source:Berth,scene:District,track:Track){
  const wet=riverBanks(track.rivers)
  for(const [i,[x,y,z]] of source.points.entries()){
    if(source.kind==='pontoon'){
      assert(wet(x,-Infinity,z) && Math.abs(y-source.level-1.2)<.01)
    }
    if(source.kind==='walk' && i){
      const [a,b,c]=source.points[i-1]
      const grade=Math.abs(y-b)/Math.hypot(x-a,z-c)
      assert(grade<.2,'栈桥接岸坡度过大')
      docks.maxWalkGrade=Math.max(grade,docks.maxWalkGrade)
    }
    if(!wet(x,-Infinity,z) && source.kind!=='pontoon'){
      const h=terrainHeight(scene.tiles,x,z)
      assert(y>h-.01,'岸边接头被地形覆盖 '+[source.way,i,h,y])
      if(y-h<.3)docks.landings++
    }
  }
  if(source.kind==='walk')docks.walkways++
  else if(source.kind==='pontoon')docks.pontoons++
  else docks.piers++
  for(const low of [false,true]){
    const group=new Group()
    buildBerths(group,material,[source],low,false)
    const structure=group.getObjectByName('沿江码头') as Group
    assert.deepEqual(structure.userData.ways,[source.way])
    for(const node of structure.children){
      assert(node instanceof Mesh)
      if(node instanceof InstancedMesh){
        assert(node.count>0 && node.instanceMatrix.array.every(Number.isFinite))
      }else{
        assert(node.geometry.index && node.geometry.getAttribute('position').array.every(Number.isFinite))
      }
    }
    if(source.kind==='pier' && !low)inspectPier(structure,source,scene)
    for(const mesh of structure.children)if(mesh instanceof Mesh && !(mesh instanceof InstancedMesh))mesh.geometry.dispose()
    release(group)
  }
}

for(const line of ['cq2','cq3','cq4','cq5','cq6','cq9','cq10','cq15','cq18','cqloop']){
  const scene=await load(line)
  const track=new Track(new Train('T01',fullTrip(line)))
  const water=riverBanks(track.rivers)
  const shapes=[]
  for(const tile of Object.values(scene.tiles)){
    const buildings=new Set([...buildingFootprints(tile,water)].map(([i])=>i))
    for(const i of tile.waterPlots??[]){
      assert(!buildings.has(i),line+' 水面出现普通楼房')
      docks.masked++
    }
    for(const berth of tile.berths??[]){
      map.add(berth.way)
      inspectDock(berth,scene,track)
      if(berth.kind!=='walk')shapes.push(berth.points.flatMap(([x,,z])=>[x,z]))
    }
  }
  if(!shapes.length)continue
  for(let at=0;at<track.length;at+=2){
    for(const reverse of [false,true]){
      if(track.environment(at,reverse)==='tunnel')continue
      const {x,z}=track.frame(at,reverse)
      for(const outline of shapes){
        assert(!withinOutline(x,z,outline,3.8),line+' 码头与轨道平面重叠 '+at)
        docks.railChecks++
      }
    }
  }
}
material.dispose()
assert.equal(docks.masked,44)
assert.equal(map.size,9)
assert.equal(docks.pontoons,4)
assert.equal(docks.walkways,6)
assert.equal(docks.piers,1)
assert(docks.columns>=96 && docks.landings>=18 && docks.railChecks>3000)
docks.maxWalkGrade=+docks.maxWalkGrade.toFixed(5)
docks.smallestFootDepth=+docks.smallestFootDepth.toFixed(3)
docks.maxJoint=+docks.maxJoint.toFixed(3)
console.log('站旁大屋面与码头复核',sites.length,JSON.stringify(docks))
if(process.argv.includes('--report')){
  await Bun.write('docs/station-relief/supports.json',JSON.stringify({sites,docks},null,2)+'\n')
}
