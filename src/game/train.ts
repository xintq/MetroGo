import { doorCue } from '../audio/doors.ts'
import { byId, itinerary, limitFor, loopDirection, shortName, transfers, validTrip } from './network.ts'
import type { Line, Stop, Trip } from './network.ts'
import {openRailEnds,terminalReach} from './rail-limits.ts'
import {carLength} from '../world/vehicle-layout.ts'

export type Phase = 'ready' | 'driving' | 'arrived' | 'missed' | 'complete'
export type TrainEvent = 'depart' | 'brake' | 'near' | 'platform' | 'arrive' | 'open' | 'close' | 'shut' | 'board' | 'miss' | 'finish' | 'reverse'
export interface SavedTrain {
  id: string
  trip: Trip
  auto: boolean
  held: boolean
  phase: Phase
  current: number
  position: number
  speed: number
  power: number
  door: number
  opening: boolean
  doorDelay: number
  boarded: boolean
  dwell: number
  passengers: number
  stopsServed: number
  score: number
  totalRiders: number
  legs: number
  error: number
  emergency: boolean
  near: boolean
  platformCalled: boolean
  braking: boolean
  corrected: boolean
}

export const DWELL_SECONDS = 5.65
export const BRAKE = 0.83
export const PRECISION = 1.5
export const MAX_STEP = 1 / 60

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
const approachValue = (x: number, goal: number, step: number) => x + clamp(goal - x, -step, step)

function initialState(id: string, trip: Trip, auto: boolean): SavedTrain {
  if (!validTrip(trip)) throw new Error('区间无效')
  return {
    id, trip, auto, held:false, phase:'ready', current:0,
    position:0, speed:0, power:0, door:0, opening:false, doorDelay:0, boarded:false, dwell:0,
    passengers:trip.lineId==='dl201'?24:trip.lineId==='dl202'?52:byId[trip.lineId].cars*42, stopsServed:0, score:0, totalRiders:0,
    legs:0, error:0, emergency:false, near:false, platformCalled:false, braking:false, corrected:false,
  }
}

export class Train {
  // 乘客外观由本次行程的固定种子决定，客户端切换视角或读档不重新抽取。
  crowdSeed=Math.floor(Math.random()*4294967296)
  state: SavedTrain
  stops: Stop[]
  line: Line
  private readonly hasSectionLimits:boolean
  acceleration = 0
  phaseTime = 0
  lastExchange = {enter:0, leave:0}
  onEvent: (ev: TrainEvent) => void = () => {}

  constructor(id: string, trip: Trip, auto = false) {
    this.state = initialState(id, trip, auto)
    this.line = byId[trip.lineId]
    this.hasSectionLimits=this.line.stations.some((_,i)=>limitFor(this.line,i)!==this.line.speed)
    this.stops = itinerary(trip)
  }

  static restore(input: SavedTrain) {
    if (!input || typeof input.id !== 'string' || !/^[A-Z]{2}\d{2,5}$/.test(input.id)) throw new Error('车次无效')
    const train = new Train(input.id, input.trip)
    input.platformCalled ??= false
    input.doorDelay ??= 0
    const s = train.state
    for (const k of Object.keys(s) as (keyof SavedTrain)[]) {
      const value = input[k]
      if (typeof value !== typeof s[k] || (typeof value==='number' && !Number.isFinite(value))) throw new Error('存档缺少有效字段')
    }
    if (!['ready','driving','arrived','missed','complete'].includes(input.phase) ||
        !Number.isInteger(input.current) || !train.stops[input.current] ||
        input.position<0 || input.position>train.end.distance+1000 || input.speed<0 || input.speed>40 ||
        input.door<0 || input.door>1 || input.doorDelay<0 || input.doorDelay>6 || Math.abs(input.power)>4 ||
        (input.phase==='driving' && (input.door>0 || input.opening || input.current===train.stops.length-1)) ||
        (input.phase!=='driving' && input.speed>0)) throw new Error('列车状态无效')
    train.state = {...input}
    // 老存档可能曾经越过现在的车挡。停在车挡前，仍须按原操作对位才能上下客。
    if(train.state.position>train.endLimit){
      train.state.position=train.endLimit
      train.state.speed=0
    }
    return train
  }

