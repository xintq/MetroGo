import type { Options } from './fleet'
import { formatDistance, limitFor, shortName } from './network'
import { BRAKE, type Train } from './train'

export type Cue='run'|'prepare'|'coast'|'brake'|'ease'|'danger'|'stopping'
export interface Advice {
  cue:Cue
  text:string
  /** 玩家可点提示中的快捷操作，也可以按原有驾驶台按钮。 */
  action?:'coast'|'brake'|'emergency'|'accelerate'
  notch?:number
  button?:string
}

/** 远处按十米读数，进入制动段后逐米提示。 */
function ahead(meters:number) {
  const d=meters>100?Math.ceil(meters/10)*10:Math.ceil(meters)
  return formatDistance(Math.max(1,d))
}

function approachingLimit(t:Train) {
  const sign=Math.sign(t.state.trip.to-t.state.trip.from)
  for(let i=t.state.current+1;i<t.nextIndex;i++){
    const stop=t.stops[i]
    const distance=stop.distance-t.state.position
    if(distance<=0)continue
    const limit=limitFor(t.line,stop.index+(sign<0?-1:0))
    if(limit>=t.limit || t.speedKmh<=limit+1)continue
    const brake=(t.state.speed**2-(limit/3.6)**2)/(2*BRAKE)
    if(distance<brake+t.state.speed*1.1) {
      return {cue:'brake',text:`前方限速 ${limit} km/h，开始制动`,action:'brake',notch:-3,button:'制动'} satisfies Advice
    }
    if(distance<brake+t.state.speed*7)return {
      cue:'coast',text:`前方限速 ${limit} km/h，松开加速`,action:'coast',notch:0,button:'惰行',
    } satisfies Advice
  }
}

/** 把手柄从当前加速度推到目标制动档，计入制动力建立时间和速度阻力。 */
export function brakingMeters(speed:number,level:number,acceleration:number) {
  const base=.019+level*1.27/4
  const drag=.00006
  const desired=-base-drag*speed*speed
  const ramp=Math.min(Math.abs(acceleration-desired)/1.45,speed/Math.max(.001,-acceleration,-desired))
  const jerk=desired<acceleration?-1.45:1.45
  const speedAfter=Math.max(0,speed+acceleration*ramp+jerk*ramp*ramp/2)
  const start=speed*ramp+.5*acceleration*ramp*ramp+jerk*ramp**3/6
  return Math.max(0,start)+Math.log1p(drag*speedAfter*speedAfter/base)/(2*drag)
}

/** 手动模式尽可能保持当前制动档。只在改一档可以明显改善停车误差时提示。 */
function manualStop(t:Train,target:string):Advice {
  const s=t.state
  const remaining=t.next.distance-s.position
  const v=s.speed
  const meters=(level:number)=>brakingMeters(v,level,t.acceleration)
  const level=-s.power
  if(level<=0) {
    const initial=meters(3)-remaining>Math.max(1.2,v*.55)?4:3
    return {cue:'brake',text:'现在刹车，到制动点了',action:'brake',notch:-initial,button:`制动 B${initial}`}
  }
  const error=meters(level)-remaining
  const desired=level+(error>0?1:-1)
  const keep:Advice={cue:'stopping',text:`保持 B${level} 制动 · 还剩 ${target}`}
  if(Math.abs(error)<1.08 || desired>4)return keep
  if(desired===0){
    if(remaining>1.4 && error< -1.32)return {cue:'ease',text:'刹车偏早，缓慢靠近',action:'coast',notch:0,button:'惰行'}
    return keep
  }
  // 先保持本档，再在下一档能对准停车点时提醒，避免 B2 / B3 来回切换。
  const nextError=meters(desired)-remaining
  const margin=Math.max(.56,Math.min(v*.18,Math.abs(error)*.7))
  if(error<0 && nextError>margin || error>0 && nextError< -margin)return keep
  if(error<0)return {cue:'ease',text:`减轻制动 · 还剩 ${target}`,action:'brake',notch:-desired,button:`调到 B${desired}`}
  return {cue:'brake',text:`加强制动 · 还剩 ${target}`,action:'brake',notch:-desired,button:`制动 B${desired}`}
}

export function drivingAdvice(t:Train,options:Pick<Options,'assist'|'rate'>):Advice|undefined {
  const s=t.state
  if(s.phase!=='driving' || s.held || s.emergency || s.speed<.05 || t.canAlign)return
  const destination=shortName(t.next.name)
  const v=s.speed
  const remaining=t.remaining
  const auto=s.auto
  const protectedStop=auto || options.assist
  const planned=protectedStop?t.stopDistance+.25:brakingMeters(v,3,t.acceleration)+Math.max(v*.84,1.04)
  const distance=remaining-planned
  const lead=Math.max(16, v*Math.min(17,6+2.3*(options.rate-1)))
  const prepare=Math.max(35, v*Math.min(18,6+2*(options.rate-1)))
  const mode=auto?'自动驾驶':'辅助停车'
  const control=auto?'自动':'辅助'
  const target=ahead(remaining)
  if(s.braking) {
    return {cue:'stopping',text:remaining<12?`即将停稳 · 还剩 ${target}`:`${control}制动中 · 距停车标 ${target}`}
  }
  const maximum=brakingMeters(v,4,t.acceleration)-1.12
  if(remaining<maximum && remaining>0 && v>1.8 && !auto){
    return {cue:'danger',text:'可能越过停车标，立即制动',action:'emergency',button:'紧急制动'}
  }
  if(!auto) {
    const limit=approachingLimit(t)
    if(limit)return limit
  }
  if(!protectedStop && s.power<0 && distance<lead+prepare)return manualStop(t,target)
  if(distance>lead+prepare){
    if(s.power<0 && !auto)return {cue:'ease',text:`现在刹车偏早 · 距${destination} ${target}`,action:'coast',notch:0,button:'松闸'}
    if(s.speed<1.8)return
    return {cue:'run',text:`${auto?'自动驾驶 · ':''}约 ${ahead(distance-lead)} 后减速`}
  }
  if(distance>lead){
    if (s.power<0 && !auto) return {cue:'ease',text:'制动偏早，可以先惰行',action:'coast',notch:0,button:'松闸'}
    return {cue:'prepare',text:`准备减速 · 还有 ${ahead(distance-lead)}`}
  }
  if(protectedStop && !auto && s.power<0 && distance>v*.6) {
    return {cue:'ease',text:'松开制动，交给辅助停车',action:'coast',notch:0,button:'惰行'}
  }
  if (distance>(protectedStop?Math.max(v*.42,.36):0)) {
    if(s.power>0 && !auto) {
      return {cue:'coast',text:'现在减速，松开加速',action:'coast',notch:0,button:'惰行 X'}
    }
    if(s.power>=0 || protectedStop) {
      return {cue:'coast',text:`${auto?'自动减速':'正在惰行'} · ${ahead(distance)} 后${protectedStop?'自动':''}制动`}
    }
  }
  if(protectedStop) {
    if(s.power<0 && !auto)return {cue:'brake',text:'到制动点了，交给辅助停车',action:'coast',notch:0,button:'辅助接管'}
    return {cue:'brake',text:`到制动点了 · ${mode}即将接管`}
  }
  return manualStop(t,target)
}
