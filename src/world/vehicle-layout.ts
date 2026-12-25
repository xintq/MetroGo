import type { Line } from '../game/network'
import type { Seat } from './ridership'

export const CAR_LENGTH=19.2
export const DOORS=[3.15,7.45,11.75,16.05]
export const MONORAIL_DOORS=[5.35,13.85]
export const floorHeight=(line:Line)=>line.id==='dl201'?.816:line.id==='dl202'?.432:1.119
export const carLength=(line:Line)=>line.carLength??CAR_LENGTH
export const passengerCar=(line:Line)=>line.kind==='tram'?0:1

/** 车门以车厢中心为零，向车尾为正。202 路中间悬挂段不设置上下客车门。 */
export function doorCenters(line:Line,car:number):number[] {
  if(line.id==='dl201')return [-3.89,3.89]
  if(line.id==='dl202'){
    if(car===1)return []
    return car===0?[-2.08,2.447]:[-2.447,2.08]
  }
  const doors=line.kind==='monorail'?MONORAIL_DOORS:DOORS
  return doors.map(z=>(z-CAR_LENGTH*.5)*carLength(line)/CAR_LENGTH)
}

/** 同一组可坐、可站、可换人的角色按不同车厢的实际门距排布。 */
export function passengerLayout(line:Line,normal:Seat[]) {
  const door=doorCenters(line,passengerCar(line))
  if(door.length===4)return {seats:normal,door}
  const traditional=line.id==='dl201'
  const mono=line.kind==='monorail'
  const rows=mono?[-1.98,-1.23,.82,1.57]:traditional?[-2.25,-1.516,1.516,2.25]:[-.864,-.167,.53,1.227]
  const standing=mono?[-5.37,5.04,-6.14,6.04]:traditional?[-2.96,2.96,1.01,-2.03]:[-3.14,3.55,3.56,-3.11]
  const seats=normal.map(({side},slot):Seat=>{
    const row=[0,1,0,1,2,2,3,3][slot]
    const z=slot<8 ? rows[row] : standing[slot-8]
    const entry=slot>=8?Number(z>0):[0,0,0,0,1,1,1,1][slot]
    // 单轨两端各有一对站位。让他们分居过道两侧，朝车端看时仍能分别看见。
    const across=mono && slot>=10?-side:side
    return {side:across,z,door:entry,standing:slot>=8}
  })
  return {seats,door}
}
