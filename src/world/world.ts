import * as T from 'three'
import type { Options, CameraMode } from '../game/fleet'
import type { Train } from '../game/train'
import { Windshield } from './windshield'
import { CabReflections } from './cab-reflections'
import { bridgeCamera } from './tram-bridge'
import { shortBridgeView } from './short-bridges'
import { pairedViews,liujiaInnerGap,liujiaOuterGap,liujiaMainAt } from './paired-track'
import { buildRiverBridge,crossings,crossingAt,riverFrame,type Crossing } from './river-city'
import type { Line } from '../game/network'
import { Materials, PI, mix, smooth, V } from './primitives'
import { Track, type RailFrame } from './track'
import { StationView } from './station'
import { BLOCK, buildRightOfWay, buildPiers, disposeRightOfWay } from './infrastructure'
import { Horizon, lightPresets } from './landscape'
import { WeatherView, atmosphere } from './weather'
import type { Forecast } from '../game/weather'
import { RollingStock } from './rolling-stock'
import { vehicleRain } from './vehicle-photo'
import { carriageLight } from './car-side'
import { doorCenters, floorHeight, passengerCar } from './vehicle-layout'
import { prepareSideView,SideDeposits } from './side-glass'
import { TramTraffic } from './tram-way'
import { prepareTramEnds } from './tram-terminals'
import { Neighborhood } from './neighborhood'
import { queuePhoto,uploadPhoto } from './photo-loader'
import { ProgramWarmup } from './program-warmup'

type Quality = Options['quality']
interface Block {
  group:T.Group
  detailed:boolean
  supported:boolean
}

class RouteScene {
  group=new T.Group()
  // 先将车头和车身实拍分帧传入显存，避免在对向车第一次出现时集中上传。
  m=new Materials(queuePhoto)
  track:Track
  horizon:Horizon
  own:RollingStock
  other:RollingStock
  reflections:CabReflections
  tramTraffic?:TramTraffic
  segments=new Map<number,Block>()
  private riverModels=new Map<Crossing,T.Group>()
  platforms=new Map<number,StationView>()
  lastBlock=Infinity
  private previousLow=false
  private readonly createdAt=performance.now()
  approaching?:RailFrame
  daylight=0
  constructor(public train:Train,public day:Options['day'],private programs:ProgramWarmup) {
    this.track=new Track(train)
    this.group.name='沿线场景'
    this.group.userData.line=train.line.id
    this.horizon=new Horizon(this.track,day,train.line.kind==='tram'?this.m:undefined)
    this.own=new RollingStock(this.m,this.track,false)
    this.other=new RollingStock(this.m,this.track,true)
    this.reflections=new CabReflections(this.track,this.own,this.other,programs)
    this.group.add(this.horizon.group,this.own.group,this.other.group)
    if(train.line.kind==='tram'){
      this.tramTraffic=new TramTraffic(this.m,this.track,day==='night')
      this.group.add(this.tramTraffic.group)
    }
  }

  get waitingForStreet(){
    // 路网就绪以前不走表。单张装饰贴图缺失时，最多等两秒，避免影响驾驶。
    if(!this.tramTraffic){
      return this.horizon.group.visible && !!this.horizon.clearance &&
        (!this.horizon.roadSpace || !this.horizon.streetReady)
    }
    return !this.horizon.streetReady || (!this.m.imagesReady && performance.now()-this.createdAt<2000)
  }

