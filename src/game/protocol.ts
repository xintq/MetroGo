import type { SavedTrain, TrainEvent } from './train'
import type { Options } from './fleet'
import type { Trip } from './network'
import type { Forecast } from './weather'

export type Command =
  | {type:'power'; notch:number}
  | {type:'emergency' | 'doors' | 'reverse' | 'align'}
  | {type:'auto' | 'hold'; id:string; value:boolean}
  | {type:'drive' | 'remove'; id:string}
  | {type:'assign'; trip:Trip; create:boolean}

export type RequestPacket = {seq:number} & (
  | {type:'join'; saved:string; paused:boolean}
  | {type:'preferences'; options:Options; paused:boolean}
  | {type:'control'; command:Command}
)

export type CarState = SavedTrain & {
  acceleration:number
  phaseTime:number
  exchange:{enter:number;leave:number}
}

export interface UpdatePacket {
  seq:number
  elapsed:number
  forecast:Forecast
  activeId:string
  trains:CarState[]
  visited:string[]
  events:[string,TrainEvent][]
}
