import * as T from 'three'
import { CabGlass } from './front-glass'
import { atmosphere } from './weather'
import { exteriorTravel, wiperAngles } from './wiper-motion'
import type { Windshield } from './windshield'
import { smooth } from './primitives'
import type { Track } from './track'
import type { RollingStock } from './rolling-stock'
import type { TrackClearance } from './clearance'
import type { ProgramWarmup } from './program-warmup'

interface WindowView {
  mesh:T.InstancedMesh
  pane:CabGlass
  opposing:boolean
  center:T.Vector3
  forward:T.Vector3
  at:number
  covered:boolean
}

/** 在朝向观察者的近处车头采集前方实景。远车、客室和不可见的车头不重复绘制整条街道。 */
export class CabReflections {
  private windows:WindowView[]=[]
  private camera=new T.PerspectiveCamera(115,1.5,.21,18000)
  private target?:T.WebGLRenderTarget
  private facing?:WindowView
  private matrix=new T.Matrix4()
  private clip=new T.Frustum()
  private sphere=new T.Sphere(new T.Vector3(),1.72)
  private toEye=new T.Vector3()
  private lastFrame=-Infinity
  private lastCover=false
  private lastPlatform=false
  private lastPosition=new T.Vector3()
  private approachFrames=0
  private stationPasses=new WeakMap<T.Object3D,number>()
  private entranceMeshes?:T.Mesh[]

  constructor(private track:Track,private own:RollingStock,private other:RollingStock,private programs:ProgramWarmup){
    for(const stock of [own,other]){
      stock.group.traverse(mesh=>{
        if(!(mesh instanceof T.InstancedMesh) || !(mesh.material instanceof CabGlass))return
        this.windows.push({
          mesh,pane:mesh.material,opposing:stock===other,at:0,covered:false,
          center:new T.Vector3(),forward:new T.Vector3(),
        })
      })
    }
  }

  private select(camera:T.PerspectiveCamera,distance:number,shield:Windshield,seconds:number){
    camera.updateMatrixWorld()
    this.clip.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
    let selected:WindowView | undefined
    let nearest=68
    const otherNose=distance+this.other.distanceFromTrain(distance)
    const rain=atmosphere.wetness.value
    const snow=atmosphere.snowfall.value
    for(const view of this.windows){
      const {mesh,pane,opposing}=view
      const u=pane.uniforms
      u.directView.value=0
      if(!(opposing?this.other:this.own).group.visible)continue
      const head=opposing?otherNose:distance
      view.at=head+(pane.leading?0:(opposing?1:-1)*this.track.trainLength)
      view.covered=this.track.sheltered(view.at)
      const station=!!this.track.platform(view.at,18)
      u.platform.value=Number(station)
      u.daylight.value=view.covered?0:station?.31:1
      u.time.value=seconds%3600
      u.wet.value=view.covered?0:rain
      u.snow.value=view.covered?0:snow
      if(pane.leading && pane.front){
        const position=opposing?
          wiperAngles(view.covered || rain+snow<.1?0:(seconds%2.34)/1.48):shield.bladeAngles
        if(!opposing){
          u.waterMap.value=shield.deposits.sectors
          u.exposure.value=shield.deposits.load
        }
        u.bladeTravel.value.set(...exteriorTravel(position))
      }
      if(!pane.front)continue
      mesh.updateWorldMatrix(true,false)
      mesh.getMatrixAt(0,this.matrix)
      this.matrix.premultiply(mesh.matrixWorld)
      view.center.set(0,2.52,pane.noseZ).applyMatrix4(this.matrix)
      view.forward.set(0,0,-1).transformDirection(this.matrix)
      this.toEye.subVectors(camera.position,view.center)
      const range=this.toEye.length()
      if(range>=nearest || this.toEye.dot(view.forward)<range*.045)continue
      this.sphere.center.copy(view.center)
      if(!this.clip.intersectsSphere(this.sphere))continue
      nearest=range
      selected=view
    }
    return selected
  }

  private reflectionTarget(width:number){
    if(!this.target){
      this.target=new T.WebGLRenderTarget(width,width/1.5,{
        minFilter:T.LinearMipmapLinearFilter,magFilter:T.LinearFilter,generateMipmaps:true,
      })
      this.target.texture.name='车头实时倒影'
    }
    return this.target
  }

  private prepareTarget(renderer:T.WebGLRenderer,width:number,shadows:boolean,area?:T.Object3D){
    const current=renderer.getRenderTarget()
    try {
      renderer.setRenderTarget(this.reflectionTarget(width))
      this.programs.prepare(area,shadows)
    }finally{
      renderer.setRenderTarget(current)
    }
  }

  /** 露天驶入地下站时，主画面与反射缓冲区的色彩空间不同。
   * 站台和乘客加载完成后分两帧预编译无日照的版本，不额外绘制倒影。
   */
  prepareArrival(renderer:T.WebGLRenderer,area:T.Object3D,low:boolean){
    const pass=this.stationPasses.get(area)??0
    if(pass===0){
      this.programs.prepare(area,false)
      this.stationPasses.set(area,1)
    }else if(pass===1 && this.target){
      this.prepareTarget(renderer,low?240:432,false,area)
      this.stationPasses.set(area,2)
    }else return false
    return true
  }

