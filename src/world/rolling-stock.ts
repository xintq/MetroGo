import * as T from 'three'
import type { Line, Stop } from '../game/network'
import type { Train } from '../game/train'
import type { CameraMode } from '../game/fleet'
import { Batch, contact, type Materials, PI, release, smooth } from './primitives'
import { CAR_LENGTH, type Track } from './track'
import { CarriageCrowd,Passenger } from './passengers'
import type { DriverSeat } from './cab-detail'
import { driverModels,seatDriver } from './driver'
import { DOORS, MONORAIL_DOORS } from './vehicle-layout'
import { carriageDoor, carriagePanel } from './car-side'
import { photographicNose, roofStripe } from './livery'
import { destination, operatorDecal } from './vehicle-photo'
import { Gangway,vestibule } from './gangway'
import { TramCar } from './tram'

const LIGHT = 0xf3f6f7
const HULL = 0xd7e0e5
const L = CAR_LENGTH/2

function markings(b:Batch,line:Line,side:number,dest:Stop) {
  const {name,logo}=operatorDecal(b.m,line)
  // 侧面文字采用统一的可读方向，左右两侧图形均排在字样的左边。
  const y=line.id.startsWith('dl3')?1.158:line.id==='qd8'||line.id==='qd1'||line.id==='qd2'?1.216:1.324
  const center=side*1.468
  const facing=side*PI/2
  const span=line.city==='cq'?1.04:.671
  const emblemWidth=line.city==='cq'?.386:.15
  b.panel(logo,center,y,side*(span*.5+emblemWidth*.5+.046),emblemWidth,.15,facing)
  b.panel(name,center,y,0,span,.135,facing)
  // 中部门上方独立的去向屏和金属压条。
  const z=(line.kind==='monorail'?MONORAIL_DOORS[0]:DOORS[1])-L
  b.box(0x2a343c,side*1.453,3.407,z,.031,.203,1.219,b.m.metal)
  b.panel(destination(b.m,dest,line),side*1.472,3.407,z,1.173,.17,facing)
}

function bogie(b:Batch,z:number) {
  const m=b.m
  b.box(0x303942,0,.597,z,2.28,.414,3.067)
  for(const s of [-1,1]){
    b.box(0x4c555b,s*1.067,.556,z,.21,.349,3.32)
    b.box(0x26313b,s*.762,.44,z,1.028,.138,2.045)
    for(const k of [-1,1]){
      b.pole(0x2d353d,s*.746,.388,z+k*1.06,.782,.2,m.metal,0,PI/2)
      b.pole(0x7d8a8b,s*.852,.385,z+k*1.06,.611,.133,m.metal,0,PI/2)
      b.pole(0x3f454e,s*1.187,.415,z+k*1.06,.315,.16,m.metal,0,PI/2)
    }
    b.pole(0x191f21,s*1.127,.581,z,.367,.382)
  }
}

/** 跨座式单轨在梁顶走行。梁两侧水平布置引导轮和稳定轮，轮胎不穿过梁体。 */
function rubberTruck(b:Batch,z:number) {
  const m=b.m
  const tire=0x202929
  b.box(0x404c50,0,.533,z,1.935,.293,3.664)
  for(const s of [-1,1]){
    b.box(0x35434b,s*.833,.137,z,.245,.796,3.752)
    for(const dir of [-1,1]){
      const axle=z+dir*1.098
      b.pole(tire,s*.184,.379,axle,.753,.319,m.metal,0,PI/2)
      b.pole(0x859195,s*.724,.38,axle,.352,.245,m.metal,0,PI/2)
      b.pole(tire,s*.687,-.228,axle,.521,.183)
      b.pole(0xa0a5a2,s*.687,-.353,axle,.383,.059,m.metal)
    }
    b.box(0x52636c,s*.784,-.467,z,.267,1.229,.446)
    b.box(0x39464d,s*.746,-.835,z,.349,.184,.491)
    b.pole(tire,s*.665,-1.066,z,.467,.19)
    b.pole(0x99a9b0,s*.665,-1.193,z,.27,.078,m.metal)
  }
}