  updateBlocks(pos:number,low:boolean) {
    const current=Math.floor(pos/BLOCK)
    const roads=this.horizon.roadSpace
    if(roads){
      for(const river of crossings[this.track.line.id]??[]){
        const from=this.track.distanceAt(river.from),to=this.track.distanceAt(river.to)
        const near=pos>Math.min(from,to)-1080 && pos<Math.max(from,to)+970
        const model=this.riverModels.get(river)
        if(near && !model){
          const bridge=buildRiverBridge(this.m,this.track,river,roads)
          this.riverModels.set(river,bridge)
          // 自身承轨结构与钢轨共用材质。地形的净空裁切会把桁架和车身一起截掉。
          this.group.add(bridge)
        }else if(!near && model){
          disposeRightOfWay(model)
          this.riverModels.delete(river)
        }
      }
      // 地形数据异步到达时，只补建一次桥墩，不重建轨道、站台和车厢。
      for(const [index,block] of this.segments)if(!block.supported){
        buildPiers(block.group,this.m,this.track,index*BLOCK,roads)
        block.supported=true
      }
    }
    if(current===this.lastBlock && this.previousLow===low) return
    this.lastBlock=current
    this.previousLow=low
    const tunnel=this.track.environment(pos)==='tunnel'
    // 提前载入洞口周围，连续地下区间不加载看不见的城区。
    this.approaching=undefined
    if(tunnel && this.horizon.clearance){
      const limit=Math.min(this.track.length,current*BLOCK+1580)
      for(let d=(current+1)*BLOCK;d<=limit;d+=56){
        if(this.track.environment(d)!=='tunnel'){
          this.approaching=this.track.frame(d)
          break
        }
      }
    }
    // 跟车向后看时，先保留车流覆盖范围内的路面。最靠后的车距车头可达 330 米。
    const first=current - (this.tramTraffic?5:low?2:3)
    const last=current + (tunnel ? 4 : low ? 6 : 9)
    for(const [i,block] of this.segments) {
      if(i<first || i>last) {
        disposeRightOfWay(block.group)
        this.segments.delete(i)
      }
    }
    for(let i=first;i<=last;i++) {
      const detailed=i>=current-(low?1:2) && i<=current+(low?1:2)
      const block=this.segments.get(i)
      if(block && block.detailed===detailed) continue
      if(block) disposeRightOfWay(block.group)
      const group=buildRightOfWay(this.m,this.track,i*BLOCK,detailed,this.day==='night')
      if(roads)buildPiers(group,this.m,this.track,i*BLOCK,roads)
      this.segments.set(i,{group,detailed,supported:!!roads})
      this.group.add(group)
    }
    const showAhead=tunnel?405:low?470:675
    for (const stop of this.track.stops) {
      let platform=this.platforms.get(stop.index)
      const ahead=stop.distance-pos
      if(ahead<=-185 || ahead>=showAhead+BLOCK){
        if(!platform)continue
        platform.dispose()
        this.platforms.delete(stop.index)
        continue
      }
      if(!platform){
        platform=new StationView(this.m,this.track,stop)
        this.platforms.set(stop.index,platform)
        // 提前一个轨道区块造好站台，第一次显示之前留出编译和建立乘客骨架的时间。
        if(ahead>=showAhead)this.programs.prepare(platform.group)
      }
      if(ahead<showAhead && !platform.group.parent)platform.attach(this.group)
    }
  }

  update(options:Options,dt:number,low:boolean,elapsed:number,lookingRight:boolean) {
    const pos=this.train.state.position
    this.updateBlocks(pos,low)
    // 跟车机位在接触网外侧，近端杆件每 28 米会横扫一遍镜头。
    // 仅移开紧靠跟车机位一侧的前景杆，保留对侧和远处的杆件、两侧接触线。
    // 单轨区间的外侧信号机只在同侧跟车镜头近前避让。司机转头时仍须看得到信号。
    const monorail=this.track.line.kind==='monorail'
    const outside=monorail
      ? options.camera==='outside' && this.track.nearest(pos).right
      : options.camera==='outside' || (lookingRight && (options.camera==='front' || options.camera==='cab'))
    for(const [index,block] of this.segments) {
      const row=block.group.userData.foregroundPoles as T.Group|undefined
      if(row)row.visible=!outside || index*BLOCK>pos+24 || (index+1)*BLOCK<pos-this.track.trainLength-40
    }
    const frame=this.track.frame(pos)
    this.daylight=this.horizon.clearance?this.track.daylight(pos):0
    this.horizon.group.visible=this.daylight>0
    for(const bridge of this.riverModels.values())bridge.visible=this.horizon.group.visible
    if(this.horizon.group.visible)this.horizon.update(frame.x,frame.z,low,elapsed)
    else if(this.approaching)this.horizon.update(this.approaching.x,this.approaching.z,low,elapsed)
    for(const view of this.platforms.values()){
      if(view.group.parent)view.update(this.train,dt,options.camera==='cab' || options.camera==='front')
    }
    this.own.update(this.train,options.camera,dt)
    this.other.update(this.train,options.camera,dt)
    this.tramTraffic?.update(pos,elapsed,dt,low)
  }
  dispose() {
    this.reflections.dispose()
    this.horizon.dispose()
    this.own.dispose()
    this.other.dispose()
    this.tramTraffic?.dispose()
    for (const view of this.platforms.values()) view.dispose()
    for (const block of this.segments.values()) disposeRightOfWay(block.group)
    for (const bridge of this.riverModels.values()) disposeRightOfWay(bridge)
    this.riverModels.clear()
    this.group.removeFromParent()
    this.m.dispose()
  }
}

