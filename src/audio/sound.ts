import type { Options } from '../game/fleet'
import { shortName } from '../game/network'
import { operatorName } from '../game/operators'
import type { Train } from '../game/train'
import { catalog, type CueKind } from './catalog'
import effects from './train-cues.json'
import welcomes from './welcome-cues.json'
import originals from './traction-cues.json'
import { doorCue } from './doors'
import { savedSound, asBuffer, type DoorAction } from './personal'

type Effect = keyof typeof effects
type Motor='Power'|'Brake'|'Slow'|'Cruise'
const recordings:Record<string,Partial<Record<Motor,number[]>>>=originals
interface Layer { source: AudioBufferSourceNode; gain: GainNode }
const clamp = (n:number,min:number,max:number)=>Math.max(min,Math.min(max,n))

function target(param:AudioParam,value:number,now:number,speed=.08) {
  param.setTargetAtTime(value,now,speed)
}

export function recordingId(train:Train,options:Options) {
  return options.classic && train.line.id==='dl1'?'dl1classic':train.line.id
}

export function preArrival(train:Train,options:Options) {
  return !!catalog[recordingId(train,options)]?.arrival[train.next.index]?.[2]
}

/** 所有声音来自本地实录。行车速度控制轮轨底噪的混合与牵引、制动录音的起落。 */
export class TrainAudio {
  private ctx?:AudioContext
  private prepared?:AudioContext
  private master?:GainNode
  private effectsBuffer?:AudioBuffer
  private loops=new Map<Effect,Layer>()
  private motor?:Layer
  private equipment=''
  private propulsion?:AudioBuffer
  private motorMode=''
  private passing?:Layer
  private speaking?:AudioBufferSourceNode
  private recent=0
  private lastTick=0
  private paused=false
  private changingState=false
  private token=0
  private buffers=new Map<string,Promise<AudioBuffer>>()
  private lastTrain?:Train
  private lastPassed=-1
  private effectsPending?:Promise<AudioBuffer>
  private activeDoors?:Layer
  private doorTrack?:Promise<AudioBuffer>
  private doorSequence=0
  constructor(private options:Options,private caption:(message:string,real:boolean,duration:number)=>void) {}

  /** 音频设备在载入场景时初始化。首次手势前不播放，也不请求浏览器恢复音频。 */
  prepare() {
    if(this.ctx || this.prepared || !this.options.sound || typeof AudioContext==='undefined')return
    try {
      this.prepared=new AudioContext({sampleRate:24000})
      void this.syncContext()
    } catch {
      // 部分移动浏览器只允许在手势内创建上下文，由 unlock 再尝试一次。
    }
  }

  unlock() {
    if(!this.options.sound)return
    if (!this.ctx) {
      try {
        this.ctx=this.prepared??new AudioContext({sampleRate:24000})
      } catch {
        this.caption('浏览器暂未启用声音，可继续驾驶',false,2.4)
        return
      }
      this.prepared=undefined
      this.master=this.ctx.createGain()
      this.master.gain.value=0
      this.master.connect(this.ctx.destination)
      this.sync(this.paused)
    } else void this.syncContext()
    if(!this.doorTrack) {
      this.doorTrack=this.decode('doors')
      void this.doorTrack.catch(()=>{this.doorTrack=undefined})
    }
    if (!this.effectsPending && !this.effectsBuffer) {
      this.effectsPending=this.decode('train')
      void this.effectsPending.then(buffer=>{
        this.effectsBuffer=buffer
        for(const name of ['ambient','rollingSlow','rolling','railBrake'] as const) {
          this.loops.set(name,this.makeLayer(name,0,true))
        }
      }).catch(()=>{
        this.effectsPending=undefined
        this.caption('列车音轨载入失败，请检查本机服务',false,3)
      })
    }
  }

  private async decode(file:string) {
    const response=await fetch(`/audio/${file}.mp3`)
    if(!response.ok) throw new Error(`音频读取失败，HTTP ${response.status}`)
    return this.ctx!.decodeAudioData(await response.arrayBuffer())
  }

