import type {Batch} from './primitives'
import {smooth} from './primitives'
import type {Edge,Pavement,Road} from './roads'
import {roadOpacity,roadPose} from './road-flow'
import {NO_LEFT,NO_RIGHT,REPLACED} from './road-plan'
import data from './road-overpasses.json'

export interface BridgeDeck {
  way:number
  at:number
  from:number
  to:number
  piers:number[][]
  portals?:number[][]
  depth:number
  shadow?:number[]
  continuous?:boolean
  warning?:boolean
  screen?:boolean
}

export const roadDecks:Record<string,Record<string,BridgeDeck>>=data

/** 每一跨共用路面顶点的里程，弯道按桥梁两端的中点、俯仰角和水平切线放置箱梁。 */
export function roadBoxGirder(b:Batch,road:Road,span:BridgeDeck,a:Edge,c:Edge,low:boolean,edgeRule=0){
  const u=c.x-a.x,v=c.z-a.z
  const length=Math.hypot(u,v,c.y-a.y)
  if(length<.01)return
  const half=(a.half+c.half)*.5
  const pitch=Math.atan2(c.y-a.y,Math.hypot(u,v))
  const width=half*1.53
  const bottom=span.depth
  const yaw=Math.atan2(-u,-v)
  b.opacity=roadOpacity(a,c)
  b.at((a.x+c.x)*.5,(a.y+c.y)*.5,(a.z+c.z)*.5,yaw,1,pitch)
  b.box(0x899395,0,-.415-bottom*.5,0,width,bottom-.82,length+.13)
  b.box(0x69767b,0,-bottom+.054,0,width+.23,.122,length+.12)
  const bays=Math.ceil(length/2.09)
  for(const side of [-1,1]){
    // 匝道合流口由合并后的铺装边界统一收边，不再沿原来的分段线加一条凸缘。
    if(edgeRule&(REPLACED|(side<0?NO_LEFT:NO_RIGHT)))continue
    b.box(0xb8c1be,side*(half+.18),-.58,0,.26,.61,length+.092)
    b.box(0x7b8b8d,side*(half+.26),-.826,0,.18,.107,length+.092)
    if(!low){
      b.box(0x637277,side*width*.414,-bottom-.041,0,.134,.119,length+.085)
      b.box(0xcfd4cd,side*(half+.244),-.275,0,.115,.096,length+.063)
    }
    if(!span.screen)continue
    // 东北路实拍中可见浅色隔声屏和蓝灰分格，折边向上层车道内侧收口。
    const edge=side*(half+.16)
    b.box(0xbacaca,edge,1.377,0,.107,2.52,length+.04)
    b.box(0x7e9ca9,edge,1.812,0,.136,.742,length+.05)
    b.box(0x486878,edge,2.614,0,.157,.088,length+.068)
    b.box(0x91a9ae,edge-side*.191,2.903,0,.13,.667,length+.045,b.m.lit,0,0,side*.59)
    for(let i=0;i<bays;i++){
      const z=length*(i/bays-.5)
      b.box(0x587380,edge,1.37,z,.19,2.614,.101)
      b.box(0x5c7581,edge-side*.19,2.903,z,.194,.692,.1,b.m.lit,0,0,side*.59)
    }
  }
  for(const [meter,degrees,left,lowBase,right,highBase,depth] of span.portals??[]){
    if(meter<a.distance || meter>=c.distance)continue
    b.opacity=roadOpacity(a,c,(meter-a.distance)/(c.distance-a.distance))
    const site=roadPose(road,meter,0)
    const rotation=Math.atan2(-site.dx,-site.dz)-degrees*Math.PI/180
    b.at(site.x,site.y,site.z,rotation)
    const middle=(left+right)*.5
    const length=right-left
    const ceiling=-1.9
    b.box(0x899698,middle,ceiling-depth*.5,0,length+1.79,depth,1.76)
    for(const level of [ceiling-.09,ceiling-depth+.085]){
      b.box(0xb4bfbc,middle,level,0,length+1.82,.164,1.84)
    }
    for(const [x,base] of [[left,lowBase],[right,highBase]]){
      const foot=base-site.y
      const top=ceiling-depth+.08
      b.pole(0xb0b9b5,x,(foot+top)*.5,0,1.73,top-foot)
      b.pole(0x95a3a4,x,top-.24,0,1.859,.49)
      const reach=Math.min(length*.21,3.8)
      b.beam(0x9ca9a8,[x,top-1.42,0],[x-Math.sign(x)*reach,top+.19,0],.783)
    }
  }
  for(const [meter,offset,base] of road.street?.piers??span.piers){
    if(meter<a.distance || meter>=c.distance)continue
    b.opacity=roadOpacity(a,c,(meter-a.distance)/(c.distance-a.distance))
    const site=roadPose(road,meter,offset)
    const cap=site.y-bottom-.046
    const height=cap-base
    if(height<1.6)continue
    b.at(site.x,base,site.z,Math.atan2(-site.dx,-site.dz))
    const capWidth=Math.max(width,2*Math.abs(offset)+1.4)
    b.box(0x919c9b,-offset,height-.276,0,capWidth,.703,1.786)
    b.box(0xbdc4bf,-offset,height-.078,0,capWidth+.084,.136,1.84)
    b.pole(0xacb3b0,0,(height-.5)*.5,0,1.64,height-.5)
    b.pole(0x8b9694,0,height-.688,0,1.93,.246)
    for(const side of [-1,1]){
      b.beam(0x9ba5a2,[0,height-1.865,0],[-offset+side*capWidth*.36,height-.354,0],.85)
    }
    if(span.warning && !low){
      for(let j=0;j<7;j++){
        b.pole(j%2?0x343b3c:0xedba49,0,1.04+j*.227,0,1.668,.231)
      }
    }
  }
  b.opacity=1
  b.at()
}

/** 按实际桥缘给电车街的顶点赋予阴影。只在路段创建时计算，低画质同样能分辨桥下位置。 */
export function overpassShade(road:Pavement,id:string){
  const levels=roadDecks[id]
  if(!levels || !road.xyz.length)return
  const spans=Object.values(levels).filter(span=>span.shadow)
  const factor=(x:number,z:number)=>{
    let shade=0
    for(const {shadow} of spans){
      const [x0,z0,dx,dz,half]=shadow!
      const a=x-x0,b=z-z0
      const range=Math.abs(a*dx+b*dz)
      if(range>84)continue
      const cross=Math.abs(a*dz-b*dx)
      const depth=smooth((half+2.55-cross)/2.87)*(1-smooth((range-44)/40))
      shade=Math.max(shade,depth)
    }
    return shade
  }
  road.shelter=[]
  for(let i=0;i<road.xyz.length;i+=3)road.shelter.push(factor(road.xyz[i],road.xyz[i+2]))
  for(let i=0;i<road.kerb.length;i+=3){
    const light=1-.39*factor(road.kerb[i],road.kerb[i+2])
    for(let j=0;j<3;j++)road.shade[i+j]*=light
  }
}
