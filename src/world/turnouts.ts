import {Batch} from './primitives'
import {RailFrame} from './track'
import type {RailSweep} from './tram-rails'

/** 汇入点的里程以正向测绘轴为准。两根引桥间的交叉渡线与汇入正线的道岔分开绘制。 */
export interface JunctionPlan {
  line:string
  way:number
  head:boolean
  near:number
  first?:number
  second?:number
  main?:number
  back?:number
  outside?:boolean
}

export const junctions:JunctionPlan[]=[
  {line:'dl12',way:404548103,head:false,near:36176.3,main:36062.26,back:36092.44},
  {line:'cq2',way:815644102,head:true,near:12884.83,main:12812.91},
  {line:'cq4',way:1085235065,head:true,near:34472.23,first:34514.5,second:34564.9,main:34632.12,back:34630.65},
  {line:'cq6',way:555489352,head:false,near:5078.38,back:5001.49,outside:true},
  {line:'cq6',way:533137476,head:false,near:53416.53,first:53432.8,second:53477.8,main:53522.75,back:53523},
]

/** 外侧接入只移走返程股道的外栏杆。电车和普通高架的轨旁设施保持原状。 */
export function turnoutSide(line:string,s:number,isReturn:boolean){
  for(const plan of junctions){
    if(line!==plan.line)continue
    const to=isReturn?plan.back:plan.main
    if(to===undefined)continue
    const from=plan.second??plan.near
    if(s>=Math.min(from,to)-5 && s<=Math.max(from,to)+5)return plan.outside?'outer':'inner'
  }
}

export interface Turnout {
  tracks:number[][][] // 桥端至道岔尖轨，每点为厘米坐标
  cross?:number[][][] // 交叉渡线
  supports:number[][] // 横梁中心、偏航、宽度、柱脚高度
}

/** 连接段与既有铺装有重叠时，承轨板收在主线铺装下方。岔轨沿曲线汇合。 */
export function drawTurnout(sweep:RailSweep,b:Batch,link:Turnout,mono:boolean,mouth:RailFrame,gap:number){
  const rail=(points:number[][],cross:boolean)=>{
    const frames=points.map(([x,y,z],i)=>{
      const a=points[Math.max(0,i-1)],c=points[Math.min(points.length-1,i+1)]
      const yaw=Math.atan2(a[0]-c[0],a[2]-c[2])
      const pitch=Math.atan2(c[1]-a[1],Math.hypot(c[0]-a[0],c[2]-a[2]))
      return new RailFrame(x*.01,z*.01,yaw,y*.01,pitch)
    })
    if(!cross){
      // 直接共用引桥端部的横断面。坡度在 5 米高的接触线上会放大，不能分别用两侧短弦反算。
      const start=frames[0]
      const facing=Math.cos(start.yaw-mouth.yaw)<0?-1:1
      const side=Math.sign((start.x-mouth.x)*Math.cos(mouth.yaw)-(start.z-mouth.z)*Math.sin(mouth.yaw))
      const joint=mouth.local(side*gap*.5,0)
      frames[0]=new RailFrame(joint.x,joint.z,mouth.yaw+(facing<0?Math.PI:0),joint.y,mouth.pitch*facing)
    }
    if(mono){
      sweep.strip(frames,0,.849,-.016,-1.47,0xb7bbb4,true)
      for(const side of [-1,1])sweep.strip(frames,side*.44,.054,-.62,-.717,0x596566,true)
      return
    }
    if(cross){
      // 两股渡线之间填上托板，道岔轨枕不跨在空隙上。
      sweep.strip(frames,0,3.46,-.251,-.86,0x817e73,true)
    }else{
      sweep.strip(frames,0,4.67,-.333,-.947,0xa0a5a2,true)
      sweep.strip(frames,0,3.54,-.891,-1.873,0x878e8f,true)
      sweep.strip(frames,0,3.73,-.227,-.38,0x827960)
      for(let i=1;i<frames.length;i++){
        const p=frames[i-1],q=frames[i]
        const length=Math.hypot(q.x-p.x,q.y-p.y,q.z-p.z)
        const count=Math.max(1,Math.round(length/.65))
        p.batch(b)
        for(let j=0;j<count;j++){
          const z=-(j+.5)*length/count
          b.box(0xa6a198,0,-.196,z,2.44,.129,.247)
          for(const side of [-1,1])b.box(0x4d5053,side*.7175,-.122,z,.32,.044,.18)
        }
        if(i%3===0)b.pole(0x59646a,0,5.35,0,.026,.577)
      }
    }
    for(const side of [-1,1]){
      sweep.strip(frames,side*.7175,.08,-.011,-.18,0x7d7161)
      sweep.strip(frames,side*.7175,.082,cross?.011:.006,-.025,0xb3bfc1)
    }
    sweep.strip(frames,0,.049,5.092,5.048,0x444746,true)
    if(!cross)sweep.strip(frames,0,.038,5.66,5.622,0x515b60,true)
  }
  for(const points of link.tracks)rail(points,false)
  for(const points of link.cross??[])rail(points,true)
  for(const [x,y,z,angle,width,level] of link.supports){
    b.at(x*.01,y*.01,z*.01,angle*.0001)
    const top=mono?-1.49:-1.84
    const height=top-.88+(y-level)*.01
    b.box(0xa6abaa,0,top-.432,0,width*.01,.94,1.63)
    b.box(0x97a09f,0,top-.88-height*.5,0,1.77,height+.15,1.52)
  }
  b.at()
}
