import * as T from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { clone } from 'three/addons/utils/SkeletonUtils.js'
import { contact, type Materials, PI, saturate, smooth, mix, randomSeed } from './primitives'
import { PLATFORM_HEIGHT,type RailFrame,type Track } from './track'
import { carLength, doorCenters, floorHeight, passengerLayout } from './vehicle-layout'
import type { Line } from '../game/network'
import { DWELL_SECONDS, type Train } from '../game/train'
import { decodePhoto, queuePhoto } from './photo-loader'
import { cast,characterTexture } from './cast'
import { commuterPose,type PassengerMotion as Motion } from './commuter-pose'
import footContacts from './foot-contact.json'
import {footContact} from './foot-contact'
import { tramIsland,waitingSpots,walkCycle,walkLane,exitLane,waitingLane,queueFirst,queuePitch } from './tram-island'

import { models,isChild,isSenior,isMale,planPassengers,platformRoster,seats,type Rider,type Exchange } from './ridership'
import { outfit } from './clothes'
import { driverPose,drivingClip } from './driver'
import type { DriverSeat } from './cab-detail'

const loader=new GLTFLoader()
const loaded=new Map<number,Promise<GLTF>>()
const footprint=new T.PlaneGeometry(.88,.68)
const characterMaps=new Map<string,Promise<T.Texture>>()

/** 同款衣物、发片由不同人物共用一次解码和一次 GPU 上传。 */
function textureFor(index:number,part:string){
  const file=characterTexture(index,part)
  let pending=characterMaps.get(file)
  if(!pending){
    pending=decodePhoto('/world/people/'+file,false).then(async texture=>{
      texture.name=file
      texture.anisotropy=part==='body'?4:8
      await queuePhoto(texture)
      return texture
    }).catch(error=>{
      characterMaps.delete(file)
      throw error
    })
    characterMaps.set(file,pending)
  }
  return pending
}