  // Chrome 在上一次 resume 尚未完成时收到 suspend，可能显示 running 但播放时钟不再前进。
  // 每次只执行一个切换，完成后按最新的暂停状态决定是否还需要切换。
  private async syncContext() {
    const ctx=this.ctx??this.prepared
    if(!ctx || this.changingState || ctx.state==='closed')return
    const pause=!this.ctx || this.paused
    if(ctx.state===(pause?'suspended':'running'))return
    this.changingState=true
    try {
      if(pause)await ctx.suspend()
      else await ctx.resume()
    } catch {
      if(!this.paused && this.options.sound)this.caption('声音未恢复，请点击驾驶画面重试',false,3)
    } finally {
      this.changingState=false
      if(this.ctx===ctx && pause!==this.paused)void this.syncContext()
    }
  }

  sync(paused:boolean) {
    this.paused=paused
    if (!this.ctx) return
    void this.syncContext()
    if (!this.options.sound) this.stopVoice()
    target(this.master!.gain,this.options.sound ? this.options.volume : 0,this.ctx.currentTime,.018)
  }

  private makeLayer(name:Effect,volume:number,loop=false) {
    return this.slice(this.effectsBuffer!,effects[name],volume,loop)
  }

  private slice(buffer:AudioBuffer,cue:number[],volume:number,loop=false) {
    const ctx=this.ctx!
    const [start,duration]=cue
    const source=ctx.createBufferSource()
    const gain=ctx.createGain()
    gain.gain.value=volume
    source.buffer=buffer
    source.connect(gain).connect(this.master!)
    if (loop) {
      source.loop=true
      source.loopStart=start
      source.loopEnd=start+duration
      source.start(0,start)
    } else source.start(0,start,duration)
    return {source,gain}
  }

  private replaceLoop(name:'rolling'|'rollingSlow',clip?:number[]) {
    this.fade(this.loops.get(name))
    const next=this.propulsion && clip?this.slice(this.propulsion,clip,0,true):this.makeLayer(name,0,true)
    this.loops.set(name,next)
  }

  // 同一时刻只解码当前线路的附加录音。异步完成后不能覆盖已经接管的新列车。
  private changeEquipment(line:string) {
    const previous=recordings[this.equipment]
    this.equipment=line
    this.propulsion=undefined
    if(previous?.Cruise)this.replaceLoop('rolling')
    if(previous?.Slow)this.replaceLoop('rollingSlow')
    const cues=recordings[line]
    if(!cues)return
    void this.decode('traction/'+line).then(buffer=>{
      if(this.equipment!==line || this.ctx?.state==='closed')return
      this.propulsion=buffer
      if(cues.Cruise)this.replaceLoop('rolling',cues.Cruise)
      if(cues.Slow)this.replaceLoop('rollingSlow',cues.Slow)
      if(cues.Power || cues.Brake)this.motorMode=''
    }).catch(()=>{
      if(this.equipment===line)this.caption('本线走行音未载入，保留轮轨实录',false,2.4)
    })
  }

  private fade(layer?:Layer) {
    if(!layer || !this.ctx) return
    const now=this.ctx.currentTime
    target(layer.gain.gain,0,now,.059)
    layer.source.stop(now+.35)
  }

  private async ready() {
    if(!this.ctx || !this.options.sound || this.paused) return false
    if(!this.effectsBuffer) {
      try { await this.effectsPending } catch {return false}
    }
    return !!this.effectsBuffer && !this.paused
  }

  async horn() {
    if(await this.ready()) this.makeLayer('horn',.84)
  }

