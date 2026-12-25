import { fullTrip, placeKey, validTrip, type Trip } from './network.ts'
import type { Command } from './protocol.ts'
import { newSeed, defaultSeason, seasonNames, seasonalWeather, WeatherSchedule, type Forecast, type Season, type WeatherChoice } from './weather.ts'
import { Train, advance, type SavedTrain, type TrainEvent } from './train.ts'

export type CameraMode = 'cab' | 'front' | 'outside' | 'carriage' | 'platform' | 'street' | 'film'
/** 数字键和扇形按键共用同一顺序，实拍的有无不改变前六个位置。 */
export const cameraOrder:CameraMode[]=['cab','front','outside','carriage','platform','street','film']
export const cameras: Record<CameraMode,string> = {
  cab:'驾驶室', front:'前方展望', outside:'车外跟随', carriage:'乘客视角', platform:'站台视角', street:'车站周边', film:'行车实拍',
}
export const rates = [1,2,4,8] as const
export const SAVE_KEY = 'metro-driver-v1'
export const MAX_TRAINS = 12

export interface Options {
  assist: boolean
  announcements: boolean
  classic: boolean
  sound: boolean
  volume: number
  quality: 'auto'|'low'|'high'
  motion: boolean
  wipers: 'auto'|'on'|'off'
  mapFolded: boolean
  camera: CameraMode
  rate: typeof rates[number]
  day: 'sun'|'dusk'|'night'
  season:Season
  weather:WeatherChoice
}
// 数字车次保留原存档格式。环线和市郊线分配独立的线路代码。
const serviceCodes:Record<string,string>={dl3b:'33',cq3b:'33',cq6b:'66',cqloop:'00',cqgb:'60',cqjt:'80',cqbt:'81'}

const defaults: Options = {
  assist:true, announcements:true, classic:false, sound:true, volume:.65, quality:'auto',
  motion:true, wipers:'auto', mapFolded:false, camera:'cab', rate:1, day:'sun', season:defaultSeason, weather:'random',
}
interface SavedGame {
  trackRevision?:number
  activeId: string
  elapsed: number
  options: Options
  weatherSeed:number
  crowdSeeds?:Record<string,number>
  trains: SavedTrain[]
  visited: string[]
}

// 旧版 201 路在大连火车站误入折返线。保留站位和区间比例，包括反向、越站与短线存档。
function migrateTramPosition(train:Train) {
  const old=[0,383,911,1387,1944,2455,2815,3933,4795,5192,5538,6002,6592,7265,7889,8428,9101]
  const {stops,state}=train
  const origin=old[state.trip.from]
  let prev=0
  for(let i=1;i<stops.length;i++){
    const distance=Math.abs(old[stops[i].index]-origin)
    if(state.position<=distance){
      const ratio=(state.position-prev)/(distance-prev)
      state.position=stops[i-1].distance+(stops[i].distance-stops[i-1].distance)*ratio
      return
    }
    prev=distance
  }
  state.position+=train.end.distance-prev
}

export class Fleet {
  trains: Train[]
  options = {...defaults}
  weatherSeed=newSeed()
  schedule=new WeatherSchedule(this.weatherSeed)
  forecast:Forecast=this.schedule.at(0,'random')
  activeId: string
  elapsed=0
  visited=new Set<string>()
  onEvent: (ev: TrainEvent, train: Train) => void = () => {}
  onCommand: (command:Command)=>void = ()=>{}

  constructor() {
    this.trains=[
      new Train('DL0301', fullTrip('dl3')),
      new Train('SY0201', fullTrip('sy2'), true),
      new Train('QD1101', {...fullTrip('qd11'),from:4}, true),
    ]
    this.activeId=this.trains[0].state.id
    this.trains.forEach(train=>this.connect(train))
  }

  private connect(train: Train) {
    train.onEvent = ev => {
      if (ev==='board' && train.state.id===this.activeId) {
        this.visited.add(placeKey(train.line,train.current.name))
      }
      this.onEvent(ev,train)
    }
  }

