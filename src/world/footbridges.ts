import type {Batch} from './primitives'
import {RailFrame,type Track} from './track'

interface Stair {
  x:number
  run:number
  floor:number
  back?:number
}

export interface Footbridge {
  way:number
  name:string
  at:number
  edges:[number,number]
  deck:number
  skew?:number
  color:number
  piers:[number,number][]
  stairs:Stair[]
}

/** 横距从正向测绘股道向右量，楼梯长度的正负指向里程增减方向。
 * 桥位、跨径和入口方向来自 OSM，支承高度依游戏中的地面和接触网调校。
 * 香炉礁一侧地面落差达 6 米，平台下折返一次。双 D 港东侧主跨跨越两幅道路。 */
export const footbridges:Record<string,Footbridge[]>={
  dl3:[
    {
      way:239896891,name:'香炉礁至金家街人行天桥',at:4944.5,edges:[-21.1,6.6],deck:8.04,color:0x527989,
      piers:[[-19.8,-6.54],[5.3,-6.54]],
      stairs:[{x:-19.8,run:14,floor:-4.41,back:-22.45},{x:5.3,run:-14,floor:-5.02,back:7.95}],
    },
    {
      way:187360363,name:'保税区至双 D 港人行天桥',at:34449.1,edges:[-13.5,13.55],deck:7.98,color:0x61838b,
      piers:[[-12.2,-2.46],[12.25,-2.21]],
      stairs:[{x:-12.2,run:-19.8,floor:-2.16},{x:12.25,run:-16.55,floor:-1.88}],
    },
    {
      way:240834772,name:'双 D 港东侧人行天桥',at:36640.7,edges:[-77,10.4],skew:-.034,deck:8.18,color:0x477793,
      piers:[[-75.7,-1.98],[-43,-2.3],[-16.8,-2.3],[9.1,-2.03]],
      stairs:[{x:-75.7,run:16.05,floor:-2.43},{x:9.1,run:20.8,floor:-2.48}],
    },
    {
      way:1103338100,name:'小窑湾至金石滩人行天桥',at:44369.1,edges:[-15.2,11.3],deck:7.98,color:0x668884,
      piers:[[-13.9,-2.18],[9.94,-2.1]],
      stairs:[{x:-13.9,run:17.4,floor:-2.25},{x:6.36,run:17.9,floor:-2.17}],
    },
  ],
  dl202:[
    {
      way:813375758,name:'学苑广场人行天桥',at:7392,edges:[-16.68,41.26],deck:7.98,color:0x227ab0,
      piers:[[-15.38,-.53],[8.4,-.46],[39.96,-.41]],
      stairs:[{x:-15.38,run:-17.3,floor:-.48},{x:-15.38,run:15.2,floor:-.29},{x:39.96,run:-22.9,floor:-.38}],
    },
  ],
}

export function footbridgeFrame(track:Track,span:Footbridge){
  const reverse=track.stops[0].at>track.stops.at(-1)!.at
  const origin=track.frame(track.distanceAt(span.at),reverse)
  return new RailFrame(origin.x,origin.z,origin.yaw+(reverse?Math.PI:0)+(span.skew??0),origin.y)
}

const width=2.4
const halfDeck=1.5
const beamDepth=.98
const trim=0xe0e4df

/** 主梁两边在梯口留空。扶手和中横档在远近两档都连续。 */
function balustrade(b:Batch,span:Footbridge,z:number,left:number,right:number,detail:boolean){
  if(right-left<.02)return
  const length=right-left
  const center=(left+right)*.5
  const bays=Math.ceil(length/1.82)
  const {color,deck}=span
  for(const height of [.13,.88,1.22]){
    b.box(color,center,deck+height,z,length,.071,.089,b.m.metal)
  }
  for(let n=0;n<=bays;n++){
    const x=left+n*length/bays
    b.box(color,x,deck+.623,z,.085,1.25,.092)
    if(n===bays)break
    const bars=detail?8:3
    for(let i=1;i<=bars;i++){
      const u=x+i*length/bays/(bars+1)
      b.box(color,u,deck+.512,z,.033,.753,.032)
    }
  }
}

function stairRail(b:Batch,color:number,x:number,start:number,end:number,high:number,low:number){
  for(const side of [-1,1]){
    const edge=x+side*(width*.5-.045)
    for(const y of [.14,.59,1.06])b.beam(color,[edge,high+y,-start],[edge,low+y,-end],.057)
    const bays=Math.ceil(Math.abs(start-end)/1.44)
    for(let i=0;i<bays;i++){
      const u=i/bays
      b.box(color,edge,high+(low-high)*u+.517,-start+(start-end)*u,.061,1.08,.063)
    }
  }
}

