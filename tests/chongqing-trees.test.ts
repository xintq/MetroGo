import {describe,expect,test} from 'bun:test'
import * as T from 'three'
import {cityCrowns,cityTreeGeometry,cityTreeType,cityWoodHeight,CityStand} from '../src/world/chongqing-trees'
import {Materials} from '../src/world/primitives'
import {GroundShade} from '../src/world/ground-shade'
import {terracePlants,type TerraceBed} from '../src/world/terrace'
import {crownRadius,Setbacks,withinOutline} from '../scripts/geo/chongqing/clearance'
import {LandUse} from '../scripts/geo/chongqing/land-use'

describe('重庆立体植被和地图定位',()=>{
  test('六种树形的顶点、冠幅、根部和正交投影范围一致',async()=>{
    for(const [type,form] of cityCrowns.entries()){
      const geometry=cityTreeGeometry(type,3)
      const positions=geometry.getAttribute('position')
      const detail=geometry.getAttribute('botany')
      const uv=geometry.getAttribute('uv')
      let height=-Infinity,low=Infinity,radius=0
      const samples=new Set<number>()
      for(let i=0;i<positions.count;i++){
        const x=positions.getX(i),y=positions.getY(i),z=positions.getZ(i)
        radius=Math.max(radius,Math.hypot(x,z))
        height=Math.max(height,y)
        low=Math.min(low,y)
        if(!Number.isFinite(uv.getY(i)))throw Error('坐标异常 '+form.name)
        samples.add(detail.getX(i))
      }
      expect(geometry.instanceCount).toBe(0)
      expect(geometry.getAttribute('tree').count).toBe(3)
      expect(geometry.getAttribute('variation').count).toBe(3)
      expect(positions.count).toBe(detail.count)
      expect(positions.count).toBe(uv.count)
      expect(Math.max(...geometry.index!.array)).toBeLessThan(positions.count)
      expect(height).toBeCloseTo(.954,5)
      expect(low).toBeLessThan(0)
      expect(radius).toBeCloseTo(form.radius,5)
      expect(radius*2).toBeLessThan(Math.min(form.width,form.crown))
      expect(radius*1.07*13+.06).toBeLessThan(crownRadius(type,13))
      expect(samples.has(type===3?3:0)).toBeTrue()
      expect(samples.has(type===3?3:2)).toBeTrue()
      for(const suffix of ['','-cross','-top']){
        const file=Bun.file('public/world/foliage/'+form.name+suffix+'.webp')
        expect(file.size).toBeGreaterThan(10000)
        expect(file.size).toBeLessThan(200000)
        expect(await file.slice(8,12).text()).toBe('WEBP')
      }
      geometry.dispose()
    }
  })

  test('地面植株稳定选型，山林无行道树刷白段，压缩高度还原成米',()=>{
    const choices=new Set<number>()
    for(let i=0;i<451;i++){
      const type=cityTreeType(i*2.39,i*7.45,209,8.35,false)
      choices.add(type)
      expect(cityTreeType(i*2.39,i*7.45,209,8.35,false)).toBe(type)
    }
    expect([...choices].sort()).toEqual([0,2,5])
    expect(cityTreeType(1,2,196,2.4,true)).toBe(3)
    expect(cityWoodHeight(1280*4)).toBe(10)
    expect(cityWoodHeight(1280*4+1)).toBe(10)
    expect(cityWoodHeight(850*4+2)).toBe(8.5)
    expect(cityWoodHeight(125*4+3)).toBe(1.25)
  })

  test('连续小步前进和车外跳转后，近景实例始终覆盖淡入区域',()=>{
    class MockMaterials extends Materials {
      image(){return new T.Texture()}
    }
    for(const low of [false,true]){
      const group=new T.Group(),m=new MockMaterials()
      const stand=new CityStand(group,m,false,low)
      for(let i=-350;i<=350;i+=5)stand.add(2,i,0,0,9,0,1,.5)
      const eye=new T.Vector3()
      for(const x of [0,5,10,15,20,25,91,-162]){
        stand.update(eye.set(x,0,0),x+400)
        const mesh=group.children[0] as T.Mesh<T.InstancedBufferGeometry,T.ShaderMaterial>
        expect(mesh.visible).toBeTrue()
        const geo=mesh.geometry
        const seen=new Set(Array.from({length:geo.instanceCount},(_,i)=>geo.getAttribute('tree').getX(i)))
        for(let i=-350;i<=350;i+=5)if(Math.abs(i-x)<(low?76:142))expect(seen.has(i)).toBeTrue()
        expect(mesh.material.uniforms.time.value).toBe(x+400)
      }
      const existing=group.children[0] as T.Mesh<T.InstancedBufferGeometry,T.ShaderMaterial>
      stand.update(eye.set(0,0,0),510,false)
      const detailed=(group.children[0] as T.Mesh<T.InstancedBufferGeometry>).geometry.instanceCount
      stand.update(eye,520,true)
      expect(existing.material.uniforms.reduced.value).toBe(1)
      expect((group.children[0] as T.Mesh<T.InstancedBufferGeometry>).geometry.instanceCount).toBeLessThan(detailed)
      stand.update(eye,530,false)
      expect(existing.material.uniforms.reduced.value).toBe(0)
      expect((group.children[0] as T.Mesh<T.InstancedBufferGeometry>).geometry.instanceCount).toBe(detailed)
      stand.update(eye.set(0,320,0),600)
      expect(group.children[0].visible).toBeFalse()
      stand.add(0,2,311,0,10,0,1,.3)
      stand.update(eye,601)
      expect(group.children.filter(obj=>obj.visible).length).toBe(1)
      for(const o of group.children)(o as T.Mesh).geometry.dispose()
      m.dispose()
    }
  })

  test('道路、轨道、挡墙和水域分开检查，桥下预留高度只容纳低矮植被',()=>{
    const gaps=new Setbacks()
    gaps.add('road',{x:-25,z:0},{x:25,z:0},4.75,5)
    gaps.add('rail',{x:-5,z:20},{x:35,z:20},6.25)
    gaps.wall([25,-10,38,-10,38,-2,25,-2])
    const crown={x:0,y:0,z:1,h:9,type:0}
    expect(gaps.conflicts(crown)).toBe('road')
    expect(gaps.conflicts({...crown,h:2,type:3})).toBeUndefined()
    expect(gaps.conflicts({...crown,z:14})).toBe('rail')
    expect(gaps.conflicts({...crown,x:35,z:-6})).toBe('building')
    expect(withinOutline(7,3,[0,0,8,0,8,8,4,8,4,4,0,4],0)).toBeTrue()
    expect(withinOutline(1,7,[0,0,8,0,8,8,4,8,4,4,0,4],0)).toBeFalse()
    const liziba=new LandUse('cq2','李子坝')
    expect(liziba.at(0,0)).not.toBe('water')
    expect(liziba.at(-200,-200)).toBe('water')
  })

  test('接触阴影、地被通道和花台灌丛各自定位，跨地块保持连续',()=>{
    const m=new Materials()
    const a=new GroundShade(m,'26082-13552',true,true)
    const b=new GroundShade(m,'26083-13552',true,true)
    a.stain(a.span,90,4,179,false,true)
    a.stain(a.span,90,2,213,true)
    a.update()
    const index=90*(a.span+1)
    const left=a.texture.image.data as Uint8Array
    const right=b.texture.image.data as Uint8Array
    expect([...left.slice((index+a.span)*2,(index+a.span)*2+2)]).toEqual([213,179])
    expect([...right.slice(index*2,index*2+2)]).toEqual([213,179])
    const bed:TerraceBed=[1300,26000,-1450,15708,498,431]
    for(const p of terracePlants(bed)){
      expect(p.x).toBeGreaterThan(13.71)
      expect(p.x).toBeLessThan(14.03)
      expect(p.y).toBe(260)
      expect(Math.abs(p.z+14.5)).toBeLessThan(2.49)
    }
    a.dispose()
    b.dispose()
    m.dispose()
  })
})
