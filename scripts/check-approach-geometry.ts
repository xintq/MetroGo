#!/usr/bin/env bun
/** 测量单轨下沉段的槽底及挡墙，同时逐段确认有顶高架的侧墙和拱肋都没有挡住行车空间。 */
import {strict as assert} from 'node:assert'
import {InstancedMesh,Matrix4,Vector3} from 'three'
import {fullTrip} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'
import {RoadSpace,regularPier} from '../src/world/viaduct'
import {Materials} from '../src/world/primitives'
import {BLOCK,buildRightOfWay,disposeRightOfWay,signalPlacement} from '../src/world/infrastructure'
import {TrackClearance} from '../src/world/clearance'
import {crossingScene} from './geo/crossing-space'

const material=new Materials()
material.surface=()=>material.lit
const controls:[string,number,number,number][]=[
  ['cq2',8,8217.9,8334],['cq3',23,32288.7,32474],
  ['cq5',1,1529,1644.5],
  ['cq9',26,37871,38377],['cq9',27,38377,38741],['cqloop',23,34272,34577],
]
const temp=new Vector3()
function contains(inverse:Matrix4,point:Vector3){
  temp.copy(point).applyMatrix4(inverse)
  return Math.max(Math.abs(temp.x),Math.abs(temp.y),Math.abs(temp.z))<=.500001
}
function roofHeight(matrix:Matrix4,pt:Vector3){
  // 在梁片的本地坐标中求与竖直射线的交点，保留坡道与拱顶截面的倾角。
  temp.copy(pt).applyMatrix4(matrix)
  const e=matrix.elements
  let enter=0,exit=12
  for(let i=0;i<3;i++){
    const c=temp.getComponent(i),direction=e[4+i]
    if(Math.abs(direction)<1e-10){
      if(Math.abs(c)>.5)return Infinity
      continue
    }
    const a=(-.5-c)/direction,b=(.5-c)/direction
    enter=Math.max(enter,Math.min(a,b))
    exit=Math.min(exit,Math.max(a,b))
    if(enter>exit)return Infinity
  }
  return enter
}