  get current() { return this.stops[this.state.current] }
  get end() { return this.stops[this.stops.length - 1] }
  get originLabel() {
    const start=shortName(this.stops[0].name)
    if(!this.line.loop)return start
    const direction=loopDirection(this.state.trip)
    return this.stops[0].name===this.end.name?direction+'一周':direction+' · '+start
  }
  get directionLabel() {
    const prefix=loopDirection(this.state.trip) || '开往'
    return prefix+' '+shortName(this.end.name)
  }
  get nextIndex() {
    let i = this.state.current + 1
    while (this.stops[i]?.pass) i++
    return Math.min(i, this.stops.length-1)
  }
  get next() { return this.stops[this.nextIndex] }
  get last() { return this.state.current===this.stops.length-1 }
  get remaining() { return Math.max(0, this.next.distance-this.state.position) }
  get speedKmh() { return this.state.speed * 3.6 }
  get limit() {
    if(!this.hasSectionLimits)return this.line.speed
    const {trip,position} = this.state
    const at = this.stops[0].at + Math.sign(trip.to-trip.from) * position
    const i = this.line.stations.findIndex(s=>s.at>at)
    return limitFor(this.line,i<0 ? this.line.stations.length-2 : Math.max(0,i-1))
  }
  get stopDistance() { return this.state.speed**2 / (2*BRAKE) + this.state.speed*0.55 }
  /** 物理端站保留车挡前六米。区间练习在中途站结束时，列车仍有正线可用。 */
  get endLimit(){
    const last=this.end.index
    if(this.line.loop || (last!==0 && last!==this.line.stations.length-1))return Infinity
    const tram=this.line.kind==='tram'
    const reach=tram?terminalReach:openRailEnds[this.line.id]?.[last===0?0:1]
    if(!reach)return Infinity
    const step=tram?2:4
    const end=this.end.distance+reach-this.line.cars*carLength(this.line)*.5
    return Math.floor(end/step)*step-6
  }
  /** 紧急制动先撤去牵引，再以最大制动力减速。给建立制动力和两次指令之间留出时间。 */
  get needsEndBrake(){
    const s=this.state
    if(s.phase!=='driving' || s.held || s.auto || s.braking || s.emergency || s.speed<=0)return false
    const room=this.endLimit-s.position
    const delay=Math.max(0,(this.acceleration+1.52)/3.4)
    const peak=s.speed+Math.max(0,this.acceleration)**2/6.8
    return room<=peak*(delay+.21)+peak*peak/(2*1.45)+.25
  }
  get atPlatform() { return ['ready','arrived','complete'].includes(this.state.phase) }
  get openingTime() {return doorCue(this.line.id,'open').seconds}
  get closingTime() {return doorCue(this.line.id,'close').seconds}
  get doorLocked() { return this.state.door>0 || this.state.opening }
  get passengerSide() { return (this.atPlatform ? this.current : this.next).right ? '右' : '左' }
  get canAlign() {
    const s = this.state
    return s.phase==='missed' || (s.phase==='driving' && s.speed===0 && this.remaining<=50)
  }
  get controlStatus() {
    const s = this.state
    if (s.held) return '暂停运营'
    if (s.phase==='complete') return '已到终点'
    if (s.phase==='missed') return '等待对位'
    if (s.opening) return s.door<1 ? '正在开门' : '乘客上下车'
    if (s.door>0) return '正在关门'
    if (s.phase==='arrived') return '等待开门'
    if (s.phase==='ready') return '准备发车'
    if (s.emergency && s.speed>0) return '紧急制动'
    if (s.braking) return '进站制动'
    if (!s.speed) return '区间停车'
    if (s.power < 0) return '制动'
    if (this.speedKmh >= this.limit-0.1) return '限速巡航'
    return s.power>0 ? '牵引' : '惰行'
  }

  setAuto(value: boolean) {
    const s = this.state
    s.auto = value
    s.held = false
    this.phaseTime = 0
    if (!value) {
      s.power = 0
      s.braking = false
    }
  }

  setPower(notch: number): string {
    const s = this.state
    if (s.held) return '请先恢复这列车的运营'
    if (this.doorLocked) return '车门尚未关好，请先关门'
    if (s.phase==='arrived') return '列车已停稳，请先开门让乘客上下车'
    if (s.phase==='complete') return '到达终点，可以折返了'
    if (s.phase==='missed') return '请先将列车对准停车标'
    if (s.auto) this.setAuto(false)
    s.power = clamp(Math.round(notch),-4,4)
    if (s.power>=0) s.emergency=false
    if (s.power<0) s.braking=false
    if (s.phase==='ready' && s.power>0) {
      s.phase='driving'
      s.boarded=false
      s.dwell=0
      s.near=false
      s.platformCalled=false
      s.corrected=false
      s.error=0
      this.phaseTime=0
      this.onEvent('depart')
    }
    return ''
  }