export class MetroWorld {
  renderer:T.WebGLRenderer
  neighborhood=new Neighborhood(()=>this.recenter())
  private scene=new T.Scene()
  private weather=new WeatherView(this.scene)
  private camera=new T.PerspectiveCamera(54,1,.085,18000)
  private fog=new T.Fog(0xc9e7fa,105,935)
  private sunlight=new T.DirectionalLight()
  private ambient=new T.HemisphereLight()
  private daylightUpper=new T.Color()
  private daylightLower=new T.Color()
  private headlamp=new T.SpotLight(0xfff5db,0,120,.56,.67,1.18)
  private rig?:RouteScene
  private look={yaw:0,pitch:0,zoom:1}
  private pan?:{id:number,x:number,y:number,yaw:number,pitch:number}
  private mode:CameraMode='cab'
  private bootstrap:'new'|'compiling'|'ready'='new'
  private viewport:ResizeObserver
  private viewWidth=0
  private viewHeight=0
  private resolution=0
  private width=0
  private height=0
  private performanceTier=0
  private samples:number[]=[]
  private lastQuality:Quality='auto'
  private shadowPosition=Infinity
  private observerAt=0
  private openLook=0
  private lastDay=''
  private lightState=''
  private abort=new AbortController()
  private windshield:Windshield
  private programs:ProgramWarmup
  private sideDeposits=new SideDeposits()

  constructor(private canvas:HTMLCanvasElement,private railOverlook?:{lineId:string;at:number;bridge:boolean}) {
    this.renderer=new T.WebGLRenderer({
      canvas, alpha:false, antialias:true, logarithmicDepthBuffer:true, powerPreference:'high-performance',
    })
    this.renderer.setClearColor(0xa3d5fa)
    this.programs=new ProgramWarmup(this.renderer,this.camera,this.scene)
    this.windshield=new Windshield(this.renderer)
    this.renderer.shadowMap.enabled=true
    this.renderer.shadowMap.type=T.PCFShadowMap
    this.renderer.shadowMap.autoUpdate=false
    this.scene.fog=this.fog
    this.scene.add(this.ambient,this.sunlight,this.sunlight.target,this.headlamp,this.headlamp.target)
    this.sunlight.castShadow=true
    this.sunlight.shadow.mapSize.set(2048,2048)
    Object.assign(this.sunlight.shadow.camera,{left:-48,right:48,bottom:-45,top:45,near:.5,far:166})
    this.sunlight.shadow.camera.updateProjectionMatrix()
    this.sunlight.shadow.bias=-.00016
    this.sunlight.shadow.normalBias=.035
    this.sunlight.shadow.radius=2
    this.viewport=new ResizeObserver(([entry])=>{
      this.viewWidth=Math.max(1,Math.round(entry.contentRect.width))
      this.viewHeight=Math.max(1,Math.round(entry.contentRect.height))
    })
    this.viewport.observe(canvas)
    this.installControls()
  }

  private installControls(){
    const opts={signal:this.abort.signal}
    const canvas=this.canvas
    const fingers=new Map<number,T.Vector2>()
    let stretch=0
    const zoom=(level:number)=>{
      this.look.zoom=T.MathUtils.clamp(level,this.mode==='street'?.38:.56,1.33)
    }
    const separation=()=>{
      const [a,b]=fingers.values()
      return Math.max(12,a.distanceTo(b))
    }
    canvas.addEventListener('pointerdown',e=>{
      if(e.button!==0 || fingers.size>=2)return
      canvas.setPointerCapture(e.pointerId)
      if(e.pointerType==='touch'){
        fingers.set(e.pointerId,new T.Vector2(e.clientX,e.clientY))
        if(fingers.size===2){
          stretch=separation()*this.look.zoom
          this.pan=undefined
          return
        }
      }
      this.pan={id:e.pointerId,x:e.clientX,y:e.clientY,yaw:this.look.yaw,pitch:this.look.pitch}
    },opts)
    canvas.addEventListener('pointermove',e=>{
      const finger=fingers.get(e.pointerId)
      if(finger){
        finger.set(e.clientX,e.clientY)
        if(fingers.size===2){
          zoom(stretch/separation())
          return
        }
      }
      if (!this.pan || this.pan.id!==e.pointerId) return
      const range=this.mode==='cab' ? .64 : PI
      this.look.yaw=T.MathUtils.clamp(this.pan.yaw+(e.clientX-this.pan.x)*.004,-range,range)
      this.look.pitch=T.MathUtils.clamp(this.pan.pitch+(e.clientY-this.pan.y)*.003,-.83,.81)
    },opts)
    const up=(e:PointerEvent)=>{
      if(this.pan?.id===e.pointerId)this.pan=undefined
      if(!fingers.delete(e.pointerId) || fingers.size!==1)return
      // 捏合后只抬起一根手指，余下的手指从当前位置继续拖动。
      const [id,point]=fingers.entries().next().value!
      this.pan={id,x:point.x,y:point.y,yaw:this.look.yaw,pitch:this.look.pitch}
    }
    canvas.addEventListener('pointerup',up,opts)
    canvas.addEventListener('pointercancel',up,opts)
    canvas.addEventListener('lostpointercapture',up,opts)
    canvas.addEventListener('dblclick',()=>this.recenter(),opts)
    canvas.addEventListener('wheel',e=>{
      e.preventDefault()
      zoom(this.look.zoom*Math.exp(e.deltaY*.0007))
    },{...opts,passive:false})
  }

