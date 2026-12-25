import {strict as assert} from 'node:assert'
import {Box3,Euler,InstancedMesh,Matrix3,Matrix4,Vector3,type Group} from 'three'
import {OBB} from 'three/addons/math/OBB.js'
import {laneSettings,roadPose} from '../../src/world/road-flow'
import {crossingFrames} from '../../src/world/railway-bridges'
import type {Materials} from '../../src/world/primitives'
import type {Track} from '../../src/world/track'
import {SpatialGrid} from './chongqing/clearance'
import type {CrossingScene} from './crossing-space'

type Check=(where:string,at:number,x:number,y:number,z:number,yaw:number,pitch:number,w:number,h:number,l:number)=>void

/** 由游戏的实际实例矩阵建立空间索引。柱和管件用外接长方体作保守估计。 */
export function measureBridge(m:Materials,geometry:Group,scene:CrossingScene,track:Track,
  route?:{start:number;end:number;back:Track;other:Group}){
  const name=geometry.name
  const grid=new SpatialGrid<{box:OBB;label:string}>(16)
  const bounds=new Box3()
  const matrix=new Matrix4(),other=new Matrix4()
  const unit=new Box3(new Vector3(-.5,-.5,-.5),new Vector3(.5,.5,.5))
  let instances=0
  if(route)assert.equal(route.other.children.length,geometry.children.length)
  for(const [index,obj] of geometry.children.entries()){
    if(!(obj instanceof InstancedMesh))continue
    for(let i=0;i<obj.count;i++){
      obj.getMatrixAt(i,matrix)
      if(route){
        const reverse=route.other.children[index]
        assert(reverse instanceof InstancedMesh)
        assert.equal(obj.count,reverse.count,name+' 双向构件数不一致')
        reverse.getMatrixAt(i,other)
        const diff=Math.max(...matrix.elements.map((n,k)=>Math.abs(n-other.elements[k])))
        assert(diff<.004,name+' 双向构件位置不同 '+i+' '+diff)
      }
      const box=new OBB().applyMatrix4(matrix)
      box.halfSize.setFromMatrixScale(matrix).multiplyScalar(.5)
      const aa=unit.clone().applyMatrix4(matrix)
      assert(Number.isFinite(aa.min.length()+aa.max.length()),name+' 构件位置无效 '+i)
      bounds.union(aa)
      const size=box.halfSize.toArray().map(n=>+(n*2).toFixed(2))
      const label=(obj.geometry===m.box?'梁':'杆')+size.join('×')
      grid.insert({box,label},aa.min.x,aa.min.z,aa.max.x,aa.max.z,9)
      instances++
    }
  }
  assert(instances>0,name+' 未生成桥梁网格')
  const problems=new Map<string,{count:number;sample:string;end:string}>()
  const matrix3=new Matrix3()
  const probe=new OBB()
  const check:Check=(where,at,x,y,z,yaw,pitch,w,h,l)=>{
    probe.center.set(x,y,z)
    probe.halfSize.set(w*.5,h*.5,l*.5)
    matrix.makeRotationFromEuler(new Euler(pitch,yaw,0,'YXZ'))
    probe.rotation.copy(matrix3.setFromMatrix4(matrix))
    for(const {box,label} of grid.at(x,z)??[]){
      if(Math.abs(y-box.center.y)>box.halfSize.length()+5)continue
      if(!probe.intersectsOBB(box))continue
      const category=name+' '+where+' '+label
      const sample=at.toFixed(1)+'m 高 '+y.toFixed(1)+' 碰到 '+box.center.toArray().map(v=>v.toFixed(1)).join('/')
      const issue=problems.get(category)??{count:0,sample,end:sample}
      issue.count++
      issue.end=sample
      problems.set(category,issue)
    }
  }
  let railTests=0,crossTests=0,roadTests=0
  // 双向主线及接触线、电缆和列车通行空间。
  const first=route?Math.ceil(route.start):0
  const last=route?.end??track.length
  for(let s=first;s<last;s++){
    const d=track.distanceAt(s)
    if(route)assert.equal(track.environment(d),'elevated',name+' 中断 '+s)
    for(const opposite of [false,true]){
      if(track.environment(d,opposite)==='tunnel')continue
      const f=opposite && route?route.back.frame(route.back.distanceAt(s)):track.frame(d,opposite)
      if(!route && !grid.at(f.x,f.z))continue
      check('线路',s,f.x,f.y+2.85,f.z,f.yaw,f.pitch,3.54,5.92,1.66)
      railTests++
    }
  }
  for(const tile of Object.values(scene.tiles))for(const lower of tile.railBridges??[]){
    const frames=crossingFrames(lower)
    for(const [i,f] of frames.entries()){
      if(!grid.at(f.x,f.z))continue
      check('交叉线路',i*3,f.x,f.y+1.6,f.z,f.yaw,f.pitch,lower.gap+3.9,7.88,3.26)
      crossTests++
    }
  }
  const box=bounds.expandByScalar(12)
  for(const [index,road] of scene.roads.entries()){
    if(road.retired)continue
    const p=road.points
    for(let i=0;i<p.length-5;i+=5){
      const x=p[i]*.01,z=p[i+2]*.01
      if(x<box.min.x || x>box.max.x || z<box.min.z || z>box.max.z || !grid.at(x,z))continue
      for(let lane=0;lane<road.lanes;lane++){
        const {offset}=laneSettings(index,road,lane)
        for(let d=p[i+3];d<p[i+8];d+=170){
          const f=roadPose(road,d*.01,offset)
          const width=Math.min(2.74,road.width/road.lanes-.07)
          check('车道 '+index+' '+(road.name??''),d*.01,f.x,f.y+2.0,f.z,
            Math.atan2(-f.dx,-f.dz),-f.pitch,width,3.8,2.1)
          roadTests++
        }
      }
    }
  }
  for(const [reason,v] of problems)console.error(reason,v.count,v.sample,v.end)
  return {instances,railTests,roadTests,crossTests,conflicts:problems.size}
}