  async door(train:Train,action:DoorAction) {
    const ctx=this.ctx
    if(!ctx || !this.options.sound || this.paused)return
    const sequence=++this.doorSequence
    const line=train.line.id
    const cue=doorCue(line,action)
    const started=ctx.currentTime
    this.fade(this.activeDoors)
    try {
      const personal=await savedSound(line,action).catch(()=>undefined)
      const buffer=personal?asBuffer(ctx,personal):await this.doorTrack
      if(!buffer)throw new Error('车门实录不可用')
      if(sequence!==this.doorSequence || this.paused || !this.options.sound)return
      // 倍速下从录音末尾倒推起点，保留原始音调和车门落锁的撞击声。
      const seconds=cue.seconds/this.options.rate-(ctx.currentTime-started)
      if(seconds<.025)return
      const begin=(personal?0:cue.offset)+cue.seconds-seconds
      const source=ctx.createBufferSource()
      const gain=ctx.createGain()
      source.buffer=buffer
      gain.gain.setValueAtTime(0,ctx.currentTime)
      gain.gain.linearRampToValueAtTime(.73,ctx.currentTime+.019)
      source.connect(gain).connect(this.master!)
      source.start(0,begin,seconds)
      this.activeDoors={source,gain}
    } catch {
      if(await this.ready() && sequence===this.doorSequence) {
        this.activeDoors=this.makeLayer(action,.68)
        this.caption('本线车门录音未载入，临时播放备用实录',false,2.4)
      }
    }
  }

  lock() {
    this.doorSequence++
    this.fade(this.activeDoors)
    this.activeDoors=undefined
  }

  update(train:Train,passing:number) {
    if(this.lastTrain!==train) {
      this.fade(this.motor)
      this.fade(this.passing)
      if(this.lastTrain)this.lock()
      this.motorMode=''
      this.lastPassed=-1
      this.lastTrain=train
    }
    const ctx=this.ctx
    if(!ctx || !this.effectsBuffer || this.paused || !this.options.sound || ctx.currentTime-this.lastTick<.025) return
    if(this.equipment!==train.line.id)this.changeEquipment(train.line.id)
    const now=ctx.currentTime
    this.lastTick=now
    const s=train.state
    const v=s.speed
    const speed=clamp(v/24,0,1.3)
    const duck=now<this.recent?.31:1
    const cabin=this.options.camera==='carriage'
    const k=duck*(cabin?.77:1)
    const layer=(name:Effect,volume:number,rate:number)=>{
      const part=this.loops.get(name)!
      target(part.gain.gain,volume,now,.14)
      target(part.source.playbackRate,rate,now,.25)
    }
    const brake=s.power<0 || s.braking
    layer('ambient',(.117+.08*(1-Math.min(speed,1)))*k,1)
    layer('rollingSlow',k*Math.min(.306,v*.048)*Math.max(0,1-speed*.74),.78+speed*.28)
    layer('rolling',k*.44*Math.min(1,speed*1.41),.82+speed*.255)
    layer('railBrake',brake?k*Math.min(v*.119,.38):0,.77+speed*.26)
    const motorMode=brake && v>.32 ? 'Brake' : s.power>0 && v<13 && !brake ? 'Power':''
    if (motorMode!==this.motorMode) {
      this.fade(this.motor)
      this.motor=undefined
      this.motorMode=motorMode
      if (motorMode) {
        const name=(train.line.city+motorMode) as Effect
        const cue=recordings[train.line.id]?.[motorMode]
        if(this.propulsion && cue)this.motor=this.slice(this.propulsion,cue,.02)
        else if(Object.hasOwn(effects,name) && train.line.kind!=='tram')this.motor=this.makeLayer(name,.02)
      }
    }
    if(this.motor){
      const gain=motorMode==='Power'?clamp(.65-v*.034,.1,.49):clamp(v*.079,.05,.38)
      target(this.motor.gain.gain,gain*k,now,.21)
      target(this.motor.source.playbackRate,clamp(.9+speed*.2,.87,1.16),now)
    }
    if(passing<22 && this.lastPassed>22 && v>0) {
      this.fade(this.passing)
      this.passing=this.makeLayer('passing',.07)
    }
    this.lastPassed=passing
    if(this.passing) target(this.passing.gain.gain,.43*k*clamp(1-Math.abs(passing+36)/82,0,1),now,.27)
  }

