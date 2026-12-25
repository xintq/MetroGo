import {describe,expect,test} from 'bun:test'
import {Group,InstancedMesh,Vector3} from 'three'
import {parkedVehicles,parkingPose} from '../src/world/parking'
import {Materials,release} from '../src/world/primitives'
import {groundPatch,type StreetGround} from '../src/world/street-grounds'

const field:StreetGround={
  kind:'parking',way:13,street:32,frame:[5,8,.8,.6,40,30],grade:.06,
  vertices:[1280,19968,2048,3328,20268,3584,512,20168,3072],faces:[0,2,1],
  bays:[[0,0,1],[0,0,-1],[0,0,2],[0,0,-2]],parked:[[0,20000,3000,4000]],
}

describe('路端泊位',()=>{
  test('标线按车场的完整轮廓只映射一次，地面高度不变',()=>{
    const {xyz,uv}=groundPatch(field,field.frame,'parking')
    expect(uv[0]).toBeCloseTo(.5)
    expect(uv[1]).toBeCloseTo(.5)
    expect(uv[2]).toBeCloseTo(.75)
    expect(uv[3]).toBeCloseTo(.5)
    expect(xyz[1]).toBeCloseTo(20)
  })
  test('平行和垂直车位的四轮都按场地纵横坡落地',()=>{
    for(let i=0;i<4;i++){
      const pose=parkingPose(field,[i,20000,3000,4000])
      expect(pose.determinant()).toBeCloseTo(1,6)
      for(const x of [-.85,.85])for(const z of [-1.44,1.39]){
        const p=new Vector3(x,0,z).applyMatrix4(pose)
        const s=(p.x-5)*.8+(p.z-8)*.6
        const t=(p.z-8)*.8-(p.x-5)*.6
        expect(p.y-(20+.03*s+.04*t)).toBeCloseTo(.003,5)
      }
    }
  })
  test('近远地块共享静止车体，卸载重入不增加几何缓存',()=>{
    const m=new Materials(),a=new Group(),b=new Group()
    parkedVehicles(a,m,[field],false)
    parkedVehicles(b,m,[field],false)
    const first=a.children[0] as InstancedMesh
    const second=b.children[0] as InstancedMesh
    expect(first.count).toBe(1)
    expect(first.geometry).toBe(second.geometry)
    expect(first.material).toBe(second.material)
    expect(m.extra.length).toBe(1)
    release(a)
    release(b)
    m.dispose()
  })
})