function flight(b:Batch,span:Footbridge,x:number,start:number,end:number,high:number,low:number,detail:boolean){
  const height=high-low
  const run=end-start
  const pitch=-Math.atan(height/run)
  b.box(0xb7bfbe,x,(high+low)*.5-.148,-(start+end)*.5,width,.288,Math.hypot(run,height)+.054,b.m.lit,0,pitch)
  const steps=Math.ceil(height/.184)
  if(detail){
    for(let i=0;i<steps;i++){
      const u=(i+.5)/steps
      b.box(0xd7d8d2,x,high-u*height,-start-u*run,width-.128,height/steps,Math.abs(run)/steps+.008)
    }
  }
  for(const side of [-1,1]){
    b.box(trim,x+side*1.163,(high+low)*.5-.069,-(start+end)*.5,.112,.419,Math.hypot(run,height)+.059,b.m.lit,0,pitch)
  }
  stairRail(b,span.color,x,start,end,high,low)
}

function staircase(b:Batch,span:Footbridge,stair:Stair,detail:boolean){
  const {x,run,floor,back}=stair
  const side=Math.sign(run)
  const mid=(span.deck+floor)*.5
  const turn=back!==undefined
  const split=turn?run:(run+side*halfDeck)*.5
  const stop=split-side*(turn?1.23:.68)
  const restart=turn?stop:split+side*.68
  const next=back??x
  const last=turn?0:run
  const center=(x+next)*.5
  const landing=width+Math.abs(next-x)
  flight(b,span,x,side*halfDeck,stop,span.deck,mid,detail)
  flight(b,span,next,restart,last,mid,floor,detail)
  b.box(0xc9cfcb,center,mid-.158,-split,landing,.316,turn?2.49:1.393)
  if(turn){
    const edge=split+side*1.214
    for(const delta of [-1,1]){
      const outside=center+delta*(landing*.5-.046)
      for(const h of [.14,.59,1.06])b.beam(span.color,[outside,mid+h,-stop],[outside,mid+h,-edge],.064)
      b.pole(0x9ca5a5,center+delta*1.33,(mid+floor)*.5-1.41,-split,.62,mid-floor+2.38)
    }
    balustrade(b,{...span,deck:mid},-edge,center-landing*.5,center+landing*.5,false)
  }else{
    stairRail(b,span.color,x,stop,restart,mid,mid)
    b.pole(0xa6afac,x,(mid+floor)*.5-.66,-split,.62,mid-floor+.91)
  }
  // 斜坡上的落地平台要一直封到地面以下。
  b.box(0xb4bab7,next,floor-.651,-last-side*(turn?-.57:.57),width,1.302,1.2)
  for(const edge of [-1,1])b.box(span.color,next+edge*1.155,floor+.512,-last,.061,1.09,.063)
}

/** 学苑广场南侧梯口通向候车岛入口，北侧横穿绿带后接黄浦路步道。
 * 路径内侧的接缝低于站台面几毫米，不在沥青上叠放一块共面的地砖。 */
function xueyuanWalks(b:Batch){
  const pavement=0xb9b5a9
  const joint=0x938f86
  const ramp=(x:number,from:number,to:number,bottom:number,top:number)=>{
    const pitch=Math.atan((top-bottom)/(to-from))
    const center=-(from+to)*.5
    b.box(pavement,x,(bottom+top)*.5-.44*Math.cos(pitch),center-.44*Math.sin(pitch),
      2.19,.88,Math.hypot(to-from,top-bottom)+.015,b.m.lit,0,pitch)
    for(const sign of [-1,1]){
      const edge=x+sign*1.035
      b.beam(0x698893,[edge,bottom+.86,-from],[edge,top+.86,-to],.064)
      for(let i=0;i<=5;i++){
        b.pole(0x6a858d,edge,bottom+.417+(top-bottom)*i/5,-from+(from-to)*i/5,.065,.887)
      }
    }
  }
  b.box(pavement,-12.29,-.768,18.86,8.52,.62,2.44)
  for(let i=0;i<8;i++)b.box(joint,-15.86+i,-.454,18.86,.014,.009,2.412)
  ramp(-9.174,-17.65,-8.29,-.458,.388)
  // 书香一街一侧两处入口沿同一条步道连接，台阶底部的下层基础埋入草坡。
  b.box(0xbeb9ad,-16.942,-.659,1.12,1.88,.62,33.37,b.m.lit,0,.0056)
  b.box(pavement,-17.297,-.557,-16.838,6.168,.592,2.33)
  b.box(pavement,39.974,-.758,24.581,2.427,.778,3.54)
  const angle=.0625
  b.box(pavement,35.888,-.641,25.366,5.947,.91,1.971,b.m.lit,0,0,-angle)
  for(let i=0;i<5;i++){
    b.box(joint,33.465+i*1.1,-.0341-(.55+i*1.1)*Math.tan(angle),25.366,.017,.009,1.93)
  }
}

