import points from './door-cues.json' with { type:'json' }
import type { DoorAction } from './personal'

interface DoorCue {
  offset:number
  seconds:number
  lead:number
}
const cues:Record<string,Record<DoorAction,DoorCue>>=points

/** 先播提示音，lead 秒后门扇开始移动。播放器与服务器端运动共用同一切片索引。 */
export function doorCue(line:string,action:DoorAction) {
  return (cues[line]??cues.dl1)[action]
}
