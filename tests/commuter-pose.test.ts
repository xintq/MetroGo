import {describe,expect,test} from 'bun:test'
import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {cast,isChild} from '../src/world/cast'
import {Materials} from '../src/world/primitives'
import {commuterPose,type PassengerMotion} from '../src/world/commuter-pose'

describe('车内和站台乘客的动作',()=>{
  test('26 套骨架坐站走转换不改变臂长，阅读时手机随掌骨运动，目光转向屏幕',async()=>{
    const loader=new GLTFLoader()
    const materials=new Materials()
    const person=new T.Group()
    person.position.set(26034,349,-19325)
    person.rotation.set(.022,1.249,-.015)
    person.scale.setScalar(.966)
    let held=0,worst=0,longest=0
    for(const [index,actor] of cast.entries()){
      const raw=await Bun.file('public/world/people/'+actor.model+'.glb').arrayBuffer()
      const gltf=await loader.parseAsync(raw,'')
      person.add(gltf.scene)
      const mixer=new T.AnimationMixer(gltf.scene)
      const action=commuterPose(materials,person,index,9)!
      const phone=person.getObjectByName('通勤手机')
      const bone=(name:string)=>person.getObjectByName('Bip01_'+name)!
      const position=(name:string)=>bone(name).getWorldPosition(new T.Vector3())
      const magnitude=(a:string,b:string)=>position(a).distanceTo(position(b))
      const arm=()=>['L','R'].flatMap(s=>[
        magnitude(s+'_UpperArm',s+'_Forearm'),magnitude(s+'_Forearm',s+'_Hand'),
      ])
      expect(!!phone).toBe(!isChild(index))
      if(phone){
        held++
        expect(phone.parent).toBe(bone('R_Hand'))
      }
      const sequence:PassengerMotion[]=['Stand','Walk','Sit','Walk','Stand']
      for(const name of sequence){
        const clip=gltf.animations.find(item=>item.name===name)!
        action.reset()
        mixer.stopAllAction()
        mixer.clipAction(clip).play()
        for(let i=0;i<14;i++){
          if(i)action.reset()
          mixer.setTime((i+.4)*clip.duration/14)
          person.updateMatrixWorld(true)
          const lengths=arm()
          action.apply(name,10,.065)
          person.updateMatrixWorld(true)
          for(const [i,length] of arm().entries())longest=Math.max(longest,Math.abs(length-lengths[i]))
          if(!phone || name==='Walk' || i<8)continue
          const screen=phone.getWorldPosition(new T.Vector3())
          const wrist=position('R_Hand')
          expect(screen.distanceTo(wrist)).toBeLessThan(.126)
          const eye=position('LEye').lerp(position('REye'),.5)
          const face=new T.Vector3(0,1,0).transformDirection(bone('Head').matrixWorld)
          worst=Math.max(worst,face.angleTo(screen.clone().sub(eye)))
          if(name==='Sit'){
            const lap=position('L_Thigh').lerp(position('L_Calf'),.453)
            expect(position('L_Hand').distanceTo(lap)).toBeLessThan(.165)
          }
        }
      }
      action.reset()
      mixer.stopAllAction()
      mixer.uncacheRoot(gltf.scene)
      gltf.scene.traverse(mesh=>{
        if(mesh instanceof T.SkinnedMesh){
          mesh.skeleton.dispose()
          mesh.geometry.dispose()
          for(const mat of [mesh.material].flat())mat.dispose()
        }
      })
      person.clear()
    }
    expect(held).toBe(22)
    expect(worst*180/Math.PI).toBeLessThan(17)
    expect(longest).toBeLessThan(.0001)
    materials.dispose()
  },15000)

  test('站立叠手不累积旋转，迈步后恢复原有摆臂',async()=>{
    const file=await Bun.file('public/world/people/Male_Lin.glb').arrayBuffer()
    const gltf=await new GLTFLoader().parseAsync(file,'')
    const m=new Materials(),root=new T.Group()
    root.add(gltf.scene)
    const controller=commuterPose(m,root,21,6)!
    expect(controller.phone).toBeFalse()
    const mixer=new T.AnimationMixer(gltf.scene)
    const stand=gltf.animations.find(clip=>clip.name==='Stand')!
    mixer.clipAction(stand).play()
    mixer.setTime(1)
    const hand=(side:string)=>root.getObjectByName('Bip01_'+side+'_Hand')!.getWorldPosition(new T.Vector3())
    const original=hand('L')
    controller.apply('Stand',6,.08)
    const first=hand('L')
    expect(first.distanceTo(hand('R'))).toBeLessThan(.19)
    for(let i=0;i<18;i++){
      controller.reset()
      controller.apply('Stand',6,.08)
      expect(hand('L').distanceTo(first)).toBeLessThan(.0001)
    }
    for(let step=0;step<7;step++){
      controller.reset()
      controller.apply('Walk',6+step*.055,.055)
    }
    expect(hand('L').distanceTo(original)).toBeLessThan(.0001)
    mixer.stopAllAction()
    mixer.uncacheRoot(gltf.scene)
    m.dispose()
  })
})