function approach(b:Batch,stair:Stair,span:Footbridge){
  const x=stair.back??stair.x
  const dir=Math.sign(stair.run)*(stair.back?-1:1)
  const u=stair.back?0:stair.run
  if(span.at===44369.1){
    // 西侧绕过林地后接辽河东路，东侧先沿林缘向前，再转入滇池路。
    const left=x<0
    const end=left?23.67:36.93
    const corner=left?-.034:-.11
    const length=end-u+.06
    b.box(0xbcb9a9,x,stair.floor+corner*.5-.31,-(end+u)*.5,2.13,.61,length,b.m.lit,0,Math.atan(corner/length))
    const target=left?-27.39:34.48
    const distance=target-x
    const rise=left?.185:.482
    b.box(0xb9b8a9,(x+target)*.5,stair.floor+corner+rise*.5-.314,-end,Math.abs(distance)+1.98,.61,2.13,
      b.m.lit,0,0,Math.atan(rise/distance))
    return
  }
  const length=span.at===4944.5?5.8:2.86
  const depth=span.at===4944.5?1.26:.61
  const y=stair.floor-.012
  b.box(0xbab9ad,x,y-depth*.5,-u-dir*(length*.5+1.184),2.13,depth,length)
  for(let i=1.84;i<length+1.1;i+=.92){
    b.box(0x908e87,x,y+.002,-u-dir*i,2.11,.007,.018)
  }
}

/** 半开区间唯一归属，正反向、从中途始发以及远近切换均复用相同的测绘锚点。 */
export function buildFootbridges(b:Batch,track:Track,start:number,meters:number,detail:boolean){
  const entries=footbridges[track.line.id]
  if(!entries)return
  for(const span of entries){
    const d=track.distanceAt(span.at)
    if(d<start || d>=start+meters)continue
    footbridgeFrame(track,span).batch(b)
    const {deck,color}=span
    const [left,right]=span.edges
    const center=(left+right)*.5
    const length=right-left
    b.box(0xcdd4d2,center,deck-.128,0,length,.256,3.04)
    b.box(0x96a6a8,center,deck-.59,0,length-.17,.672,2.38)
    b.box(0xb7c1c2,center,deck-beamDepth+.033,0,length-.12,.089,2.52)
    for(const side of [-1,1]){
      b.box(trim,center,deck-.524,side*1.29,length,.834,.226)
      b.box(0x7d9196,center,deck-.842,side*1.409,length,.058,.02)
      const doors=span.stairs.filter(stair=>Math.sign(stair.run)===side).sort((a,c)=>a.x-c.x)
      let cursor=left
      for(const stair of doors){
        balustrade(b,span,-side*halfDeck,cursor,stair.x-width*.5,detail)
        cursor=stair.x+width*.5
      }
      balustrade(b,span,-side*halfDeck,cursor,right,detail)
      const x=side<0?left:right
      for(const h of [.13,.88,1.22])b.box(color,x,deck+h,0,.088,.071,halfDeck*2)
      for(let i=-6;i<=6;i++)b.box(color,x,deck+.508,i*.21,.04,.745,.035)
      b.box(color,x,deck+.619,0,.087,1.25,.092)
    }
    for(const [x,ground] of span.piers){
      const curb=track.line.id==='dl202' && x>0 && x<10
      const top=deck-beamDepth
      b.box(0xbec5c3,x,top-.182,0,1.64,.52,2.86)
      for(const offset of [-.78,.78]){
        b.pole(0xc1c7c3,x,(top+ground)*.5-.521,offset,curb?.64:.796,top-ground+.69)
        b.pole(0x969fa1,x,top-.496,offset,.929,.233)
      }
    }
    for(const stair of span.stairs){
      staircase(b,span,stair,detail)
      if(track.line.id==='dl3')approach(b,stair,span)
    }
    if(track.line.id==='dl202')xueyuanWalks(b)
    b.at()
  }
}
