import {describe,expect,test} from 'bun:test'
import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {models} from '../src/world/ridership.ts'
import {lines} from '../src/game/network.ts'
import {CAR_LENGTH,carLength} from '../src/world/vehicle-layout.ts'
import {driverModels,driverPose,seatDriver,drivingClip} from '../src/world/driver.ts'
import {drivingCompartment} from '../src/world/cab-detail.ts'
import {Materials,Batch} from '../src/world/primitives.ts'

describe('车外视角的司机',()=>{
  test('四套真实坐姿骨架在不同车厢内都能握住手柄，电车鞋尖留在车壳内',async()=>{
    const loader=new GLTFLoader()
    const materials=new Materials()
    let worst=0,nearest=Infinity
    for(const model of driverModels){
      const file=new URL('../public/world/people/'+models[model]+'.glb',import.meta.url)
      const gltf=await loader.parseAsync(await Bun.file(file).arrayBuffer(),'')
      const mixer=new T.AnimationMixer(gltf.scene)
      const sit=gltf.animations.find(c=>c.name==='Sit')!
      mixer.clipAction(drivingClip(sit)).play()
      const root=new T.Group()
      root.add(gltf.scene)
      const car=new T.Group()
      car.rotation.set(.021,.53,.003)
      car.position.set(-3150,220,11700)
      for(const line of lines){
        const tram=line.kind==='tram',old=line.id==='dl201'
        const top=tram?old?3.178:3.298:3.681
        const base=tram?old?.358:.204:.671
        const half=tram?old?1.194:1.324:1.425
        car.scale.z=tram?1:carLength(line)/CAR_LENGTH
        const seat=drivingCompartment(new Batch(materials),line,0,half,top,base,true)
        seatDriver(root,seat,model,car,tram)
        const pose=driverPose(root,seat)
        const samples=tram?80:8
        for(let i=0;i<samples;i++){
          mixer.setTime(i*sit.duration/samples)
          pose()
          car.updateMatrixWorld(true)
          const right=car.worldToLocal(root.getObjectByName('Bip01_R_Hand')!.getWorldPosition(new T.Vector3()))
          const target=new T.Vector3(seat.x+.17,seat.deskY+(old?.218:.242),seat.gripZ+.079)
          worst=Math.max(worst,right.distanceTo(target))
          if(!tram)continue
          gltf.scene.traverse(mesh=>{
            if(!(mesh instanceof T.SkinnedMesh))return
            mesh.skeleton.update()
            const matrix=car.matrixWorld.clone().invert().multiply(mesh.matrixWorld)
            const p=new T.Vector3()
            for(let j=0;j<mesh.geometry.attributes.position.count;j++){
              mesh.getVertexPosition(j,p).applyMatrix4(matrix)
              if(p.y>1.31)continue
              const lower=Math.max(0,((top-p.y)/(top-base)-.876)/.124)
              const bend=old?Math.max(0,Math.abs(p.x)-.502)*.449:p.x*p.x*.247
              nearest=Math.min(nearest,p.z-(-.016+bend+lower*.066))
            }
          })
        }
      }
      mixer.stopAllAction()
      mixer.uncacheRoot(gltf.scene)
      gltf.scene.traverse(mesh=>{
        if(mesh instanceof T.SkinnedMesh){
          mesh.skeleton.dispose()
          mesh.geometry.dispose()
          for(const material of [mesh.material].flat())material.dispose()
        }
      })
    }
    materials.dispose()
    expect(worst).toBeLessThan(.015)
    expect(Number.isFinite(nearest)).toBe(true)
    expect(nearest).toBeGreaterThan(.03)
  },25000)
})