  previewArea(train:Train,line:Line,index:number,aerial=false) {
    this.mode='street'
    this.neighborhood.preview(train,line,index,aerial)
  }

  recenter() {
    this.look={yaw:0,pitch:0,zoom:1}
    this.observerAt=0
  }

  private resize(quality:Quality,mode:CameraMode) {
    if (this.lastQuality!==quality) {
      this.lastQuality=quality
      this.performanceTier=0
      this.samples=[]
    }
    const exterior=mode==='outside' || mode==='platform'
    const maxPixels=quality==='high'?(exterior?6200000:4500000):quality==='low'?800000:
      exterior?[3800000,2850000,2000000][this.performanceTier]:2000000
    const w=this.viewWidth || Math.max(this.canvas.clientWidth,1)
    const h=this.viewHeight || Math.max(this.canvas.clientHeight,1)
    const resolution=Math.min(Math.sqrt(maxPixels/(w*h)),devicePixelRatio,
      quality==='high'?2:quality==='low'?.95:exterior?[2,1.46,1][this.performanceTier]:[1.65,1.15,.88][this.performanceTier])
    if (this.resolution===resolution && w===this.width && h===this.height) return
    this.width=w
    this.height=h
    this.resolution=resolution
    this.renderer.setDrawingBufferSize(w,h,resolution)
    this.camera.aspect=w/h
    this.camera.updateProjectionMatrix()
    this.shadowPosition=Infinity
  }

  /** 跳过刚进线路和切换视角时的编译时间，只按持续帧率调画质。 */
  sampleFrame(duration:number) {
    if (this.lastQuality!=='auto' || duration<.003 || duration>.45 || document.hidden) return
    this.samples.push(duration)
    if (this.samples.length<100) return
    const median=this.samples.sort((a,b)=>a-b)[50]
    if (median>.036 && this.performanceTier<2) this.performanceTier++
    else if (median<.016 && this.performanceTier>0) this.performanceTier--
    this.samples=[]
  }

