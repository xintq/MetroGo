import { Fleet, rates } from '../src/game/fleet.ts'
import type { RequestPacket, UpdatePacket } from '../src/game/protocol.ts'

/** 每个游戏窗口独立运行。物理积分最多 1/60 s 一步，状态每秒推送约 30 次。 */
export class Simulation {
  private fleet?:Fleet
  private lastTick=0
  private lastSend=0
  private pending:UpdatePacket['events']=[]
  private paused=true
  private seq=0
  constructor(private send:(data:string)=>void) {}

  receive(data:string,now=performance.now()) {
    const packet=JSON.parse(data) as RequestPacket
    if(!Number.isSafeInteger(packet.seq) || packet.seq<=this.seq) return
    this.step(now)
    this.seq=packet.seq
    if (packet.type==='join') {
      this.fleet=Fleet.restore(packet.saved)
      this.fleet.onEvent=(event,t)=>this.pending.push([t.state.id,event])
      this.paused=Boolean(packet.paused)
      this.lastTick=now
    } else if (this.fleet) {
      if (packet.type==='control') this.fleet.command(packet.command)
      if (packet.type==='preferences'){
        if (rates.includes(packet.options.rate)) this.fleet.options.rate=packet.options.rate
        this.fleet.options.assist=Boolean(packet.options.assist)
        this.fleet.setWeather(packet.options.season,packet.options.weather)
        this.paused=Boolean(packet.paused)
      }
    }
    this.snapshot(now)
  }

  private step(now:number) {
    const seconds=Math.min(.25,Math.max(0,now-this.lastTick)/1000)
    this.lastTick=now
    if (this.fleet && !this.paused && seconds>0) this.fleet.advance(seconds*this.fleet.options.rate)
  }

  pump(now=performance.now()) {
    if (!this.fleet || this.paused) return
    this.step(now)
    if (now-this.lastSend>=31 || this.pending.length) this.snapshot(now)
  }

  private snapshot(now:number) {
    const fleet=this.fleet
    if(!fleet) return
    const response:UpdatePacket={
      seq:this.seq, activeId:fleet.activeId, elapsed:fleet.elapsed, forecast:fleet.forecast, visited:[...fleet.visited],
      trains:fleet.trains.map(t=>({...t.state,acceleration:t.acceleration,phaseTime:t.phaseTime,exchange:t.lastExchange})),
      events:this.pending,
    }
    this.send(JSON.stringify(response))
    this.lastSend=now
    this.pending=[]
  }
}