function roof(b:Batch,line:Line,hasPantograph:boolean,trim:number) {
  b.soft(0xc3cdd5,0,3.617,trim*.5,2.75,.292,CAR_LENGTH-.43-Math.abs(trim),b.m.metal)
  for(const s of [-1,1]){
    b.soft(0x9daeb6,0,3.852,s*4.452,2.229,.412,3.44)
    for(let i=0;i<11;i++) b.box(0x59666e,0,4.063,s*4.452-1.11+.223*i,1.61,.036,.089)
    b.box(0xdce3e4,s*1.196,3.755,trim*.5,.085,.108,CAR_LENGTH-1.119-Math.abs(trim))
    b.box(0x8e9ba2,s*.681,3.775,0,.108,.125,14)
  }
  if (line.city==='qd' || line.kind==='monorail' || !hasPantograph) return
  for(const s of [-1,1]){
    b.pole(0x863e2f,s*.471,3.919,-1,.152,.338)
    b.beam(0x303b43,[s*.471,4.034,-1],[s*.471,4.474,.587],.065)
    b.beam(0x303b43,[s*.471,4.474,.587],[s*.322,5.032,-.88],.06)
    b.beam(0x646e6d,[s*.5,4.48,.587],[s*.36,4.902,-.88],.043)
  }
  b.box(0x232e36,0,5.021,-.88,1.825,.047,.224)
}

function sidePanel(b:Batch,side:number,start:number,end:number,line:Line,first:boolean) {
  const width=end-start
  if(width<.11)return
  const center=(start+end)*.5
  if(line.kind==='monorail' && width>5){
    const panels=3
    for(let i=0;i<panels;i++)carriagePanel(b,line,side,start+(i+.5)*width/panels,width/panels,false)
    return
  }
  carriagePanel(b,line,side,center,width,first && center<-3 && width>1.46)
}