  private lights(route:RouteScene,options:Options,train:Train,low:boolean,elapsed:number,dt:number,forecast:Forecast) {
    const {track,daylight}=route
    const d=train.state.position
    const frame=track.frame(d)
    const structure=track.environment(d)
    const tun=structure==='tunnel'
    // 场景检查器读取当前实际绘制的区间、车头位置和路网加载状态。
    const status=route.group.userData
    status.structure=structure
    status.position=d
    const block=route.segments.get(route.lastBlock)
    status.connected=!!block?.group.parent && (structure!=='elevated' || block.supported || !!route.tramTraffic)
    const platform=!!track.platform(d,4)
    const sky=lightPresets[options.day]
    const outsideVisible=daylight>0
    const key=options.day+String(tun)+String(platform)+String(low)+String(outsideVisible)
    if(key!==this.lightState) {
      this.lightState=key
      this.scene.background=new T.Color(outsideVisible?sky.fog:0x111f2b)
      this.sunlight.color.setHex(sky.sun)
      this.daylightUpper.setHex(sky.upper)
      this.daylightLower.setHex(sky.lower)
      this.renderer.shadowMap.enabled=!low && !tun && options.day!=='night'
      this.shadowPosition=Infinity
    }
    this.weather.sky.visible=outsideVisible
    const passengerAt=track.carCenter(d,passengerCar(track.line))
    const windowAt=options.camera==='carriage'?passengerAt:d
    const windowFrame=windowAt===d?frame:track.frame(windowAt)
    const inside=(windowAt===d?tun:track.environment(windowAt)==='tunnel') || track.canopy(windowAt)
    this.weather.update(forecast,options,elapsed,dt,this.camera.position,windowFrame,
      !!track.platform(windowAt,4),track.nearest(windowAt).right,inside,!!route.approaching,track.coveredStation?.center)
    // 先恢复洞外楼群和山体的雾色，再随洞口接近调整近处照明。
    const skyLight=smooth(daylight*2.7)
    const nearLight=smooth((daylight-.42)/.58)
    const haze=atmosphere.cloudHaze.value
    this.fog.color.setHex(0x111f2b).lerp(atmosphere.airColor.value,skyLight)
    this.fog.near=mix(28,mix(low?65:118,18,haze),skyLight)
    this.fog.far=mix(168,mix(low?775:1190,234,haze),skyLight)
    this.sunlight.intensity=sky.direct*this.weather.sun*nearLight
    this.ambient.color.setHex(0xe6f2ff).lerp(this.daylightUpper,nearLight)
    this.ambient.groundColor.setHex(0x899eb4).lerp(this.daylightLower,nearLight)
    this.ambient.intensity=mix(platform?3.14:1.86,sky.fill*this.weather.fill,nearLight)
    this.headlamp.intensity=mix(platform?19:111,options.day==='night'?117:18*haze,nearLight)
    const sheltered=track.sheltered(d)
    vehicleRain.value=sheltered?0:atmosphere.wetness.value
    carriageLight.daylight.value=platform?0:nearLight*this.weather.fill*(options.day==='night'?.1:1)
    carriageLight.station.value=platform?1:0
    carriageLight.sky.value.copy(atmosphere.airColor.value)
    const covered=track.sheltered(passengerAt)
    this.sideDeposits.update(covered?0:atmosphere.wetness.value,covered?0:atmosphere.snowfall.value,options.season+options.weather)
    prepareSideView(options.camera==='carriage')
    this.windshield.update(options,vehicleRain.value,sheltered?0:atmosphere.snowfall.value,train.state.speed)
    this.headlamp.position.copy(frame.local(0,1.95,-.46))
    this.headlamp.target.position.copy(track.frame(d+25).local(0,.12))
    if (Math.abs(d-this.shadowPosition)>.47 || train.doorLocked || this.lastDay!==options.day ||
        (elapsed<22 && d>0)) {
      this.lastDay=options.day
      const target=frame.local(0,0,-12)
      this.sunlight.position.copy(target).add(new V(-42,options.day==='dusk'?22:57,34))
      this.sunlight.target.position.copy(target)
      this.renderer.shadowMap.needsUpdate=true
      this.shadowPosition=d
    }
  }

