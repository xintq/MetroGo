import {Batch,type Tint} from './primitives'

export interface StreetEntry {
  x:number
  z:number
  base:number
  level:number
  yaw:number
  width:number
  length:number
}

/** 空间允许时按街边方向设置轻型雨棚。所有外挑构件收在已校核的矩形内。 */
export function stationEntry(b:Batch,color:Tint,entry:StreetEntry){
  const {x,z,base,level,yaw,width,length}=entry
  const side=width*.5-.19,end=length*.5-.24
  const deep=Math.max(.15,level-base)
  b.at(x,level,z,yaw)
  b.box(0x91968f,0,-deep*.5,0,width-.28,deep,length-.21)
  b.box(0x263e48,0,.026,-end*.21,width-.5,.07,length*.68)
  b.box(0xcfd4d2,0,.067,end*.88,width-.35,.15,length*.17)
  b.box(0xe4eeed,0,3.38,0,width,.19,length)
  b.box(0x537586,0,3.50,0,width-.07,.086,length-.07)
  b.box(color,0,3.12,end+.12,width-.12,.36,.175,b.m.flat)
  b.box(0xdbece8,0,2.88,end+.094,width-.32,.089,.129,b.m.flat)
  const steel=0x456372
  for(const direction of [-1,1]){
    const shift=direction*side
    b.box(0xb7c6c6,shift,.334,0,.19,.68,2*end)
    b.box(0x91c1c8,shift,1.93,0,.074,2.57,2*end,b.m.glass)
    const bays=Math.max(2,Math.round(length/2.39))
    for(let i=0;i<=bays;i++)b.box(steel,shift,1.68,end*(i*2/bays-1),.124,3.36,.121)
    b.box(steel,shift,2.97,0,.133,.16,2*end)
    const handrail=direction*(side-.24)
    b.beam(0xdce9ea,[handrail,1.07,end],[handrail,.37,-end*.38],.096,b.m.metal)
    for(const z of [end*.85,end*.35])b.pole(steel,handrail,.414,z,.082,.86)
  }
  b.box(0x254557,0,1.38,-end,2*side,2.76,.11)
  b.box(0xa6c7c8,0,2.99,-end,2*side,.5,.11,b.m.glass)
  b.at()
}