function interior(b:Batch,line:Line,dest:Stop,index:number,detailed:boolean) {
  const m=b.m
  const doors=line.kind==='monorail'?MONORAIL_DOORS:DOORS
  // 首尾各留出独立驾驶室，内饰从司机室隔墙开始。
  const start=-L+(index===0?2.104:.425)
  const finish=L-(index===line.cars-1?2.104:.425)
  const length=finish-start
  const middle=(start+finish)*.5
  b.box(0x718a90,0,1.104,middle,2.704,.027,length)
  b.box(0xeff4f5,0,3.27,middle,2.753,.078,length,m.flat)
  b.box(0xd1dad9,0,3.181,middle,.957,.092,length)
  for(let z=start+.29;z<finish-.13;z+=.946) b.box(0x879697,0,3.128,z,.738,.017,.041)
  for(const s of [-1,1]){
    b.box(0xfffffa,s*.766,3.194,middle,.254,.055,length,m.flat)
    // 顶棚边条只铺设在座位段，车门上方留出完整的显示屏净空。
    b.box(0xd0dde0,s*1.071,3.201,middle,.26,.043,length,m.metal)
    b.beam(0xc6ceca,[s*.471,2.987,start+.14],[s*.471,2.987,finish-.14],.052,m.metal)
    for(let j=0;j<22;j++){
      const z=-8.28+j*.79
      if(Math.abs(z)>7.18 || doors.some(d=>Math.abs(d-L-z)<1.056)) continue
      b.box(0x33434b,s*.471,2.884,z,.037,.193,.039)
      b.beam(line.color,[s*.471,2.796,z],[s*.471,2.669,z+.109],.031)
      b.beam(line.color,[s*.471,2.796,z],[s*.471,2.669,z-.109],.031)
      b.beam(line.color,[s*.471,2.669,z-.111],[s*.471,2.669,z+.111],.034)
    }
    for (const [k,d] of doors.entries()) {
      const z=d-L
      b.box(0xf0f2ed,s*1.283,3.106,z,.113,.234,1.837)
      b.box(0x182b39,s*1.213,3.089,z,.071,.181,1.382)
      if(detailed)b.panel(destination(m,dest,line),s*1.173,3.088,z,1.324,.16,-s*PI/2)
      b.box(0x657880,s*1.286,2.988,z,.128,.025,1.586,m.metal)
      b.box(0x46525c,s*1.277,1.126,z,.31,.027,1.532,m.metal)
      b.box(0xfdd24b,s*1.184,1.145,z,.107,.015,1.51)
      for (const dir of [-1,1]) {
        b.box(0x6a7c87,s*1.267,2.042,z+dir*.766,.106,1.864,.068,m.metal)
        b.box(0xefffff,s*1.205,2.042,z+dir*.811,.051,1.864,.037)
      }
      for (const dir of [-1,1]) {
        b.pole(0xc4d2d7,s*.748,2.077,z+dir*.913,.044,1.941,m.metal)
        b.beam(0xb3c6c6,[s*.748,3.04,z+dir*.913],[s*.471,2.987,z+dir*.913],.042,m.metal)
        b.box(0xc2d8d5,s*1.058,1.926,z+dir*.942,.519,1.28,.052,m.glass)
      }
      if(line.kind==='monorail'){
        if(!k)for(const mid of [-6.61,0,6.61]){
          const size=mid?2.54:6.34
          if((mid<0 && index===0) || (mid>0 && index===line.cars-1))continue
          b.box(0xd4e1df,s*1.168,1.365,mid,.271,.42,size)
          b.soft(0x398fb1,s*1.026,1.537,mid,.589,.126,size,m.metal)
          b.soft(0x62b3c5,s*1.246,1.786,mid,.122,.52,size,m.metal,0,0,-.074*s)
          for(let offset=-size*.5+.5;offset<size*.5;offset+=.79){
            b.box(0x81b6d2,s*1.068,1.588,mid+offset,.437,.027,.014)
          }
        }
      }else if(k<3){
        const seatZ=z+2.151
        b.box(0xc1ced3,s*1.147,3.105,seatZ,.322,.127,2.367,m.metal,0,0,-s*.29)
        b.box(0xd9e2dd,s*1.178,1.383,seatZ,.271,.43,2.294)
        b.soft(0x3685b5,s*1.016,1.537,seatZ,.599,.127,2.366,m.metal)
        b.soft(0x4f9fd3,s*1.243,1.786,seatZ,.133,.508,2.366,m.metal,0,0,-.074*s)
        for(let i=0;i<5;i++) {
          b.box(0x73adc5,s*1.171,1.556,seatZ-1.151+i*.574,.282,.112,.019)
        }
      }
    }
    if(detailed && ((s===1 && index<2) || (s===-1 && index>0))) {
      vestibule(b,s)
      continue
    }
    const edge=s<0?start:finish
    b.box(0xe6ebe4,0,2.186,edge,2.72,2.172,.092)
    b.soft(0x425969,0,2.152,edge-s*.06,1.298,2.06,.085)
    b.box(0xadbfc4,0,2.174,edge-s*.116,1.097,1.984,.06)
    b.box(0x344452,0,2.189,edge-s*.149,.021,1.954,.05)
    for(const k of [-1,1]) b.soft(0x425869,k*.264,2.435,edge-s*.171,.381,.838,.06)
  }

}