  private viewpoint(train:Train,track:Track,options:Options,dt:number) {
    const s=train.state
    const d=s.position
    const f=track.frame(d)
    const platform=track.platform(d,12)
    const side=track.nearest(d).right ? 1 : -1
    const tun = track.environment(d)==='tunnel'
    const cam=this.camera
    const v=Math.min(1,s.speed/19)
    const shake=options.motion?v:0
    const wx=Math.sin(d*.39)*.009*shake
    const wy=(Math.sin(d*1.52)*.003+Math.cos(d*.5)*.006)*shake
    if(this.mode!==options.camera) {
      this.mode=options.camera
      this.recenter()
    }
    let fov=52
    if (this.mode==='cab' || this.mode==='front') {
      const forward=this.mode==='front'
      const eye=(forward?2.99:2.613)+wy+(floorHeight(train.line)-1.119)*.82
      const x=forward?0:wx+.085
      cam.position.copy(f.local(x,eye,-.38))
      const target=track.frame(d+22).local(x,eye-(forward?1.67:.66))
      cam.lookAt(target)
      fov=forward?62:51
    } else if(this.mode==='outside') {
      const streetcar=track.line.kind==='tram'
      // 跟车机位在车头前方。进入声屏廊和路堑前收回到壁内，避免隔着挡墙拍车。
      const confined=track.canopy(d) || track.canopy(d+12) || track.cutting(d) || track.cutting(d+12) ||
        crossingAt(track,d)?.roadAbove || crossingAt(track,d+12)?.roadAbove
      const close=(!streetcar && !!platform) || tun || !!confined
      const outward=close && !platform ? 1 : side
      const localX=outward*(streetcar?4.02:close ? (platform ? 2.934:1.31) : 6.93)
      const height=streetcar?3.37:close ? 2.71 : 5.85
      cam.position.copy(f.local(localX,height,streetcar?-7.9:close?-4.51:-10.73))
      cam.lookAt(f.local(.2*outward,streetcar?1.696:1.92,close?2.18:streetcar?3.89:6.62))
      fov=streetcar?43:close?52:47
      const bridge=bridgeCamera(track,d)
      if(bridge){
        cam.position.copy(f.local(bridge.x,bridge.height,-bridge.lead))
        cam.lookAt(f.local(bridge.focus,bridge.elevation,bridge.tail))
        fov=bridge.fov
      }
      const shortBridge=shortBridgeView(track,d)
      if(shortBridge){
        cam.position.copy(shortBridge.position)
        cam.lookAt(shortBridge.focus)
        fov=shortBridge.fov
      }
      // 单轨穿楼时将跟车视角移到江一侧，给出整栋站楼和车头的交会画面。
      if(train.line.id==='cq2'){
        const stop=track.stops.find(s=>s.name==='李子坝')
        if(stop && Math.abs(d-stop.distance+38)<157){
          const at=track.frame(stop.distance-track.trainLength*.5)
          const river=train.state.trip.from<train.state.trip.to?1:-1
          const before=stop.distance-d
          const nose=before-track.trainLength*.5
          // 先从江侧看到车头接近楼口，再从另一端拍到车头出楼。
          // 镜头不沿楼体横穿，避免近处外墙长时间遮住整列车。
          if(nose>8){
            const focus=Math.max(28,nose)
            const offset=Math.min(1,Math.max(0,(49-nose)/25))
            cam.position.copy(at.local(river*29,8.35,focus-19+offset*48))
            cam.lookAt(at.local(-1,5.48,focus-2.8))
            fov=46
          }else{
            const focus=Math.min(-26,nose)
            const offset=Math.min(1,Math.max(0,(-nose-15)/43))
            cam.position.copy(at.local(river*(4.7+6.6*offset),6.28+offset*.49,focus-20.2))
            cam.lookAt(at.local(-.36,3.54,focus+4.57))
            fov=39
          }
        }
      }
      // 只在主动选择跨线观察时使用侧面远景。车头驶过交叉点后继续保留车尾，
      // 再回到正常跟车距离。驾驶室及普通线路不改变机位。
      const target=this.railOverlook
      if(target?.lineId===track.line.id && !tun && target.bridge){
        const river=crossings[track.line.id]?.find(c=>Math.floor((c.main[0]+c.main[1])*.5)===target.at)
        const paired=pairedViews.find(view=>view.id===target.lineId && view.at===target.at)
        if(paired){
          // 机位锚在正向测绘轴上，两侧发车时都能对照同一座山的两处洞门与桥台。
          const anchor=track.distanceAt(paired.at)
          const delta=d-anchor
          const direction=track.isReturn()?-1:1
          const axis=track.frame(anchor,track.isReturn())
          const point=(x:number,y:number,z:number)=>axis.local(x*direction,y,z*direction)
          const pan=Math.max(-40,Math.min(49,delta*.34))*direction
          let eye,focus
          if(paired.id==='cq6' || paired.id==='cq6b'){
            const branch=paired.id==='cq6b'
            const center=track.frame(track.distanceAt(branch?0:liujiaMainAt),track.isReturn())
            const mid=-(branch?liujiaOuterGap:liujiaInnerGap)*.5
            const side=branch?-1:1
            const turn=smooth((delta+92)/207)
            eye=center.local((mid+side*mix(48,-8,turn))*direction,29+6*turn,side*(151-pan*.31)*direction)
            focus=center.local(mid*direction,1.8,side*46*direction)
          }else if(paired.id==='cqbt'){
            eye=point(-93,60,11-pan)
            focus=point(-42,0,-71-pan*.61)
          }else if(paired.at===3721){
            eye=point(-56,24,17-pan*.4)
            focus=point(-19,2.4,87-pan*.38)
          }else{
            const approach=smooth((delta+40)/130)
            eye=point(mix(42,-12,approach),mix(34,17,approach),mix(1,35,approach)-pan*.4)
            focus=point(-15,2,-66-pan*.53)
          }
          const blend=smooth((delta+154)/61)*smooth((track.trainLength+177-delta)/100)
          const gaze=cam.getWorldDirection(new V()).multiplyScalar(15).add(cam.position)
          cam.position.lerp(eye,blend)
          cam.lookAt(gaze.lerp(focus,blend))
          fov=mix(fov,56,blend)
        }else if(river){
          const at=track.distanceAt(target.at+.5)
          const delta=d-at
          const direction=train.state.trip.from<train.state.trip.to?1:-1
          const span=river.main[1]-river.main[0]
          // 先从江面一侧看主跨，再向下层轨道靠近。双层桥靠近时视点低于公路层。
          const wide=1-smooth((delta+32)/93)
          const overview=Math.min(450,Math.max(78,span*.73))
          const reach=mix(river.roadAbove?53:64,overview,wide)
          const anchor=riverFrame(track,target.at+.5)
          const sweep=Math.max(-reach*.34,Math.min(reach*.34,delta*.59))*direction
          const adjacent=(track.line.id==='cq3' && river.design==='box') || river.design==='suspension' ||
            track.line.id==='cq9' || river.design==='strut'
          const side=adjacent?-1:1
          const height=river.height??0
          const elevation=mix(river.roadAbove?3.48:8.95,Math.max(16,overview*.18+height*.16),wide)
          const eye=anchor.local(side*reach,elevation,-direction*reach*.44-sweep)
          const focus=anchor.local(0,mix(1.49,height*.23-2,wide),-sweep*.62)
          const t=smooth((delta+160)/62)*smooth((track.trainLength+127-delta)/94)
          const guidance=cam.getWorldDirection(new V()).multiplyScalar(15).add(cam.position)
          cam.position.lerp(eye,t)
          cam.lookAt(guidance.lerp(focus,t))
          fov=mix(fov,55,t)
        }
      }else if(target?.lineId===track.line.id && !tun){
        const at=track.distanceAt(target.at+.5)
        const delta=d-at
        const weight=smooth((delta+120)/75)*smooth((track.trainLength+54-delta)/57)
        if(weight>0){
          const center=track.frame(at)
          const middle=-track.gap(at)*.5
          const sign=track.stops[0].index<track.stops.at(-1)!.index?1:-1
          const id=track.line.id
          let eye=center.local(middle+sign*35,id==='sy3'||id==='cqjt'?6:9,-sign*12)
          let focus=center.local(middle,-2.61,0)
          // 两处上下层单轨贴着站台端头交会，固定在临江一侧，避开站棚和滨江路。
          if(id==='cq3'){
            eye=center.local(middle-sign*42,2.4,-sign*44)
            focus=center.local(middle,-8.7,-sign*7)
          }else if(id==='cq10'){
            eye=center.local(middle-sign*42,-1,sign*35)
            focus=center.local(middle,-1.82,sign*6)
          }
          const guidance=cam.getWorldDirection(new T.Vector3()).multiplyScalar(15).add(cam.position)
          cam.position.lerp(eye,weight)
          cam.lookAt(guidance.lerp(focus,weight))
          fov=mix(fov,54,weight)
        }
      }
    } else if (this.mode==='carriage') {
      const car=track.frame(track.carCenter(d,passengerCar(track.line)))
      const facingSide=train.current.right?1:-1
      const targetLook=s.opening && options.motion?1:0
      this.openLook=mix(this.openLook,targetLook,1-Math.exp(-dt*3))
      // 开门时退到对侧的门内凹处，视线正对门槛，给穿过过道的整个人留出画幅。
      const cabDoor=doorCenters(track.line,passengerCar(track.line))
      const short=train.line.kind==='tram'
      // 普通地铁从中部偏后的门区望向座席。单轨从第二个门区向前看，避开车端吊环和站位。
      const face=short?cabDoor[0]:cabDoor[Math.floor(cabDoor.length*.5)]
      const eyeZ=mix(short?.18:face-.24,face-.16,this.openLook)
      const eyeX=-facingSide*mix(short?.132:.045,short?.654:1.076,this.openLook)
      const eyeY=floorHeight(track.line)+mix(1.466,1.326,this.openLook)+wy
      cam.position.copy(car.local(eyeX,eyeY,eyeZ))
      const angle=mix(short?.465:.02,1.637,this.openLook)
      cam.lookAt(car.local(eyeX+Math.sin(angle)*facingSide*2,eyeY-mix(.356,.428,this.openLook),eyeZ-Math.cos(angle)*2))
      fov=mix(71,79,this.openLook)
    } else {
      const stop=track.nearest(d)
      if (platform) {
        const f0=track.platformFrame(stop)
        const short=track.line.kind==='tram'
        const z=short?6.346:9.766
        const base=short?floorHeight(track.line)-1.119:0
        cam.position.copy(f0.local(side*3.377,2.615+base,z))
        cam.lookAt(f0.local(side*1.17,2.057+base,z-2.38))
        fov=71
      } else {
        if(this.observerAt<d-26 || this.observerAt>d+75 || !this.observerAt) this.observerAt=d+45
        const fixed=track.frame(this.observerAt)
        cam.position.copy(fixed.local(tun?2.436:3.691,tun?2.19:3.13))
        cam.lookAt(f.local(0,1.871,6))
        fov=57
      }
    }
    cam.rotateY(this.look.yaw)
    cam.rotateX(this.look.pitch)
    const narrow=Math.max(0,1.51-cam.aspect)
    const adjusted=Math.min(97,(fov+narrow*38)*this.look.zoom)
    if (cam.fov!==adjusted) {
      cam.fov=adjusted
      cam.updateProjectionMatrix()
    }
  }

