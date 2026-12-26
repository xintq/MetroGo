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
  private visitedOnChange=false
  private sentVisitCount=0
  constructor(private send:(data:string)=>void) {}

  get running() { return !!this.fleet && !this.paused }

  receive(data:string,now=performance.now()) {
    const packet=JSON.parse(data) as RequestPacket
    if(!Number.isSafeInteger(packet.seq) || packet.seq<=this.seq) return
    this.step(now)
    this.seq=packet.seq
    if (packet.type==='join') {
      this.fleet=Fleet.restore(packet.saved)
      this.visitedOnChange=packet.visitedOnChange===true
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
    // 客户端会丢弃旧序号的快照。每次指令回执都补发足迹，避免漏掉刚完成的停站。
    this.snapshot(now,true)
  }

  private step(now:number) {
    const seconds=Math.min(.25,Math.max(0,now-this.lastTick)/1000)
    this.lastTick=now
    if (this.fleet && !this.paused && seconds>0) this.fleet.advance(seconds*this.fleet.options.rate)
  }

  pump(now=performance.now()) {
    if (!this.running) return
    this.step(now)
    if (now-this.lastSend>=31 || this.pending.length) this.snapshot(now)
  }

  private snapshot(now:number,reply=false) {
    const fleet=this.fleet
    if(!fleet) return
    // 同一行程中足迹只增不减。旧客户端仍按原协议接收完整列表。
    const includeVisits=reply || !this.visitedOnChange || fleet.visited.size!==this.sentVisitCount
    const response:UpdatePacket={
      seq:this.seq, activeId:fleet.activeId, elapsed:fleet.elapsed, forecast:fleet.forecast,
      visited:includeVisits?[...fleet.visited]:undefined,
      trains:fleet.trains.map(t=>({...t.state,acceleration:t.acceleration,phaseTime:t.phaseTime,exchange:t.lastExchange})),
      events:this.pending,
    }
    this.send(JSON.stringify(response))
    this.sentVisitCount=fleet.visited.size
    this.lastSend=now
    this.pending=[]
  }
}

// 开发服和正式服共用调度逻辑。最后一个窗口关闭或暂停后不再每 16 ms 唤醒进程。
const active=new Set<Simulation>()
let timer:ReturnType<typeof setInterval> | undefined

export function createSession(send:(data:string)=>void) {
  const sim=new Simulation(send)
  function stop() {
    active.delete(sim)
    if(!active.size && timer) {
      clearInterval(timer)
      timer=undefined
    }
  }
  return {
    receive(data:string) {
      sim.receive(data)
      if(!sim.running)return stop()
      active.add(sim)
      if(timer)return
      timer=setInterval(()=>{
        const now=performance.now()
        for(const session of active)session.pump(now)
      },16)
      timer.unref()
    },
    close:stop,
  }
}
