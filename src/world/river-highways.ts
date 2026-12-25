import type {Batch,XYZ} from './primitives'
import type {Road,Edge} from './roads'
import {roadOpacity,roadPose} from './road-flow'

export interface RiverHighway {
  from:number
  to:number
  supports:[number,number][]
  style?:'suspension'|'cable'|'truss'|'strut'
  tower?:[number,number,number,number]
}

function point(road:Road,at:number,x:number,h:number):XYZ {
  const p=roadPose(road,at,x)
  return [p.x,p.y+h,p.z]
}

/** 同一座公路桥的两幅路面只有一组主塔和悬索，塔腿在两幅公路外侧。 */
function rigging(b:Batch,road:Road,bridge:RiverHighway,a:Edge,z:Edge){
  const [first,second,height,opposite]=bridge.tower!
  const near=road.width*.5+2.35
  const suspension=bridge.style==='suspension'
  const color=suspension?0xc2c9c4:0xd9d8ca
  const paint=suspension?0x8a9da8:0xe1d7bc
  for(const s of [first,second]){
    if(s<a.distance || s>=z.distance)continue
    const site=roadPose(road,s,0)
    const center=(opposite+near)*.5
    b.at(site.x,site.y,site.z,Math.atan2(-site.dx,-site.dz))
    b.box(color,center,-2.61,0,near-opposite+3.46,2.38,4.64)
    for(const x of [near,opposite]){
      b.box(color,x,height*.5-1.42,0,2.85,height+4.18,4.22)
      b.box(0xdce1dc,x,height+.81,0,3.54,.48,4.82)
      b.box(0xe36548,x,height+1.34,0,.53,.46,.54,b.m.flat)
    }
    for(const y of [height*.41,height*.939])b.box(color,center,y,0,near-opposite,2.57,3.82)
  }
  b.at()
  const [a0,b0]=[bridge.supports[0][0],bridge.supports.at(-1)![0]]
  if(suspension){
    const catenary=(s:number)=>{
      if(s<first || s>second){
        const t=s<first?(s-a0)/(first-a0):(b0-s)/(b0-second)
        return height*(.51*t+.49*t*t)+.96*(1-t)
      }
      const t=(s-first)/(second-first)
      return height-4*t*(1-t)*(height*.833)
    }
    const start=Math.max(a.distance,a0)
    const end=Math.min(z.distance,b0)
    if(start>=end)return
    for(const x of [near,opposite]){
      b.beam(paint,point(road,start,x,catenary(start)),point(road,end,x,catenary(end)),.65)
      const mark=Math.ceil(start/12)*12
      if(mark>=end || catenary(mark)<4.4)continue
      const inner=x===near?x-1.06:x+1.06
      const base=point(road,mark,inner,-1.23)
      b.beam(0xbfc4bf,point(road,mark,inner,catenary(mark)*.04),base,.34)
      b.beam(0xbfc4bf,point(road,mark,x,catenary(mark)),point(road,mark,inner,catenary(mark)*.04),.156)
      b.beam(0x9ca8a7,base,point(road,mark,inner+(x===near?-2:2),-1.63),.65)
    }
    return
  }
  const station=Math.ceil(a.distance/14)*14
  if(station>=z.distance || station<a0 || station>b0)return
  const mast=station<(first+second)*.5?first:second
  const length=Math.abs(station-mast)
  if(length<14)return
  const level=height*(.45+.53*Math.min(1,length/((second-first)*.5)))
  for(const x of [near,opposite]){
    b.beam(paint,point(road,station,x-Math.sign(x)*2.12,-.75),point(road,mast,x,level),.19)
  }
}

export function riverHighway(b:Batch,road:Road,span:RiverHighway,a:Edge,z:Edge){
  const yaw=Math.atan2(a.x-z.x,a.z-z.z)
  const len=Math.hypot(a.x-z.x,a.z-z.z,a.y-z.y)
  const middle=(a.distance+z.distance)*.5
  b.opacity=roadOpacity(a,z)
  const pitch=Math.asin((z.y-a.y)/len)
  const half=road.width*.5
  const near=Math.min(...span.supports.map(([s])=>Math.abs(s-middle)))
  const depth=span.tower?1.95:half<2.1?1.48:1.98+Math.max(0,1-near/43)**2*1.52
  b.at((a.x+z.x)*.5,(a.y+z.y)*.5,(a.z+z.z)*.5,yaw,1,pitch)
  b.box(0x8d999b,0,-.415-depth*.5,0,road.width*.85,depth-.814,len+.165)
  b.box(0x727d7f,0,-depth,0,road.width*.87,.16,len+.18)
  for(const sign of [-1,1]){
    b.box(0xb2bcb8,sign*half,-.88,0,.52,.56,len+.14)
    if(span.style==='truss'){
      const x=sign*half*.86
      b.box(0x607a77,x,-4.76,0,.41,.42,len+.17)
      b.beam(0x647e78,[x,-4.76,len*.5],[x,-1.43,-len*.5],.26)
    }
  }
  for(const [s,foot] of span.supports){
    if(s<a.distance || s>=z.distance)continue
    b.opacity=roadOpacity(a,z,(s-a.distance)/(z.distance-a.distance))
    const site=roadPose(road,s,0)
    const y=foot-site.y
    const width=Math.min(4.56,half*.9)
    b.at(site.x,site.y,site.z,Math.atan2(-site.dx,-site.dz))
    b.box(0xa6afaa,0,(y-depth)*.5,0,width,-depth-y,Math.min(width+.36,4.74))
    b.box(0x9ca7a4,0,-depth-.47,0,road.width*.92,1.31,3.04)
    if(span.style==='strut'){
      for(const sign of [-1,1]){
        const end=s+sign*33
        if(end<=span.from || end>=span.to)continue
        b.at()
        b.beam(0x93a4a6,point(road,s,0,-24),point(road,end,0,-2.27),2.44)
      }
    }
  }
  if(span.tower){
    b.opacity=roadOpacity(a,z)
    rigging(b,road,span,a,z)
  }
  b.opacity=1
  b.at()
}