class Car {
  group=new T.Group()
  private leaves:T.Group[][]=[]
  crowd?:CarriageCrowd
  seat?:DriverSeat
  constructor(m:Materials,line:Line,dest:Stop,index:number,opposing:boolean) {
    const front=index===0
    const rear=index===line.cars-1
    // 第二节向两个方向都能穿过折棚看入相邻车厢。
    const detailed=!opposing && index<=2
    const b=new Batch(m)
    const length=CAR_LENGTH-.27
    const trim=front?.754:rear?-.754:0
    const mono=line.kind==='monorail'
    const doors=mono?MONORAIL_DOORS:DOORS
    this.group.scale.z=(line.carLength??CAR_LENGTH)/CAR_LENGTH
    if(!mono){
      b.panel(contact(m,true),0,.026,0,4.17,23.11,0,-PI/2)
      for (const z of [-6.43,6.43]) b.panel(contact(m),0,.034,z,4.3,6.2,0,-PI/2)
    }
    b.box(0x414953,0,.805,trim*.5,2.614,.433,length-Math.abs(trim))
    b.box(0x272e36,0,.594,0,2.08,.396,8.488)
    b.box(HULL,0,1.022,0,2.837,.178,length,m.metal)
    b.box(HULL,0,3.454,trim*.5,2.81,.174,length-Math.abs(trim),m.metal)
    for(const z of [-6.331,6.331]){
      if(mono)rubberTruck(b,z)
      else bogie(b,z)
    }
    if(mono)for(const side of [-1,1]){
      b.box(0x596366,side*1.257,.684,0,.068,.601,18.75,b.m.metal)
      b.box(0xa6afb2,side*1.284,.968,0,.052,.09,18.75,b.m.metal)
      for(let j=0;j<20;j++)b.box(0x343e43,side*1.299,.688,-2.36+j*.238,.021,.371,.038)
    }
    roof(b,line,index%2===1,trim)
    if(front || rear) {
      b.at(0,0,0,rear?PI:0)
      const seat=photographicNose(b,line,front,dest)
      if(front)this.seat=seat
      b.at()
    }
    if(!front && !detailed) b.box(0x333e47,0,2.23,-L+.112,2.331,2.487,.38)
    if(!rear && (!detailed || index===2)) b.box(0x38414b,0,2.23,L-.104,2.337,2.49,.38)
    for(const side of [-1,1]){
      const x=side*1.392
      let start=-L+(front?1.283:.112)
      const sliders=[new Batch(m),new Batch(m)]
      for(const location of doors){
        const z=location-L
        sidePanel(b,side,start,z-.73,line,front)
        start=z+.73
        // 门袋上方封闭到车顶，给门扇、室内显示屏与站台屏蔽门各留独立空间。
        b.box(LIGHT,side*1.368,3.345,z,.12,.294,1.473)
        b.box(0xa6b6be,side*1.3,3.099,z,.06,.215,1.464)
        b.box(0x687881,x,3.227,z,.11,.053,1.476)
        for (const half of [-1,1]) {
          b.box(0x36434d,x,2.153,z+half*.734,.111,2.09,.035)
          const moving=opposing?b:sliders[half===-1?0:1]
          carriageDoor(moving,line,side,half,z+half*.362)
        }
        b.box(0x434d52,x+side*.044,3.278,z,.021,.061,.17)
        b.box(0xffce68,x+side*.056,3.278,z,.012,.033,.122,m.flat)
      }
      sidePanel(b,side,start,L-(rear?1.283:.119),line,front)
      b.box(0x546774,x,1.081,0,.057,.086,length)
      roofStripe(b,line,side,front,rear)
      markings(b,line,side,dest)
      if(!opposing) {
        const pair=sliders.map(slider=>{
          const g=new T.Group()
          slider.finish(g,false)
          this.group.add(g)
          return g
        })
        this.leaves.push(pair)
      }
    }
    interior(b,line,dest,index,detailed)
    if(!opposing && index===1){
      const people=new T.Group()
      people.scale.z=1/this.group.scale.z
      this.group.add(people)
      this.crowd=new CarriageCrowd(m,people,line)
    }
    b.finish(this.group)
  }

  update(door:number,right:boolean) {
    this.leaves.forEach((pair,i)=>{
      const gap=(i===1)===right ? smooth(door) : 0
      for(const [j,g] of pair.entries()){
        // 塞拉门先向车外让开门框，然后沿车身平移，关闭时顺序相反。
        g.position.z=smooth((gap-.12)/.88)*(j===0?-1:1)*.74
        g.position.x=smooth(gap/.12)*(right?1:-1)*.126
      }
    })
  }
}

/** 对向车车尾朝里程增加的一侧，停车位置比同一站的本车停车标早一个车长。
 * 只在整条线路的物理终点收车，短交路的起止站不应变成街上的折返点。 */
export function oppositeTrain(track:Track,position:number,elapsed:number){
  const first=track.stops[0].at
  const span=track.line.stations.at(-1)!.at
  const forward=first<track.stops.at(-1)!.at
  const arrival=(forward?-first:first-span)-track.trainLength
  const departure=arrival+span
  const speed=track.line.kind==='tram'?9.6:13.8
  const gap=1390
  // 始发时，邻线来车进站停稳，等驾驶员驶离后才调度下一班。
  const wave=(track.stops[0].right?10.75:28)-speed*elapsed
  const run=position-arrival<340?0:Math.ceil((position-370-wave)/gap)
  const free=wave+run*gap
  const stopping=speed*speed/(2*1.12)
  // 匀加减速过渡到停车标。速度在两端连续，列车不会开进站外公路。
  const eased=(remaining:number)=>{
    if(remaining>=stopping)return remaining
    return Math.max(0,remaining+stopping)**2/(4*stopping)
  }
  if(free<arrival+stopping)return arrival+eased(free-arrival)
  if(free>departure-stopping)return departure-eased(departure-free)
  return free
}

