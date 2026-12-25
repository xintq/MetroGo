import type {Line} from '../game/network'
import {carLength} from './vehicle-layout'
import {smooth} from './primitives'

/** 坐标原点为停车标。站台的纵坐标朝车尾增加，横坐标从股道中心向外量取。 */
export function tramIsland(line:Line){
  const traditional=line.id==='dl201'
  const trainLength=line.cars*carLength(line)
  const edge=traditional?1.325:1.442
  const back=edge+4.226
  return {
    trainLength,mid:trainLength*.5,length:trainLength+14,edge,back,
    height:traditional?.272:.394,bay:traditional?5.83:9.16,
    shelter:back-.574,signX:3.921,signZ:-3.748,
  }
}

// 两侧长椅之间的玻璃雨棚在岛后缘。给走动乘客、离车乘客和候车人各留一条通道。
export const walkLane=4.18
export const exitLane=3.19
export const waitingLane=2.21
export const queuePitch=.881
export const queueFirst=.99

/** 前十个位置候车，后四个位置留给两组同行家庭。每扇门后方空出排队区。 */
export function waitingSpots(line:Line){
  if(line.id==='dl201')return [-6.19,-5.06,-3.93,-2.8,.59,6.51,7.61,8.71,14.43,15.54,-1.67,-.54,16.66,17.77]
  return [-5.98,-3.44,-.15,11.67,13.07,15.77,17.08,18.43,27.18,30.23,-2.29,-1.24,31.38,32.43]
}

/** 在原地完成转身。速度和行走方向连续，不从安全岛一端瞬移到另一端。 */
export function walkCycle(seconds:number,start:number,end:number,speed:number){
  const length=end-start
  const turnTime=1.44
  // 起步和停步分别用一小段匀加减速。以走过的米数驱动步态，转身时双脚停在端点。
  const ramp=Math.min(.46,length/speed)
  const walking=length/speed+ramp
  const duration=walking+turnTime
  const phase=seconds%(duration*2)
  const t=phase%duration
  const reverse=phase>=duration
  const remaining=Math.max(0,walking-t)
  let traveled=speed*(t-ramp*.5)
  if(t<ramp)traveled=.5*speed*t*t/ramp
  else if(remaining<ramp)traveled=length-.5*speed*remaining*remaining/ramp
  const turn=smooth((t-walking)/turnTime)
  return {
    at:reverse?end-traveled:start+traveled,
    traveling:traveled<length,traveled,
    yaw:(reverse?Math.PI:0)+turn*Math.PI,
  }
}
