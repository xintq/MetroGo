import routes from './tram-routes.json'
import type {Track} from './track'
import {streetKey,walkingLines,type Driveway} from './tram-street'

interface StreetPlan {
  lanes:Record<number,number[]>
  walks:number[][]
  cuts:Driveway[][]
}

/** 同一条线路正反两向的对向股道在测绘线两侧，避让区间分别计算。 */
export function streetPlan(track:Track):StreetPlan{
  return (routes as Record<string,StreetPlan>)[streetKey(track)]
}

/** 调坡和排班会使部分普通车道重新开放。与本次排班一同生成的双向衔接表优先。 */
export function transferredLanes(track:Track,revised?:Record<string,Record<number,number[]>>){
  return revised?.[streetKey(track)]??streetPlan(track).lanes
}

/** 在三条可选的步行线上优先找能走完该段的一条。遇店铺台阶、树或路灯才缩短路程。 */
export function clearWalk(track:Track,start:number,end:number,side:number,seed:number){
  const plan=streetPlan(track)
  const from=track.chainage(0)
  const sign=track.stops[0].at<track.stops.at(-1)!.at?1:-1
  const low=Math.min(track.chainage(start),track.chainage(end))
  const high=Math.max(track.chainage(start),track.chainage(end))
  let length=7
  let best:{start:number;end:number;offset:number}|undefined
  for(let i=0;i<walkingLines.length;i++){
    const line=(seed+i)%walkingLines.length
    const spans=plan.walks[line+(side>0?walkingLines.length:0)]
    for(let k=0;k<spans.length;k+=2){
      if(spans[k]*.01>=high)break
      const a=Math.max(low,spans[k]*.01)
      const b=Math.min(high,spans[k+1]*.01)
      if(b-a<=length)continue
      length=b-a
      const first=(a-from)*sign,last=(b-from)*sign
      best={start:Math.min(first,last),end:Math.max(first,last),offset:walkingLines[line]}
      if(a===low && b===high)return best
    }
  }
  return best
}