  /** 进洞后仍看得见的室外材质，每类挑一个已加载的网格。整座城区同时编译会阻塞驾驶。 */
  prepareEntrance(renderer:T.WebGLRenderer,horizon:T.Group,low:boolean){
    if(!this.entranceMeshes){
      const samples=new Map<string,T.Mesh>()
      horizon.traverseVisible(obj=>{
        if(!(obj instanceof T.Mesh))return
        let role=obj.name
        if(role.startsWith('地形 '))role='地形'
        else if(role.startsWith('实测地形 '))role='远山'
        else if(obj.material instanceof T.MeshBasicMaterial && obj.geometry.attributes.position?.count===4){
          role=obj.material.map?'面板贴图':'面板'
        }else if(!['洞口沿街覆土','远景接续道路','沿线实景路网','路堤挡墙及护栏'].includes(role))return
        const material=Array.isArray(obj.material)?obj.material[0]:obj.material
        const key=[role,material.type,!!material.transparent,!!material.map,material.side,
          obj instanceof T.InstancedMesh,JSON.stringify(material.defines)].join('/')
        if(!samples.has(key))samples.set(key,obj)
      })
      this.entranceMeshes=[...samples.values()]
    }
    const pending=this.entranceMeshes
    while(pending.length){
      const mesh=pending[0]
      if(mesh.parent && this.prepareArrival(renderer,mesh,low))break
      pending.shift()
    }
  }

  /** 车头反射使用线性颜色空间。等近景街区准备好，在洞内提前编译有无日照阴影两种程序，
   * 只分配倒影缓冲区，不在车窗不可见时绘制额外画面。 */
  prepareStreet(renderer:T.WebGLRenderer,low:boolean,daylightShadows:boolean){
    if(this.approachFrames>=55)return
    const frame=++this.approachFrames
    if(frame===34)this.prepareTarget(renderer,low?240:432,daylightShadows)
    if(frame===55 && daylightShadows)this.prepareTarget(renderer,low?240:432,false)
  }

  update(renderer:T.WebGLRenderer,scene:T.Scene,eye:T.PerspectiveCamera,clearance:TrackClearance|undefined,
         distance:number,shield:Windshield,low:boolean){
    const now=performance.now()*.001
    const view=this.select(eye,distance,shield,now)
    const width=low?240:432
    if(!view){
      this.facing=undefined
      // 倒影使用线性色彩空间，和屏幕需要不同的着色程序。会车前先编译，仍在近处才绘制倒影。
      const ahead=this.other.distanceFromTrain(distance)
      if(!this.target && this.other.group.visible && ahead>0 && ahead<(this.track.line.kind==='tram'?115:360)){
        this.prepareTarget(renderer,width,renderer.shadowMap.enabled)
      }
      return
    }
    const target=this.reflectionTarget(width)
    const u=view.pane.uniforms
    const platform=u.platform.value>0
    const fresh=view!==this.facing || this.lastCover!==view.covered ||
      this.lastPlatform!==platform || target.width!==width
    const move=view.center.distanceTo(this.lastPosition)
    // 进出洞、到站、切换列车时立即更新，停车时只需反映车外人物和天气的变化。
    const interval=move>.01?(low?1/24:1/36):.12
    if(fresh || move>1.3 || now-this.lastFrame>=interval){
      target.setSize(width,width/1.5)
      const camera=this.camera
      camera.position.copy(view.center).addScaledVector(view.forward,.085)
      camera.lookAt(this.toEye.copy(camera.position).add(view.forward))
      camera.updateMatrixWorld()
      const current=renderer.getRenderTarget()
      const ownVisible=this.own.group.visible
      const otherVisible=this.other.group.visible
      const shadows=renderer.shadowMap.needsUpdate
      try {
        // 列车自身与对向列车都不进入反射贴图，避免递归采样或车窗重影。
        this.own.group.visible=false
        this.other.group.visible=false
        renderer.shadowMap.needsUpdate=false
        clearance?.camera(camera,target)
        renderer.setRenderTarget(target)
        renderer.render(scene,camera)
      }finally{
        renderer.setRenderTarget(current)
        this.own.group.visible=ownVisible
        this.other.group.visible=otherVisible
        renderer.shadowMap.needsUpdate=shadows
        clearance?.camera(eye,renderer.domElement)
      }
      u.reflectionProjection.value.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
      this.lastFrame=now
      this.lastPosition.copy(view.center)
      this.facing=view
      this.lastCover=view.covered
      this.lastPlatform=platform
    }
    u.reflectionMap.value=target.texture
    u.directView.value=1-smooth((eye.position.distanceTo(view.center)-32)/36)
  }

  dispose(){
    this.target?.dispose()
  }
}