export class RollingStock {
  group=new T.Group()
  private cars:(Car|TramCar)[]=[]
  private links:Gangway[]=[]
  private travelTime=0
  private lastDistance=0
  private driver?:Passenger
  constructor(private m:Materials,private track:Track,private opposing:boolean){
    const from=track.stops[0],to=track.stops.at(-1)!
    const terminal=opposing?from:to
    const clockwise=(to.index>from.index)!==opposing
    const dest=track.line.loop && from.name===to.name?
      {...terminal,name:clockwise?'内环运行':'外环运行'}:terminal
    for(let i=0;i<track.line.cars;i++){
      const car=track.line.kind==='tram'?new TramCar(m,track.line,dest,i,opposing):new Car(m,track.line,dest,i,opposing)
      this.cars.push(car)
      this.group.add(car.group)
      if(i>0 && i<=2 && (!opposing || track.line.kind==='tram')) {
        const link=new Gangway(m,track.line)
        this.links.push(link)
        this.group.add(link.mesh)
      }
    }
  }

  /** 车外近景才装入司机。驾驶室视角中本车模型隐藏，避免人物遮挡玩家视线。 */
  private operate(dt:number,visible:boolean){
    const car=this.cars[0]
    const seat=car.seat
    if(!seat || !visible){
      if(this.driver)this.driver.root.visible=false
      return
    }
    if(!this.driver){
      const seed=(this.track.crowdSeed+(this.opposing?1:0))>>>0
      const model=driverModels[seed%driverModels.length]
      this.driver=new Passenger(this.m,(seed%73)*9+6,true,model,seat)
      seatDriver(this.driver.root,seat,model,car.group,this.track.line.kind==='tram')
    }
    this.driver.root.visible=true
    this.driver.pose('Sit',dt)
  }

  update(train:Train,camera:CameraMode,dt:number) {
    const s=train.state
    this.group.visible=this.opposing || !['cab','front'].includes(camera)
    if (!this.group.visible) return
    let noseDistance=s.position
    if(this.opposing) {
      // 首次发车后对向列车驶入站台，随后按行车时间沿相邻轨道交会。
      if (s.position>.01 || this.travelTime>0) this.travelTime+=dt
      const start=this.track.stops[0].right ? 10.75 : 28
      if(this.track.line.kind==='tram' || Number.isFinite(this.track.railStart) || Number.isFinite(this.track.railEnd)){
        noseDistance=oppositeTrain(this.track,s.position,this.travelTime)
      }else if(this.travelTime<24 && s.position<440) {
        noseDistance=start-Math.min(this.travelTime*5.45,99)
      } else {
        const relative=(s.position+this.travelTime*13.8+675)%1390
        noseDistance=s.position+795-relative
      }
      if (noseDistance-s.position < -250 || noseDistance-s.position>650) {
        this.group.visible=false
        return
      }
      this.lastDistance=noseDistance
    }
    for (let i=0;i<this.cars.length;i++){
      const car=this.cars[i]
      const d=this.track.carCenter(noseDistance,i,this.opposing)
      const frame=this.track.frame(d,this.opposing)
      frame.place(car.group)
      if (this.opposing) car.group.rotation.set(-frame.pitch,frame.yaw+PI,0,'YXZ')
      else {
        car.update(s.door,train.current.right)
        car.crowd?.update(train,dt,this.track)
      }
    }
    this.operate(dt,this.opposing?Math.abs(noseDistance-s.position)<116:camera==='outside'||camera==='platform')
    for(const [i,link] of this.links.entries()){
      link.update(this.cars[i].group,this.cars[i+1].group,noseDistance)
    }
  }

  distanceFromTrain(position:number) { return this.lastDistance-position }

  dispose() {
    this.driver?.dispose()
    this.cars.forEach(car=>car.crowd?.dispose())
    release(this.group)
  }
}