const checks=[]
for(const [id,index,from,to] of controls){
  const data=crossingScene(id)
  const space=new RoadSpace(data.roads,data.tiles)
  for(const section of [false,true])for(const back of [false,true]){
    const trip=fullTrip(id)
    if(section){trip.from=index;trip.to=index+1}
    if(back)[trip.from,trip.to]=[trip.to,trip.from]
    const t=new Track(new Train('T01',trip))
    const mono=t.line.kind==='monorail'
    const name=[id,index,section?'站间':'整线',back?'返程':'正向'].join(' ')
    const clearance=new TrackClearance(t)
    let baseProbes=0,sideProbes=0,roofProbes=0,roadProbes=0,sky=0
    let minRoof=Infinity,minGround=Infinity,minSignal=Infinity
    const base=mono?from-24:from
    const first=Math.min(t.distanceAt(base),t.distanceAt(to))
    const last=Math.max(t.distanceAt(base),t.distanceAt(to))
    for(let start=Math.floor(first/BLOCK)*BLOCK;start<last;start+=BLOCK){
      const parts:Matrix4[]=[]
      const roofs:Matrix4[]=[]
      const objects:Matrix4[]=[]
      for(let edge=start-BLOCK;edge<=start+BLOCK;edge+=BLOCK){
        const block=buildRightOfWay(material,t,edge,true)
        assert.equal(block.userData.trackStart,edge)
        block.traverse(mesh=>{
          if(!(mesh instanceof InstancedMesh) || mesh.geometry!==material.box)return
          for(let i=0;i<mesh.count;i++){
            const mat=new Matrix4()
            mesh.getMatrixAt(i,mat)
            const size=new Vector3().setFromMatrixScale(mat)
            if(mono && size.x>8 && Math.min(Math.abs(size.y-.37),Math.abs(size.y-.42))<.001)parts.push(mat.clone().invert())
            if(!mono && size.z>3 && size.x>.48 && size.y<.3 && size.y>.1)roofs.push(mat.clone().invert())
            if(size.y>1.8 && size.x>.025)objects.push(mat.invert())
          }
        })
        disposeRightOfWay(block)
      }
      const limit=Math.min(last,start+BLOCK)
      for(let d=Math.max(first,start);d<limit;d+=.25){
        const at=t.chainage(d)
        const label=name+' '+at.toFixed(2)
        const f=t.deckFrame(d)
        const gap=t.gap(d)
        clearance.align(d)
        if(mono){
          if(at>from && at<to){
            assert(t.cutting(d) && t.environment(d)==='ground' && !regularPier(t,d),label+' 低位梁状态')
          }
          if(at<from-.01)assert.equal(t.environment(d),'tunnel',label)
          if(at>to-2)continue
          for(const x of [-gap-1.42,-gap,-gap/2,0,1.42]){
            const slab=f.local(x,-1.75)
            assert(parts.some(part=>contains(part,slab)),label+' 缺少连续槽底 '+x)
            const soil=space.elevation(slab.x,slab.z)
            if(at>=from+2){
              minGround=Math.min(minGround,f.y-soil)
              assert(f.y-soil>1.63,label+' 地形高过槽底')
            }else if(soil>f.y-1.605 && soil<f.y+5.9){
              assert(clearance.excludes(slab.x,soil,slab.z),label+' 洞口地形没有被裁掉')
            }
            baseProbes++
          }
          if(at>from && at<to){
            for(const sign of [-1,1]){
              const center=f.local(-gap/2+sign*(gap/2+2.65),0)
              assert(!space.occupied(center.x,center.z,f.y,.23),label+' 道路侵入挡墙')
              roadProbes++
            }
          }
        }else{
          if(at<from+2 || at>to-2)continue
          assert(t.canopy(d) && t.canopy(d,true) && t.sheltered(d),label+' 顶棚遮雨状态不符')
          const opening=id==='cq9' && at>=37885 && at<=37975
          for(const x of [-gap-.5,.5]){
            const point=f.local(x,4.2)
            let height=Infinity
            for(const roof of roofs)height=Math.min(height,roofHeight(roof,point))
            assert(Number.isFinite(height) && height>1.7,label+' 顶棚过低或缺失 '+height)
            minRoof=Math.min(minRoof,height+4.2)
            roofProbes++
          }
          if(opening){
            const pt=f.local(-gap/2,4.2)
            assert(!roofs.some(roof=>Number.isFinite(roofHeight(roof,pt))),label+' 顶部采光缝被遮蔽')
            sky++
          }
        }
        // 从两股车体肩部和上缘反查实际立柱与墙体。层高按对应车辆的外包络取值。
        for(const other of [false,true]){
          const frame=t.frame(d,other)
          for(const sign of [-1,1])for(const h of [.65,2.4,3.98]){
            const pt=frame.local(sign*1.49,h)
            if(objects.some(m=>contains(m,pt)))throw Error(label+' 墙体或立柱侵入车体')
            sideProbes++
          }
        }
      }
    }
    if(mono){
      assert.equal(t.environment(t.distanceAt(to+.5)),'elevated',name+' 高架未接上')
      for(let at=from+.5;at<to;at++){
        const d=t.distanceAt(at)
        const signal=signalPlacement(t,d)
        minSignal=Math.min(minSignal,2.65-.275-signal.x-.28)
      }
      assert(minSignal>.02)
      assert(baseProbes>1000 && roadProbes>500)
    }else{
      assert(roofProbes>=(to-from-5)*8)
      if(id==='cq9' && index===26)assert(sky>300)
    }
    const rounded=(n:number)=>Number.isFinite(n)?+n.toFixed(4):undefined
    const row={id,index,section,back,baseProbes,sideProbes,roadProbes,roofProbes,sky,
      minGround:rounded(minGround),minSignal:rounded(minSignal),minRoof:rounded(minRoof)}
    checks.push(row)
    console.log(name,JSON.stringify(row))
    clearance.dispose()
  }
}
material.dispose()
assert.equal(checks.length,24)
if(process.argv.includes('--report'))await Bun.write('docs/map-update/approach-geometry.json',JSON.stringify(checks,null,2)+'\n')
console.log('低位梁和有顶高架',checks.length,'组方向复查通过')
