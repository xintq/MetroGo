import type { Fleet } from './fleet'
import type { RequestPacket, UpdatePacket } from './protocol'
import { Train, type TrainEvent } from './train'

type WithoutSequence<T> = T extends unknown ? Omit<T,'seq'> : never
interface Blend {
  train:Train
  position:[number,number]
  speed:[number,number]
  door:[number,number]
}
const lerp=(pair:[number,number],amount:number) => pair[0]+(pair[1]-pair[0])*amount

/** 刚装入街区时，数个服务器快照可能在一次绘制前集中到达。
 * 车外交通和列车共用进度。用几帧赶上最新快照，低帧率时按实际节奏放宽步长。 */
export function tramBlend(from:number,to:number,displayed:number,fraction:number,rate:number,cadence:number){
  if(to<=from || displayed<from || displayed>=to)return fraction
  const normalStep=Math.max(1/24,cadence*1.4)*rate
  const step=Math.max(normalStep,(to-displayed)*.18)
  return Math.min(fraction,(displayed-from+step)/(to-from))
}

export class GameClient {
  private socket?:WebSocket
  private live=false
  private closed=false
  private sequence=0
  // 恢复行驶中的存档时，等驾驶台首帧可见再让服务器走表。
  private paused=true
  private settings=''
  private received=0
  private duration=30
  private blend?:Blend
  private reconnectTimer=0
  private warned=false
  private displayTime=0
  private targetTime=0
  private lastTime=0
  private lastDraw=0
  private cadence=1/60
  private first=true
  constructor(private fleet:Fleet, private event:(ev:TrainEvent,train:Train)=>void,
              private notice:(message:string)=>void) {
    fleet.onCommand=command=>{
      // 调度页不会自动暂停。先停钟再把正在运行的电车交给驾驶员，首屏就绪后由界面恢复。
      if(command.type==='drive' && fleet.active.line.kind==='tram')this.preferences(true)
      this.post({type:'control',command})
    }
    this.connect()
  }
  private connect(){
    const scheme=location.protocol==='https:'?'wss:':'ws:'
    const ws=new WebSocket(`${scheme}//${location.host}/simulation`)
    this.socket=ws
    ws.onopen=()=>{
      this.live=true
      this.first=true
      this.post({type:'join',saved:this.fleet.serialize(),paused:this.paused,visitedOnChange:true})
    }
    ws.onmessage=e=>{
      if(this.warned) {
        this.notice('本机服务已恢复，继续驾驶')
        this.warned=false
      }
      this.update(JSON.parse(e.data))
    }
    ws.onclose=()=>{
      this.live=false
      if(this.closed) return
      if(!this.warned){
        this.notice('本机服务连接中断，已保留进度，正在重连')
        this.warned=true
      }
      this.reconnectTimer=window.setTimeout(()=>this.connect(),1250)
    }
  }

  private post(packet:WithoutSequence<RequestPacket>) {
    if (this.live && this.socket?.readyState===WebSocket.OPEN) {
      this.socket.send(JSON.stringify({...packet,seq:++this.sequence}))
    }
  }
  preferences(paused:boolean) {
    this.paused=paused
    const options=this.fleet.options
    const hash=`${paused}-${options.assist}-${options.rate}-${options.season}-${options.weather}`
    if (hash!==this.settings) {
      this.settings=hash
      this.post({type:'preferences',options,paused})
    }
  }
  private update(packet:UpdatePacket) {
    const fleet=this.fleet
    if(packet.seq===this.sequence) {
      const now=performance.now()
      this.duration=Math.max(16,Math.min(50,(now-this.received)*.96))
      this.received=now
      this.blend=undefined
      const old=fleet.trains
      fleet.activeId=packet.activeId
      fleet.trains=packet.trains.map(input=>{
        const {acceleration,phaseTime,exchange,...state}=input
        const prior=old.find(t=>t.state.id===state.id)
        const same=prior && prior.line.id===state.trip.lineId &&
          prior.state.trip.from===state.trip.from && prior.state.trip.to===state.trip.to &&
          prior.state.trip.skip.join(',')===state.trip.skip.join(',')
        const train=same ? prior : new Train(state.id,state.trip)
        if (same && !this.first && !this.paused && !state.held && state.id===packet.activeId &&
            prior.state.phase===state.phase && Math.abs(state.position-prior.state.position)<35) {
          this.blend={
            train, position:[prior.state.position,state.position],
            speed:[prior.state.speed,state.speed], door:[prior.state.door,state.door],
          }
        }
        train.state=state
        train.lastExchange=exchange
        train.phaseTime=phaseTime
        train.acceleration=acceleration
        return train
      })
      if(packet.forecast)fleet.forecast=packet.forecast
      if(packet.visited)fleet.visited=new Set(packet.visited)
      this.lastTime=this.first||this.paused ? packet.elapsed : fleet.elapsed
      this.targetTime=packet.elapsed
      this.first=false
      // 热更新时旧服务仍可能推送越过车挡的存档。用同一制动判据补发驾驶指令。
      // 必须检查服务器的实际位置，不能用插值后落后几帧的车头判断。
      const active=fleet.active
      if(!this.paused && active.needsEndBrake)this.post({type:'control',command:{type:'emergency'}})
      active.state.position=Math.min(active.state.position,active.endLimit)
      this.applyBlend(now)
    }
    for (const [id,ev] of packet.events) {
      if(id===fleet.activeId) this.event(ev,fleet.active)
    }
  }
  /** 两个服务器快照间只做显示插值。帧率变化不影响制动距离、乘降和计分。 */
  private applyBlend(now:number) {
    let fraction=Math.min(1,Math.max(0,(now-this.received)/this.duration))
    const b=this.blend
    if (b) {
      if(b.train.line.kind==='tram' && !this.paused){
        fraction=tramBlend(this.lastTime,this.targetTime,this.displayTime,fraction,this.fleet.options.rate,this.cadence)
      }
      const s=b.train.state
      s.position=Math.min(lerp(b.position,fraction),b.train.endLimit)
      s.speed=lerp(b.speed,fraction)
      s.door=lerp(b.door,fraction)
      if (fraction>=1) this.blend=undefined
    }
    if(!this.first) this.fleet.elapsed=lerp([this.lastTime,this.targetTime],fraction)
  }
  interpolate(now:number) {
    const gap=(now-this.lastDraw)*.001
    if(this.lastDraw && gap>0 && gap<.15)this.cadence+=(gap-this.cadence)*.06
    this.lastDraw=now
    this.applyBlend(now)
    const dt=Math.max(0,Math.min(1,this.fleet.elapsed-this.displayTime))
    this.displayTime=this.fleet.elapsed
    return dt
  }
  dispose(){
    this.closed=true
    window.clearTimeout(this.reconnectTimer)
    this.socket?.close()
  }
}