  hideWindshield() {
    this.windshield.hide()
    this.sideDeposits.reset()
  }

  render(train:Train,options:Options,elapsed:number,dt:number,forecast:Forecast) {
    this.resize(options.quality,options.camera)
    const uploaded=uploadPhoto(this.renderer)
    if(options.camera==='street'){
      this.hideWindshield()
      if(this.mode!=='street') {
        this.mode='street'
        this.neighborhood.reset()
        this.recenter()
      }
      this.neighborhood.render(this.renderer,this.camera,train,options,this.look)
      return true
    }
    if(train.line.kind==='tram' && !prepareTramEnds())return false
    if(this.mode==='street') {
      this.neighborhood.dispose()
      this.shadowPosition=Infinity
    }
    const low=options.quality==='low' || this.performanceTier===2
    if(!this.rig || this.rig.train!==train || this.rig.track.stops!==train.stops || this.rig.day!==options.day) {
      if(this.rig?.train!==train || this.rig.track.stops!==train.stops){
        this.windshield.reset()
        this.sideDeposits.reset()
      }
      this.rig?.dispose()
      this.rig=new RouteScene(train,options.day,this.programs)
      if(this.rig.tramTraffic || this.rig.horizon.clearance || this.bootstrap==='compiling')this.bootstrap='new'
      this.scene.add(this.rig.group)
      this.lightState=''
      this.recenter()
    }
    this.rig.update(options,dt,low,elapsed,this.look.yaw<-.46)
    this.viewpoint(train,this.rig.track,options,dt)
    this.rig.horizon.focusTrees(this.camera.position,elapsed)
    this.lights(this.rig,options,train,low,elapsed,dt,forecast)
    if(this.rig.horizon.group.visible && this.rig.horizon.clearance) {
      this.rig.horizon.clearance.align(train.state.position)
      this.rig.horizon.clearance.camera(this.camera,this.canvas)
    }
    if(this.bootstrap==='new'){
      // 电车街首屏包括路面、两侧楼房、树冠和车流。等近景加入场景再一起编译。
      if(this.rig.waitingForStreet)return false
      // 冷启动时先把着色器交给驱动并行编译。浏览器可以继续响应按键、载入地形。
      this.bootstrap='compiling'
      const current=this.rig
      void this.renderer.compileAsync(this.scene,this.camera)
        .catch(error=>console.warn('场景预编译中断，按需载入',error))
        .finally(()=>{if(this.rig===current)this.bootstrap='ready'})
    }
    if(this.bootstrap==='compiling')return false
    this.rig.reflections.update(this.renderer,this.scene,this.camera,this.rig.horizon.clearance,
      train.state.position,this.windshield,low)
    this.renderer.render(this.scene,this.camera)
    this.windshield.render(this.renderer,options)
    const horizon=this.rig.horizon
    if(this.rig.daylight>0){
      for(const platform of this.rig.platforms.values()){
        const ahead=platform.stop.distance-train.state.position
        if(platform.stop.type==='tunnel' && ahead>85 && ahead<540){
          if(this.rig.reflections.prepareArrival(this.renderer,platform.group,low))break
          // 进洞后一小段仍能透过洞口看见街道，倒影也会使用无日照的路面和地形。
          this.rig.reflections.prepareEntrance(this.renderer,horizon.group,low)
          break
        }
      }
    }
    if(this.rig.approaching && !horizon.group.visible && horizon.streetReady){
      this.rig.reflections.prepareStreet(this.renderer,low,!low && options.day!=='night')
    }
    const groundUploaded=this.rig.approaching && !horizon.group.visible &&
      horizon.prepare(this.renderer,this.programs,!uploaded)
    if(!uploaded && !groundUploaded)this.programs.bindNext()
    return true
  }

  get passingDistance() {
    return this.rig?.other.distanceFromTrain(this.rig.train.state.position) ?? Infinity
  }

  dispose() {
    this.abort.abort()
    this.viewport.disconnect()
    this.neighborhood.dispose()
    this.rig?.dispose()
    this.weather.dispose()
    this.sideDeposits.reset()
    this.windshield.dispose()
    this.sunlight.dispose()
    this.headlamp.dispose()
    this.renderer.dispose()
  }
}