  private load(id:string) {
    if(!this.buffers.has(id)){
      if (this.buffers.size>=3) this.buffers.delete(this.buffers.keys().next().value!)
      this.buffers.set(id,this.decode(id))
    }
    return this.buffers.get(id)!
  }

  stopVoice() {
    this.token++
    this.speaking?.stop()
    this.speaking=undefined
    this.recent=0
  }

  /** 只在本次行程第一次发车时介绍列车。自定义终点不播放指向其他终点的广播。 */
  async depart(train:Train) {
    if(train.state.current!==0)return this.announce(train,'next')
    this.stopVoice()
    const ctx=this.ctx
    const {line,state}=train
    const {from,to,skip}=state.trip
    const direction=to>from?'+':'-'
    const key=(line.id+direction) as keyof typeof welcomes
    const [offset,length,short]=welcomes[key]
    const fullDestination=to===(to>from?line.stations.length-1:0)
    const allStops=from===(to>from?0:line.stations.length-1) && skip.length===0
    const namedOrigin=(line.kind==='tram' && from!==(direction==='+'?0:line.stations.length-1))
    const customRoute=namedOrigin || !fullDestination || (line.id==='dl3' && direction==='+' && !allStops)
    const duration=customRoute ? (short || (line.city==='cq'?length:0)) : length
    if(!ctx || !this.options.sound || this.paused || duration<=.1)return this.announce(train,'next')
    const token=this.token
    try {
      const buffer=await this.load('welcome')
      if(token!==this.token || !this.options.sound || this.paused)return
      const src=ctx.createBufferSource()
      this.speaking=src
      src.buffer=buffer
      src.connect(this.master!)
      src.onended=()=>{
        if(this.token!==token || !this.options.announcements || !this.options.sound)return
        if(train.state.phase==='driving' && train.state.current===0 && !train.state.platformCalled)void this.announce(train,'next')
      }
      src.start(0,offset,duration)
      this.recent=ctx.currentTime+duration+.08
      this.caption(`${operatorName(line)}${line.name} · ${train.directionLabel}`,true,duration)
    } catch {
      this.buffers.delete('welcome')
      if(token===this.token)await this.announce(train,'next')
    }
  }

  async announce(train:Train,kind:CueKind,approaching=false) {
    this.stopVoice()
    const token=this.token
    const stop=kind==='next' || approaching ? train.next : train.current
    const ctx=this.ctx
    const id=recordingId(train,this.options)
    const recording=catalog[id]
    const extended=this.options.classic && kind==='next' ? recording.long?.[stop.index] : undefined
    const cue=extended ?? recording?.[kind]?.[stop.index]
    const station=shortName(stop.name)
    const caption = kind==='next' ? `下一站，${station}` : cue?.[2] ? `即将到达${station}` : `${station}到了`
    // 暂停运营后首次按报站键时，音频设备可能刚由这次按键唤醒。仍然应立即显示站名。
    if (!ctx || !this.options.sound || this.paused || train.state.held) {
      this.caption(caption,false,3.2)
      return
    }
    try {
      if(!cue) throw new Error('缺少实录')
      const buffer=await this.load(id)
      if(token!==this.token || !this.options.sound || this.paused) return
      const src=ctx.createBufferSource()
      this.speaking=src
      src.buffer=buffer
      src.connect(this.master!)
      src.start(0,cue[0],cue[1])
      this.recent=ctx.currentTime+cue[1]+.09
      this.caption(caption,true,clamp(cue[1]+.62,3.1,6))
    } catch {
      this.buffers.delete(id)
      if(token===this.token) this.caption(`${caption} · 实录未载入`,false,3)
    }
  }

  dispose() {
    this.stopVoice()
    void this.prepared?.close()
    void this.ctx?.close()
  }
}