  emergencyBrake() {
    if (this.state.phase!=='driving') return
    this.setAuto(false)
    this.state.power=-4
    this.state.emergency=true
  }

  toggleDoor(): string {
    const s = this.state
    if (s.held) return '请先恢复运营'
    if (!this.atPlatform) return this.canAlign ? '先对准停车标，再开门' : '只有在站台停稳后才能开门'
    if (s.phase==='complete') return '请先选择折返'
    if (s.opening) {
      if (!s.boarded) return '乘客还在上下车，请稍等'
      s.opening=false
      s.doorDelay=doorCue(this.line.id,'close').lead
      this.onEvent('close')
    } else {
      if (s.door>0) return '正在关门，请稍等'
      s.opening=true
      s.doorDelay=doorCue(this.line.id,'open').lead
      s.dwell=0
      s.boarded=false
      s.power=0
      this.onEvent('open')
    }
    return ''
  }

  private exchange() {
    const s=this.state
    const interchange = transfers(this.line, this.current.name).length
    const arrivals = (this.current.index*17 + this.line.cars*3 + s.legs*7) % 52
    const limited=this.line.kind==='tram'
    const capacity=this.line.id==='dl201'?90:this.line.id==='dl202'?242:this.line.cars*(this.line.kind==='monorail'?164:240)
    const factor=limited?this.line.cars===1?.146:.294:1
    const leave=this.last?s.passengers:Math.min(s.passengers,Math.round((26+arrivals+interchange*14)*factor))
    const demand=Math.round((38+(this.current.index*29+12)%54+interchange*24)*factor)
    const enter=this.last?0:Math.min(demand,Math.max(0,capacity-s.passengers+leave))
    this.lastExchange={enter,leave}
    s.passengers=clamp(s.passengers-leave+enter,0,capacity)
    s.totalRiders += leave
    s.stopsServed++
    const points = s.corrected ? 60 : Math.max(70, 100 - Math.round(Math.abs(s.error)*18))
    s.score += points
    this.onEvent('board')
  }

  private doors(dt: number) {
    const s=this.state
    // 提示音期间门扇保持不动。跨过时间边界时只用剩余时间推进下一阶段。
    const cue=doorCue(this.line.id,s.opening?'open':'close')
    if(s.doorDelay>0) {
      const elapsed=Math.min(dt,s.doorDelay)
      dt-=elapsed
      s.doorDelay-=elapsed
      if(dt<=0)return
    }
    const slide=cue.seconds-cue.lead
    if (s.opening) {
      const used=Math.min(dt,(1-s.door)*slide)
      s.door=Math.min(1,s.door + used/slide)
      if (s.door<1-1e-8) return
      s.door=1
      s.dwell+=dt-used
      if (s.dwell>=DWELL_SECONDS && !s.boarded) {
        s.boarded=true
        if (s.phase==='arrived') this.exchange()
      }
      if (s.auto && s.dwell>=DWELL_SECONDS+1.35) this.toggleDoor()
    } else if (s.door>0) {
      s.door=Math.max(0,s.door - dt/slide)
      if (s.door>1e-8) return
      s.door=0
      s.phase = this.last ? 'complete' : 'ready'
      this.phaseTime=0
      this.onEvent('shut')
      if (this.last) {
        s.legs++
        this.onEvent('finish')
      }
    }
  }

  private arrive() {
    const s=this.state
    const target = this.nextIndex
    s.error = s.position - this.stops[target].distance
    s.current=target
    s.phase='arrived'
    s.power=0
    s.speed=0
    s.braking=false
    s.emergency=false
    s.boarded=false
    this.acceleration=0
    this.phaseTime=0
    this.onEvent('arrive')
  }

  align() {
    if (!this.canAlign) return
    this.state.position=this.next.distance
    this.state.corrected=true
    this.arrive()
  }

