import type { Track } from './track'
import {smooth} from './primitives'
import alignment from './tram-avenue.json'

/** 202 路经过黑石礁和学苑广场时，公路先在轨道南侧，斜穿桥下后转到北侧。
 * 坐标固定在兴工街起算的测绘里程上。改变交路或方向不会令道路和桥互换位置。 */
const {start,step,profile}=alignment
const end=start+(profile.length-1)*step
const position=(at:number)=>{
  const t=(at-start)/step
  const i=Math.max(0,Math.min(profile.length-2,Math.floor(t)))
  const u=t-i
  const a=profile[Math.max(0,i-1)],b=profile[i],c=profile[i+1],d=profile[Math.min(i+2,profile.length-1)]
  const sample=(k:number)=>{
    const from=i===0?c[k]-b[k]:(c[k]-a[k])*.5
    const to=i===profile.length-2?c[k]-b[k]:(d[k]-b[k])*.5
    return .001*(b[k]+u*(from+u*(3*(c[k]-b[k])-2*from-to+u*(2*(b[k]-c[k])+from+to))))
  }
  return {x:sample(0),y:sample(1),z:sample(2)}
}

export function dividedRoad(at:number) {
  return (at>=5320 && at<=5910) || (at>=start && at<=end)
}

export function detachedRails(at:number){
  return (at>5360 && at<5845) || (at>5995 && at<8660)
}

/** 保留原来每两米的铺装断面，在桥台的实际里程处额外切一刀。
 * 车轮和行人仍使用原来的规则采样，桥底、路缘和检修道使用相同的桥头。 */
export function tramSections(track:Track,start:number,meters:number){
  const cuts:number[]=[]
  for(let d=start;d<=start+meters;d+=2)cuts.push(d)
  const end=cuts.at(-1)!
  for(const d of track.tramBridgeEnds){
    if(d<=start || d>=end || Number.isInteger((d-start)/2))continue
    const index=cuts.findIndex(value=>value>d)
    cuts.splice(index,0,d)
  }
  return cuts
}

export function cityAvenue(track:Track,d:number){
  if(track.line.id!=='dl202')return
  // 同一桥头从两端反算时可能相差 10⁻¹² 米，统一到微米后再选择路段。
  const at=Math.round(track.chainage(d)*1e6)/1e6
  if(!dividedRoad(at))return
  const direction=track.stops[0].at<track.stops.at(-1)!.at?1:-1
  if(at<start){
    const frame=track.frame(d)
    const p=frame.local(-track.gap(d)*.5,-.068)
    const drop=(s:number)=>6.18*smooth((s-5320)/164)*smooth((5910-s)/162)
    return {x:p.x,y:p.y-drop(at),z:p.z,yaw:frame.yaw,
      pitch:Math.atan(Math.tan(frame.pitch)+direction*(drop(at-1)-drop(at+1))*.5),shrink:0}
  }
  const a=position(at-.5),b=position(at+.5)
  const dx=(b.x-a.x)*direction,dz=(b.z-a.z)*direction
  const shrink=2.05*smooth((at-6040)/113)*smooth((8560-at)/160)
  return {...position(at),yaw:Math.atan2(-dx,-dz),pitch:Math.atan2((b.y-a.y)*direction,Math.hypot(dx,dz)),shrink}
}

/** 路面中心和法线是汽车、轮胎、人行道与净空遮罩共同的基准。 */
export function avenueSection(track:Track,d:number){
  const gap=track.gap(d)
  const custom=cityAvenue(track,d)
  const rail=custom?undefined:track.frame(d)
  const {x,y,z}=custom??rail!.local(-gap*.5,-.068)
  const yaw=custom?.yaw??rail!.yaw
  const pitch=custom?.pitch??rail!.pitch
  return {x,y,z,yaw,pitch,rightX:Math.cos(yaw),rightZ:-Math.sin(yaw),
    half:gap*.5+10.05-(custom?.shrink??0)}
}