/** 发丝边缘保留纹理自身的透明度，避免多重采样覆盖率在亮窗前产生点状漏光。 */
function softenHair(material:T.MeshLambertMaterial,senior:boolean){
  material.emissiveMap=null
  material.onBeforeCompile=shader=>{
    shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
      #include <map_fragment>
      float edge = 1.-smoothstep(.26,.88,diffuseColor.a);
      float shine = dot(diffuseColor.rgb,vec3(.21,.72,.07));
      diffuseColor.rgb *= (1.-.31*edge)/(1.+shine*(${senior?'.53':'5.6'}+2.6*edge));
    `).replace('#include <emissivemap_fragment>','totalEmissiveRadiance*=diffuseColor.rgb;')
  }
  material.customProgramCacheKey=()=> 'commuter-hair-edges-v2-'+Number(senior)
}

/** 角色只下载和解码一次，实例共享贴图、动画和网格，每人各有独立骨架。 */
function template(index:number) {
  if(!loaded.has(index)){
    const model=models[index]
    const base=`/world/people/${model}`
    const load=loader.loadAsync(base+'.glb').then(async gltf=>{
      const meshes:T.SkinnedMesh[]=[]
      gltf.scene.traverse(obj=>{
        if (obj instanceof T.SkinnedMesh) meshes.push(obj)
      })
      await Promise.all(meshes.map(async mesh=>{
        const old=mesh.material as T.Material
        const part=old.name.split('.')[0]
        if(part==='eyewear'){
          mesh.material=new T.MeshPhongMaterial({
            color:cast[index].frames,specular:0x57534c,shininess:47,side:T.DoubleSide,
          })
        }else if(part==='collar'){
          mesh.material=new T.MeshLambertMaterial({color:0xe1dfd0,side:T.DoubleSide})
        }else{
          const texture=await textureFor(index,part)
          const strands=part==='opacity'
          const surface=new T.MeshLambertMaterial({
            map:texture,alphaTest:strands?.07:0,transparent:strands,depthWrite:!strands,
            emissiveMap:texture,emissive:0xffffff,emissiveIntensity:part==='head'?.19:.14,
            side:strands?T.DoubleSide:T.FrontSide,
          })
          if(strands)softenHair(surface,isSenior(index))
          mesh.material=surface
        }
        mesh.material.name=part
        mesh.castShadow=true
        mesh.receiveShadow=true
        mesh.frustumCulled=false
        old.dispose()
      }))
      return gltf
    }).catch(error=>{
      loaded.delete(index)
      throw error
    })
    loaded.set(index,load)
  }
  return loaded.get(index)!
}

export class Passenger {
  root=new T.Group()
  private mixer?:T.AnimationMixer
  private motion?:Motion
  private actions = new Map<Motion|'Gesture',T.AnimationAction>()
  private gestureStart:number
  private gesturePause:number
  private disposed=false
  private wait=0
  private age=0
  private stride:number
  private idleDelay:number
  private controls?:()=>void
  private shoes?:ReturnType<typeof footContact>
  private habits?:ReturnType<typeof commuterPose>
  private streetMaterials?:{material:T.Material;opacity:number}[]

  constructor(m:Materials,seed:number,seat:boolean,index:number,consoleSeat?:DriverSeat) {
    const child=isChild(index)
    const senior=isSenior(index)
    const scale=child?.935+(seed%4)*.014:senior?.935+(seed%3)*.008:.938+(Math.abs(seed*53)%11)*.008
    this.stride=(isMale(index)?1.496:1.597)*scale*(child?.79:1)
    this.root.name=(consoleSeat?'司机 ':'乘客 ')+models[index]
    this.root.userData.character=cast[index].name
    this.idleDelay=(seed%127)*.0743
    this.gestureStart=consoleSeat?Infinity:1.1+((seed*7+2)%25)
    this.gesturePause=19+(seed*13)%17
    this.root.scale.setScalar(scale)
    if(!seat) {
      const shadow=new T.Mesh(footprint,contact(m))
      shadow.rotation.x=-PI/2
      shadow.position.y=.008
      this.root.add(shadow)
    }
    void template(index).then(gltf=>{
      if(this.disposed) return
      const model=clone(gltf.scene)
      // 儿童踝部和髋骨与成人动作参考点的落差分别由骨骼包围盒实测。
      if(child)model.position.y=isMale(index)?-.149:-.126
      model.traverse(part=>{
        if(!(part instanceof T.SkinnedMesh) || part.material.name!=='body')return
        outfit(part,seed)
        if(consoleSeat)return
        const vertices=footContacts[models[index] as keyof typeof footContacts]
        this.shoes=footContact(model,part,vertices)
      })
      this.root.add(model)
      if(consoleSeat)this.controls=driverPose(this.root,consoleSeat)
      else this.habits=commuterPose(m,this.root,index,seed)
      this.mixer=new T.AnimationMixer(model)
      for (const clip of gltf.animations) {
        if(consoleSeat && clip.name!=='Sit')continue
        const action=this.mixer.clipAction(consoleSeat?drivingClip(clip):clip)
        if(clip.name==='Stand' || clip.name==='Sit')action.timeScale=.85+(seed%31)*.009
        if(consoleSeat && clip.name==='Sit')action.timeScale=.46
        this.actions.set(clip.name as Motion|'Gesture',action)
      }
      this.pose(seat?'Sit':'Stand',0)
    }).catch(error=>console.warn('乘客模型加载失败',models[index],error))
  }

  place(x:number,y:number,z:number,yaw:number) {
    this.root.position.set(x,y,z)
    this.root.rotation.y=yaw
  }

  /** 只给路边行人设置独立的可见度。骨骼、贴图和着色程序仍然复用，车内乘客不随之淡出。 */
  streetPresence(weight:number){
    this.root.visible=!!this.mixer && weight>0
    if(!this.root.visible)return
    if(!this.streetMaterials){
      const local=new Map<T.Material,T.Material>()
      this.root.traverse(object=>{
        if(!(object instanceof T.Mesh))return
        const source=object.material as T.Material
        let material=local.get(source)
        if(!material){
          material=source.clone()
          material.onBeforeCompile=source.onBeforeCompile
          material.customProgramCacheKey=source.customProgramCacheKey
          // 不透明衣物保持深度写入。发丝与脚下阴影沿用原先的透明绘制。
          material.alphaHash=!source.transparent
          local.set(source,material)
        }
        object.material=material
      })
      this.streetMaterials=Array.from(local,([source,material])=>({material,opacity:source.opacity}))
    }
    for(const {material,opacity} of this.streetMaterials)material.opacity=weight*opacity
  }

  pose(motion:Motion,dt:number,meters=0) {
    if(!this.mixer || !this.root.visible) return
    const action=this.actions.get(motion)
    if(!action) return
    if(this.motion!==motion) {
      const blend=(this.motion==='Sit' || motion==='Sit')?.48:.16
      if(this.motion==='Sit'){
        this.actions.get('Gesture')?.stop()
        this.actions.get('Sit')?.setEffectiveWeight(1)
        this.gestureStart=this.age+this.gesturePause
      }
      if(this.motion)this.actions.get(this.motion)?.fadeOut(blend)
      action.reset().play()
      if(this.motion)action.fadeIn(blend)
      action.time=motion==='Walk'?0:this.idleDelay
      this.motion=motion
      this.wait=0
    }
    this.age+=dt
    this.wait+=dt
    if(motion!=='Walk' && this.age>.1 && this.wait<.066) return
    if(motion==='Walk'){
      action.timeScale=0
      action.time=(meters/this.stride%1)*action.getClip().duration
    }
    const gesture=this.actions.get('Gesture')
    if(motion==='Sit' && gesture && !this.habits?.phone && this.age>=this.gestureStart){
      const seconds=this.age-this.gestureStart
      const length=gesture.getClip().duration
      if(seconds<length){
        if(!gesture.isScheduled()){
          gesture.reset().play()
          gesture.paused=true
        }
        // 以独立时钟混入一次短动作。两端缓入缓出，坐姿一直保持原来的播放进度。
        const weight=smooth(Math.min(seconds,length-seconds)/.47)
        gesture.time=seconds
        gesture.setEffectiveWeight(weight)
        action.setEffectiveWeight(1-weight)
      } else {
        gesture.stop()
        action.setEffectiveWeight(1)
        this.gestureStart=this.age+this.gesturePause
      }
    }
    this.habits?.reset()
    this.shoes?.reset()
    this.mixer.update(this.wait)
    if(this.shoes){
      const stand=this.actions.get('Stand')!,walk=this.actions.get('Walk')!
      this.shoes.apply(stand.isScheduled()?stand.getEffectiveWeight():0,walk.isScheduled()?walk.getEffectiveWeight():0)
    }
    this.habits?.apply(motion,this.age,this.wait)
    this.controls?.()
    this.wait=0
  }

  dispose() {
    this.disposed=true
    this.mixer?.stopAllAction()
    for(const entry of this.streetMaterials??[])entry.material.dispose()
    this.root.traverse(n=>{
      if(n instanceof T.SkinnedMesh) n.skeleton.dispose()
    })
    this.root.removeFromParent()
  }
}

export class PlatformCrowd {
  private people:Passenger[]=[]
  private side:number
  private busyDoors:number[]
  private short=0
  private boardingHeight=PLATFORM_HEIGHT
  private time=0
  private exitTime=0
  private boarded=false
  private leaving=false

  constructor(m:Materials,parent:T.Object3D,private index:number,right:boolean,journey:number,line:Line) {
    this.side=right?1:-1
    // 第二节由车内的同一组角色实际走出，站台不再叠放一个替身。
    const length=carLength(line)
    this.short=line.kind==='tram'?length*line.cars:0
    const available=line.kind==='tram'?[2]:[0,2]
    this.busyDoors=[]
    for(const car of available){
      if(car>=line.cars)continue
      const centers=doorCenters(line,car)
      for(const [k,offset] of centers.entries()){
        if(centers.length===4 && (car===0?k===2:k===1 || k===3))continue
        this.busyDoors.push(length*(car+.5)+offset)
      }
    }
    const spots=this.short?waitingSpots(line):undefined
    if(this.short)this.boardingHeight=tramIsland(line).height
    const waitingHeight=this.short?this.boardingHeight:this.boardingHeight+.028
    const random=randomSeed(journey^Math.imul(index+1,17495831))
    const roster=platformRoster(this.busyDoors.length,random)
    for(const model of roster.visible){
      const seed=Math.floor(random()*0x3fffffff)
      const person=new Passenger(m,seed,false,model)
      this.people.push(person)
      parent.add(person.root)
    }
    for(const [member,kind] of roster.families.entries()){
      const pair=Math.floor(member/2),j=member%2
      const family=new Passenger(m,Math.floor(random()*0x3fffffff),false,kind)
      this.people.push(family)
      parent.add(family.root)
      const z=spots?spots[10+member]:pair===0?-.44+j*.76:10.22+j*.71
      const across=spots?waitingLane-.04*j:2.88+j*.29
      family.place(this.side*across,waitingHeight,z,-this.side*PI/2+(j-.6)*.44)
    }
    const waiting=[-6.22,-11.11,-14.37,13.42,19.5,23.05,34.41,40.5,51.25,62.12]
    for(const [i,defaultZ] of waiting.entries()) {
      const spread=i===1?2.54:i===2?3.7:i%2?3.43:2.99
      const angle=i===1?.92:i===2?-.46:(random()-.5)*.81
      const x=spots?waitingLane-.13+random()*.14:spread+.29*random()
      const z=spots?spots[i]:defaultZ+.76*random()
      this.people[i].place(x*this.side,waitingHeight,z,-this.side*PI/2+angle)
    }
  }

  update(t:Train,dt:number,cab:boolean,relative:number) {
    const s=t.state
    const side=this.side
    const here=t.atPlatform && t.current.index===this.index
    const height=this.short?this.boardingHeight:this.boardingHeight+.038
    this.time+=dt
    const passed=cab && relative>-1
    for(let i=0;i<10;i++) {
      const rider=this.people[i]
      rider.root.visible=!cab || rider.root.position.z+relative<1.6
      if (Math.abs(relative)<160) rider.pose('Stand',dt)
    }
    for(let i=12+this.busyDoors.length*2;i<this.people.length;i++) {
      const family=this.people[i]
      family.root.visible=!cab || family.root.position.z+relative<1.6
      if(Math.abs(relative)<160)family.pose('Stand',dt)
    }
    // 短站台在站牌和玻璃雨棚之间各留一段可折返的通道。
    for(let j=0;j<2;j++){
      const stride=1.22+j*.13
      const distance=this.time*stride
      const u=(distance+j*33+this.index*5)%87
      const mid=this.short*.5
      const walk=this.short?walkCycle(this.time+this.index*5+j*7.9,
        j===0?-2.36:mid+.97,j===0?mid-.97:this.short+5.73,stride):undefined
      const z=walk?walk.at:j===0?u-14:72-u
      const person=this.people[10+j]
      person.root.visible=(!cab || z+relative<1) && z>-14 && z<69
      person.place(side*(walk?walkLane:3.92+j*.48),height,z,walk?walk.yaw:j===0?0:PI)
      if(Math.abs(relative)<155)person.pose(walk && !walk.traveling?'Stand':'Walk',dt,walk?.traveled??distance)
    }
    if (here && s.opening && !s.boarded) {
      this.leaving=true
      this.boarded=false
      this.exitTime=0
    }
    if (here && s.boarded && !this.boarded) {
      this.boarded=true
      this.leaving=true
      this.exitTime=Math.max(0,s.dwell-DWELL_SECONDS)
    }
    if (this.boarded) this.exitTime+=dt
    for (const [j,door] of this.busyDoors.entries()){
      const z=door-(here?s.error:0)
      const exit=this.people[12+j*2]
      const entry=this.people[13+j*2]
      const lag=(j*7%5)*.11
      const alight=saturate(((this.boarded ? DWELL_SECONDS : here ? s.dwell:0)-lag)/2.31)
      const board=saturate(((this.boarded ? DWELL_SECONDS : here ? s.dwell:0)-2.34-lag)/2.68)
      const afterAlighting=this.boarded ? DWELL_SECONDS+this.exitTime : s.dwell
      const exitExtra=Math.max(0,afterAlighting-2.31-lag)*1.14
      exit.root.visible=!passed && this.leaving && (here || this.boarded) && this.exitTime<14
      entry.root.visible=!passed && !t.last && (!this.boarded || here)
      if(t.last && !here) entry.root.visible=false
      if (this.index===t.end.index) entry.root.visible=false
      if (exit.root.visible) {
        const outward=this.short?mix(.592,exitLane,alight):.592+alight*3.23
        const turn=smooth((alight-.67)/.33)
        const yaw=side*PI/2*(1-turn)+PI*turn
        const along=z-.41*turn-exitExtra
        if(this.short && along< -6.31)exit.root.visible=false
        exit.place(side*outward,height,along,yaw)
        exit.pose(alight<=0?'Stand':'Walk',dt,alight*3.18+exitExtra)
      }
      if (entry.root.visible) {
        const lineUp=smooth(board/.238)
        const intoCar=saturate((board-.163)/.837)
        const turn=smooth((board-.825)/.175)
        const x=side*mix(this.short?waitingLane:3.125,.381,intoCar)
        const queueSide=this.short || j%2===0 ? 1 : -1
        const along=z+queueSide*(this.short?queueFirst:1.283)*(1-lineUp)-.537*turn
        entry.place(x,height,along,-side*PI/2-.64*side*queueSide*(1-lineUp)-turn*side*.98)
        entry.pose(board>0&&board<1?'Walk':'Stand',dt,board*3.63)
      }
    }
  }
  dispose(){this.people.forEach(p=>p.dispose())}
}

const within=(value:number,start:number,end:number)=>saturate((value-start)/(end-start))
const turn=(from:number,to:number,t:number)=>from+Math.atan2(Math.sin(to-from),Math.cos(to-from))*t
const tramExitInterval=.47
const tramEntryInterval=.49

function position(slot:number,person:Rider,layout:typeof seats,width:number){
  const seat=layout[slot],facing=seat.side
  const spread=(person.seed%11-5)*.021
  if(seat.standing){
    const x=slot===11?.075:.53
    return {x:x*facing,z:seat.z+spread,yaw:facing*(-.91+spread*3.1)}
  }
  return {x:facing*(isChild(person.model)?.963:1.047)*width,z:seat.z,yaw:-facing*(PI/2-spread)}
}

/** 同一位乘客在站台排队、跨过车门、找到座位、到站起身的全过程只使用一套骨架。 */
export class CarriageCrowd {
  private people=new Map<Rider,Passenger>()
  private used=new Set<Rider>()
  private plan?:Exchange[]
  private station=-1
  private sinceBoarded=0
  private walkers:{rider:Rider;slot:number;lag:number}[]=[]
  private prior?:number
  private elapsed=0

  private layout:typeof seats
  private doors:number[]
  private floor:number
  private width:number
  private stair:number
  private tram:boolean
  private halfLength:number
  private platform?:RailFrame
  private toCar=new T.Matrix4()

  constructor(private m:Materials,private parent:T.Object3D,line:Line){
    const layout=passengerLayout(line,seats)
    this.doors=layout.door
    this.layout=layout.seats
    this.floor=floorHeight(line)
    this.tram=line.kind==='tram'
    this.halfLength=carLength(line)*.5
    this.width=line.id==='dl201'?.823:line.id==='dl202'?.904:1
    this.stair=this.tram?this.floor-tramIsland(line).height:0
  }

  private atDoor(x:number){
    return this.floor-this.stair*smooth((Math.abs(x)-.92)/.7)
  }

  /** 车门内随车移动，站台上按停车标定位。弯道进出站时，已经下车和排队的人都留在原地。 */
  private atIsland(person:Passenger,x:number,z:number,yaw:number,carOffset:number){
    const height=this.atDoor(x)
    if(!this.platform || Math.abs(x)<=1.44){
      person.place(x,height,z+carOffset,yaw)
      return
    }
    const fixed=this.platform.local(x,height,z+this.halfLength).applyMatrix4(this.toCar)
    const onIsland=smooth((Math.abs(x)-1.44)/.55)
    const angle=this.platform.yaw-this.parent.rotation.y
    person.place(mix(x,fixed.x,onIsland),mix(height,fixed.y,onIsland),
      mix(z+carOffset,fixed.z,onIsland),yaw+Math.atan2(Math.sin(angle),Math.cos(angle))*onIsland)
  }

  private rider(person:Rider,seated:boolean) {
    this.used.add(person)
    const active=this.people.get(person)
    if(active)return active
    const rider=new Passenger(this.m,person.seed,seated,person.model)
    this.parent.add(rider.root)
    this.people.set(person,rider)
    return rider
  }

  private atSeat(person:Rider,slot:number,dt:number){
    const {x,z,yaw}=position(slot,person,this.layout,this.width)
    const standing=this.layout[slot].standing===true
    const passenger=this.rider(person,!standing)
    passenger.place(x,this.atDoor(x),z,yaw)
    passenger.pose(standing?'Stand':'Sit',dt)
  }

  private exit(person:Rider,slot:number,side:number,time:number,dt:number,passed=0) {
    if(time< -1.85){this.atSeat(person,slot,dt);return}
    const seat=this.layout[slot]
    const home=position(slot,person,this.layout,this.width)
    const door=this.doors[seat.door]
    const passenger=this.rider(person,!seat.standing && time< -1.73)
    const stand=smooth(within(time,-1.84,-1.16))
    const aisle=within(time,-1.17,.43)
    const outward=this.tram?Math.max(0,time-.34)*1.86:Math.max(0,time-.40)*1.58
    const cross=this.tram?exitLane:3.84
    const extra=this.tram?Math.max(0,outward-cross+.21)*.71:Math.max(0,outward-3.52)*.84
    const along=door>home.z?0:PI
    const face=side*PI/2
    const yaw=turn(turn(turn(home.yaw,along,smooth(within(time,-1.46,-.91))),
      face,smooth(within(time,.09,.63))),PI,smooth(within(outward,cross-1.06,cross-.04)))
    const x=mix(home.x,.18*seat.side,stand)*(1-smooth(aisle))+side*Math.min(cross,outward)
    const z=mix(home.z,door,aisle)-extra
    passenger.root.visible=!this.tram || z+this.halfLength> -6.31
    this.atIsland(passenger,x,z,yaw,passed)
    const walking=time> -1.24
    passenger.pose(walking?'Walk':'Stand',dt,Math.abs(home.z-door)*aisle+Math.min(outward,cross)+extra)
  }

  private enter(person:Rider,slot:number,side:number,time:number,dt:number,distance:number,rank:number,leaving:number){
    const seat=this.layout[slot]
    if(time>=6.15){this.atSeat(person,slot,dt);return}
    const home=position(slot,person,this.layout,this.width)
    const door=this.doors[seat.door]
    const passenger=this.rider(person,false)
    const adjust=(person.seed%13)*.009
    // 排头在最后一位下车乘客越过等候线之后才起步。站台上每人前移一个身位再转弯。
    const start=this.tram?Math.max(2.04,1.675+tramExitInterval*(leaving-1)):2.06+adjust
    const waitZ=this.tram?queueFirst+rank*queuePitch:1.23+(person.seed%6)*.036
    const queueTime=time+(this.tram?rank*tramEntryInterval:0)
    const line=this.tram?saturate((queueTime-start)*1.8/waitZ):smooth(within(time,start,start+.93))
    const through=this.tram?within(time,start+.49,start+1.5):within(time,start+.38,start+2.21)
    const aisle=within(time,start+(this.tram?1.45:2.14),5.63)
    const sit=smooth(within(time,5.47,6.15))
    const waitX=this.tram?waitingLane:3.02+(person.seed%8)*.055
    const x=mix(side*waitX*(1-through),home.x,sit)+home.x*.18*aisle*(1-sit)
    const z=mix(door,home.z,aisle)+waitZ*(1-line)
    const along=home.z>door?0:PI
    const approach=this.tram?PI*.5*(1-smooth(within(time,start+.19,start+.72))):.59*(1-line)
    const yaw=turn(turn(-side*(PI/2+approach),along,smooth(within(through,.8,1))),
      home.yaw,smooth(within(time,5.25,5.74)))
    this.atIsland(passenger,x,z,yaw,-distance)
    const meters=waitZ*line+waitX*through+Math.abs(door-home.z)*aisle
    const moving=queueTime>start && time<5.61
    passenger.pose(moving?'Walk':time>=5.61 && !seat.standing?'Sit':'Stand',dt,meters)
  }

  update(t:Train,dt:number,track:Track){
    const s=t.state
    if(!this.plan)this.plan=planPassengers(t.stops,t.crowdSeed)
    const here=t.atPlatform
    const destination=here?s.current:t.nextIndex
    const exchange=this.plan[destination]
    const side=t.stops[destination].right?1:-1
    if(this.station!==destination){
      if(this.station===s.current && !here){
        this.prior=this.station
        this.elapsed=0
      }else{
        this.prior=undefined
        this.walkers=[]
      }
      this.station=destination
      this.sinceBoarded=0
    }
    const distance=here?0:t.remaining
    if(this.tram){
      this.parent.updateMatrix()
      this.toCar.copy(this.parent.matrix).invert()
      this.platform=track.frame(t.stops[destination].distance)
    }
    if(here && s.boarded)this.sinceBoarded=Math.max(this.sinceBoarded+dt,s.dwell-DWELL_SECONDS)
    let time=-2.2
    if(here && s.boarded)time=DWELL_SECONDS+this.sinceBoarded
    else if(here && s.opening)time=s.door>=1?s.dwell:-1.85*(1-s.door)
    if(s.phase==='ready' && s.boarded && !s.door)time=Math.max(time,6.2)
    if(s.phase==='complete')time=30
    const doorCounts=[0,0,0,0]
    const entryCounts=[0,0,0,0]
    const leaving=[0,0,0,0]
    if(this.tram)for(const [slot,seat] of this.layout.entries()){
      if(exchange.before[slot] && exchange.before[slot]!==exchange.after[slot])leaving[seat.door]++
    }
    this.used.clear()
    if(here)this.walkers.length=0
    for(const [slot,seat] of this.layout.entries()){
      const before=exchange.before[slot],after=exchange.after[slot]
      if(before===after){
        if(before)this.atSeat(before,slot,dt)
        continue
      }
      if(before){
        const lag=doorCounts[seat.door]++*(this.tram?tramExitInterval:this.doors.length===2?.55:.94)
        if(time-lag<15){
          this.exit(before,slot,side,time-lag,dt)
          if(here)this.walkers.push({rider:before,slot,lag:time-lag})
        }
      }
      if(after && distance<95){
        const rank=entryCounts[seat.door]++
        const lag=rank*(this.tram?tramEntryInterval:.51)
        this.enter(after,slot,side,time-lag,dt,distance,rank,leaving[seat.door])
      }
    }
    // 发车初段把下车乘客留在原站台上，直至越过车厢的可见范围。
    if(this.prior!==undefined){
      this.elapsed+=dt
      const origin=t.stops[this.prior]
      if(this.tram)this.platform=track.frame(origin.distance)
      const advance=s.position-origin.distance
      if(advance>45 || this.elapsed>11)this.prior=undefined
      else for(const {rider,slot,lag} of this.walkers){
        if(lag+this.elapsed<15)this.exit(rider,slot,origin.right?1:-1,lag+this.elapsed,dt,advance)
      }
    }
    for(const [person,rider] of this.people){
      if(this.used.has(person))continue
      rider.dispose()
      this.people.delete(person)
    }
  }

  dispose(){
    for(const passenger of this.people.values())passenger.dispose()
    this.people.clear()
  }
}