  reverse() {
    if (this.state.phase!=='complete') return
    const {trip, auto, id, score, totalRiders, stopsServed, legs} = this.state
    const reversed = {...trip, from:trip.to, to:trip.from}
    this.state = {...initialState(id,reversed,auto),score,totalRiders,stopsServed,legs}
    this.stops=itinerary(reversed)
    this.crowdSeed=(Math.imul(this.crowdSeed,1664525)+1013904223)>>>0
    this.phaseTime=0
    this.onEvent('reverse')
  }

  /** 固定小步积分，所有速度用 m/s，距离用 m。辅助停车的制动曲线按 v² = 2as 计算。 */
  tick(dt: number, assisted: boolean) {
    const s=this.state
    if (s.held || dt<=0) return
    this.phaseTime+=dt
    if (this.doorLocked) {
      this.doors(dt)
      return
    }
    if (s.auto) {
      if (s.phase==='ready' && this.phaseTime>1.3) {
        this.setPower(4)
        s.auto=true
      } else if (s.phase==='arrived' && this.phaseTime>=1.15) this.toggleDoor()
      else if (s.phase==='missed') this.align()
      else if (s.phase==='complete' && this.phaseTime>4) this.reverse()
    }
    if (s.phase!=='driving') return
    const remaining = this.next.distance-s.position
    const oldSpeed=s.speed
    const maxSpeed = this.limit/3.6
    const protectedStop = assisted || s.auto
    if (remaining<=Math.max(260, this.stopDistance+65) && !s.near) {
      s.near=true
      this.onEvent('near')
    }
    if(!s.platformCalled && remaining<=Math.max(9,s.speed*2.7)) {
      s.platformCalled=true
      this.onEvent('platform')
    }
    if (protectedStop && !s.braking && !s.emergency && s.power>=0 &&
        (remaining<=this.stopDistance+.25 || remaining<2)) {
      s.braking=true
      this.onEvent('brake')
    }
    if (!protectedStop) s.braking=false
    if(this.needsEndBrake)this.emergencyBrake()
    if (s.auto) {
      // 自动驾驶在制动点前先切掉牵引，留出约六秒惰行时间。
      const coast=s.speed>3 && remaining<=this.stopDistance+Math.max(16,s.speed*6)
      s.power = s.braking || coast ? 0 : 4
      s.emergency = false
    }

    // 牵引力随速度升高而衰减，制动和牵引都限制加速度变化率。
    const resistance = 0.019 + 0.00006*oldSpeed*oldSpeed
    const traction = 1.17 * Math.min(1, 16 / Math.max(oldSpeed,1))
    let demand = s.power / 4 * (s.power>=0 ? traction : 1.27) - resistance
    if (s.emergency) demand=-1.52
    if (s.braking) {
      demand = -clamp(oldSpeed*oldSpeed / Math.max(.02,2*remaining),0,1.26)
    }
    if (remaining < -PRECISION) demand=-1.45
    this.acceleration=approachValue(this.acceleration,demand,dt*(s.emergency ? 3.4 : 1.45))
    let newSpeed = Math.max(0,oldSpeed+this.acceleration*dt)
    if (newSpeed>=maxSpeed) {
      newSpeed=Math.max(maxSpeed,oldSpeed-1.05*dt)
      this.acceleration = Math.min(0,this.acceleration)
    }
    if (s.braking) {
      // 在站台末端缓慢对位。若手动提前停住，仍可推杆进站。
      const safeSpeed = Math.sqrt(Math.max(0,2*1.14*remaining))
      newSpeed=Math.min(safeSpeed, Math.max(Math.min(.64, oldSpeed+.6*dt),newSpeed))
    }
    s.position += (oldSpeed + newSpeed) * .5 * dt
    if(s.position>this.endLimit){
      s.position=this.endLimit
      newSpeed=0
    }
    s.speed = newSpeed
    if (s.speed===0) this.acceleration=0
    const offset = s.position-this.next.distance
    if (s.braking && offset>=-.06 && offset<=PRECISION) {
      s.position=this.next.distance
      this.arrive()
    } else if (s.speed===0 && Math.abs(offset)<=PRECISION) {
      this.arrive()
    } else if (offset>PRECISION && s.speed===0) {
      s.phase='missed'
      s.power=0
      s.emergency=false
      s.braking=false
      this.phaseTime=0
      this.onEvent('miss')
    }
  }
}

export function advance(train: Train, seconds: number, assist=true) {
  while (seconds>1e-8) {
    const dt=Math.min(MAX_STEP,seconds)
    train.tick(dt,assist)
    seconds-=dt
  }
}