  static restore(raw: string | null) {
    const fleet = new Fleet()
    if (!raw) return fleet
    try {
      const save = JSON.parse(raw) as SavedGame
      if (!Array.isArray(save.trains) || !save.trains.length || save.trains.length>MAX_TRAINS) return fleet
      const trains = save.trains.map(s=>Train.restore(s))
      if(!save.trackRevision)for(const train of trains){
        if(train.line.id==='dl201')migrateTramPosition(train)
      }
      const ids = new Set(trains.map(t=>t.state.id))
      if (ids.size!==trains.length || !ids.has(save.activeId)) return fleet
      const opts = save.options
      if (!opts || !rates.includes(opts.rate) || !Object.hasOwn(cameras,opts.camera) ||
          !['sun','dusk','night'].includes(opts.day) || !['auto','low','high'].includes(opts.quality) ||
          typeof opts.volume!=='number' || opts.volume<0 || opts.volume>1 ||
          ![opts.assist,opts.sound,opts.motion,opts.announcements].every(v=>typeof v==='boolean') ||
          !Number.isFinite(save.elapsed) || !Array.isArray(save.visited)) return fleet
      fleet.trains=trains
      for(const train of trains){
        const seed=save.crowdSeeds?.[train.state.id]
        if(typeof seed==='number' && Number.isInteger(seed))train.crowdSeed=seed>>>0
        fleet.connect(train)
      }
      fleet.activeId=save.activeId
      fleet.elapsed=save.elapsed
      fleet.options={...defaults,...opts,classic:opts.classic===true,mapFolded:opts.mapFolded===true,
        wipers:opts.wipers==='off'||opts.wipers==='on'?opts.wipers:'auto'}
      if(Number.isInteger(save.weatherSeed) && save.weatherSeed>=0 && save.weatherSeed<=0xffffffff)fleet.weatherSeed=save.weatherSeed
      fleet.schedule=new WeatherSchedule(fleet.weatherSeed)
      fleet.setWeather(fleet.options.season,fleet.options.weather)
      fleet.visited=new Set(save.visited.filter(name=>typeof name==='string'))
    } catch {
      return new Fleet()
    }
    return fleet
  }

  serialize() {
    return JSON.stringify({
      trackRevision:1, activeId:this.activeId, elapsed:this.elapsed, options:this.options, weatherSeed:this.weatherSeed,
      trains:this.trains.map(t=>t.state), visited:[...this.visited],
      crowdSeeds:Object.fromEntries(this.trains.map(t=>[t.state.id,t.crowdSeed])),
    } satisfies SavedGame)
  }

  get active() { return this.trains.find(t=>t.state.id===this.activeId)! }
  get time() {
    const hour = this.options.day==='sun' ? 8 : this.options.day==='dusk' ? 17 : 20
    const total = hour*3600 + 15*60 + Math.floor(this.elapsed)
    return [Math.floor(total/3600)%24,Math.floor(total/60)%60,total%60].map(n=>String(n).padStart(2,'0')).join(':')
  }

  pick(id: string) {
    const train=this.trains.find(t=>t.state.id===id)
    if (!train) return
    this.activeId=id
    train.state.held=false
  }

  assign(trip: Trip, create=false) {
    if (create && this.trains.length>=MAX_TRAINS) return false
    if(!validTrip(trip))return false
    const code=serviceCodes[trip.lineId]??trip.lineId.slice(2).padStart(2,'0')
    const prefix=trip.lineId.slice(0,2).toUpperCase()+code
    let index=1
    while (this.trains.some(t=>(create || t!==this.active) && t.state.id===prefix+String(index).padStart(2,'0'))) index++
    const train = new Train(prefix+String(index).padStart(2,'0'),trip)
    this.connect(train)
    if (create) this.trains.push(train)
    else {
      const old=this.active
      train.state.score=old.state.score
      train.state.totalRiders=old.state.totalRiders
      train.state.stopsServed=old.state.stopsServed
      train.state.legs=old.state.legs
      this.trains[this.trains.indexOf(old)]=train
    }
    this.activeId=train.state.id
    return true
  }

  remove(id: string) {
    if (this.activeId===id || this.trains.length===1) return
    this.trains=this.trains.filter(t=>t.state.id!==id)
  }

  /** 用户指令可以立即反馈到仪表，连续行车只由服务器端执行。 */
  command(cmd:Command):string {
    const t=this.active
    let warning=''
    switch(cmd.type) {
      case 'power':
        if(!Number.isFinite(cmd.notch)) return '手柄档位无效'
        warning=t.setPower(cmd.notch)
        break
      case 'emergency':t.emergencyBrake();break
      case 'doors':warning=t.toggleDoor();break
      case 'reverse':t.reverse();break
      case 'align':t.align();break
      case 'assign':
        if (!validTrip(cmd.trip) || !this.assign(cmd.trip,cmd.create)) return '无法新增列车'
        break
      case 'hold':
      case 'auto': {
        const train=this.trains.find(item=>item.state.id===cmd.id)
        if (!train) return '未找到列车'
        if(cmd.type==='hold') train.state.held=Boolean(cmd.value)
        else train.setAuto(Boolean(cmd.value))
        break
      }
      case 'drive':
        if (cmd.id!==this.activeId) {
          if (!t.state.held && !t.state.auto && t.state.phase==='driving') t.setAuto(true)
          this.pick(cmd.id)
          this.active.setAuto(false)
        } else t.state.held=false
        break
      case 'remove':this.remove(cmd.id);break
    }
    if (!warning) this.onCommand(cmd)
    return warning
  }

  setWeather(season:Season,weather:WeatherChoice) {
    this.options.season=Object.hasOwn(seasonNames,season)?season:defaultSeason
    this.options.weather=seasonalWeather(weather,this.options.season)
    this.forecast=this.schedule.at(this.elapsed,this.options.weather,this.options.season)
  }

  advance(seconds: number) {
    this.elapsed+=seconds
    this.forecast=this.schedule.at(this.elapsed,this.options.weather,this.options.season)
    for (const train of this.trains) advance(train,seconds,this.options.assist)
  }
}
