import {Batch,PI} from './primitives'
import type {Road} from './roads'

/** 刘家坪站下方的换乘站厅及三组接线。横向正值指向茶园路，纵向负值指向百乐园。
 * 平面依据站房 1021592531、跨路人行桥 1021592532、北侧步道 1413422343 至 1413422348。
 * 轨面定为零。两套场景中环站消防道路标高不同，北侧两道楼梯分别落到对应的路肩。 */
export const accessLandings={
  cq6:[{s:-36.78,edge:-21.42,y:-12.50,meter:141.37},{s:36.54,edge:-20.18,y:-14.34,meter:68.04}],
  cq6b:[{s:-36.78,edge:-23.20,y:-7.52,meter:138.94},{s:36.54,edge:-21.96,y:-12.21,meter:65.61}],
}

/** 北侧两条人行支桥直接接到环站便桥，只在站房一侧打开相应宽度的护栏。 */
export function connectWalkway(roads:Road[],id:'cq6'|'cq6b'){
  const bridge=roads[id==='cq6'?2870:466]
  bridge.gates=accessLandings[id].map(({meter})=>({side:-1,meter,half:1.15}))
}

export function liujiaHall(b:Batch,id:'cq6'|'cq6b',middle:number,center:number,direction:number,color:string,aerial=false){
  b.at(middle,0,center,direction<0?PI:0)
  const lobby=-6.66
  const concrete=0xa9b4b3,steel=0x6a8087
  const width=28.6
  b.box(concrete,0,lobby-.28,0,width+.44,.56,99.4)
  b.box(0x929fa3,0,-3.18,0,width+.54,.47,99.4)
  for(const sign of [-1,1]){
    const x=sign*width*.5
    b.box(0x475f68,x,lobby+1.6,0,.25,3.21,98.8)
    b.box(0xc9d2ce,x+sign*.16,lobby+.34,0,.26,.68,99.2)
    b.box(color,x+sign*.17,lobby+2.91,0,.28,.29,99.51)
    for(let i=0;i<32;i++){
      const z=(i-15.5)*3.08
      b.box(0x77979e,x+sign*.156,lobby+1.69,z,.121,1.94,2.95)
      b.box(0x415761,x+sign*.227,lobby+1.84,z,.06,.082,3.06)
      b.box(0xcdd4d5,x+sign*.25,lobby+1.63,z+1.5,.183,2.64,.126)
    }
    b.box(0x97a8af,0,lobby+1.57,sign*49.35,width,3.18,.25)
    for(let i=-6;i<=6;i++){
      b.box(0x5c7883,i*2.08,lobby+1.74,sign*49.51,1.939,1.87,.15)
    }
  }
  for(const z of [-42,-14,14,42]){
    b.box(0x8c999b,0,lobby-.72,z,29.3,.86,1.57)
    for(const sign of [-1,1])b.beam(concrete,[sign*8.56,-8.93,z],[sign*13.53,lobby-.78,z],.86)
    if(aerial)for(const x of [-8.56,0,8.56])b.pole(concrete,x,-15,z,2.1,24.5)
  }

  // 北侧出入口沿外侧正线下方折向两端，留出桥墩与消防车的通行空间。
  const access=-15.35
  b.box(concrete,access,lobby-.21,0,2.61,.42,21.5)
  b.box(0xcedbdb,access,lobby+2.84,0,2.84,.22,21.65)
  for(const source of accessLandings[id]){
    // 鸟瞰中的环站路已按桥面标高单独放样，梯塔应落在站房与桥缘之间。
    // 两幅车道的中心距不同，南北各保留至少半米的检修空间。
    const landing=aerial?{...source,edge:source.s<0?-18.18:-16.79}:source
    const sign=Math.sign(landing.s)
    const begin=sign*10.65
    const distance=Math.abs(landing.s-begin)-1.04
    const drop=lobby-landing.y
    const count=Math.max(2,Math.ceil(drop/.164))
    const depth=distance/count
    const run=depth*sign
    for(let i=0;i<count;i++){
      const z=-begin-(i+.5)*run
      const top=lobby-(i+1)*drop/count
      b.box(0xb7bfbb,access,top-.187,z,2.57,.375,depth+.019)
      b.box(0xe4ddbb,access,top+.011,z-.47*run,2.48,.027,.059)
    }
    const length=access-landing.edge
    const z=-landing.s
    b.box(0xbfc7c2,landing.edge+length*.5+.66,landing.y-.265,z,length+1.34,.53,2.34)
    if(aerial){
      // 站区地形仅保留地面道路，独立建立通往地面的北侧梯塔。
      const span=26+landing.y
      b.box(0x99aeb0,landing.edge-.85,landing.y-span*.5,z,3.55,span,3.68)
      b.box(0xe0e5e2,landing.edge-.85,landing.y+.17,z,3.87,.34,4.02)
      b.box(0x577886,landing.edge-2.66,landing.y-span*.5,z,.12,span,2.6)
    }
    for(const side of [-1,1]){
      const x=access+side*1.204
      const last=-begin-sign*distance
      for(const h of [.59,1.13]){
        b.beam(steel,[x,lobby+h,-begin],[x,landing.y+h,last],.078)
      }
      for(let j=0;j<=12;j++){
        const t=j/12
        b.pole(steel,x,lobby-drop*t+.51,-begin-sign*distance*t,.081,1.33)
      }
      const end=side*sign===1?access-1.23:access+1.23
      const span=end-landing.edge
      const railZ=z+side*1.1
      for(const h of [.57,1.11])b.box(steel,end-span*.5,landing.y+h,railZ,span,.08,.08)
      for(let i=0;i<=4;i++)b.pole(steel,end-span*i/4,landing.y+.55,railZ,.08,1.16)
    }
  }
  // 茶园路南侧的有顶连廊。先在站内梁下水平引出，然后上坡，跨过两幅车道后接落地塔。
  const walkway=2.7
  const h=-2.77
  const flights=24
  for(let i=0;i<flights;i++){
    const t=(i+1)/flights
    b.box(0xb1bcba,25.9+(i+.5)*.615,lobby+t*(h-lobby)-.235,walkway,.64,.47,3.63)
  }
  for(const [lo,hi,y] of [[13.9,25.96,lobby],[40.6,76.72,h]]){
    const x=(lo+hi)*.5
    b.box(concrete,x,y-.34,walkway,hi-lo,.68,3.79)
    b.box(0xd0dad9,x,y+3.16,walkway,hi-lo,.29,4.19)
    for(const side of [-1,1]){
      const z=walkway+side*1.78
      b.box(0x8aa1ab,x,y+1.54,z,hi-lo,2.99,.062,b.m.glass)
      for(const dy of [.32,1.25,2.98])b.box(steel,x,y+dy,z,hi-lo,.132,.146)
      b.box(color,x,y+2.83,z+side*.084,hi-lo,.133,.085)
      const n=Math.ceil((hi-lo)/2.37)
      for(let k=0;k<=n;k++)b.box(steel,lo+(hi-lo)*k/n,y+1.39,z,.146,3.36,.147)
    }
  }
  for(const side of [-1,1]){
    const z=walkway+side*1.78
    for(const raise of [0,1.12,3.08])b.beam(steel,[25.9,lobby+raise,z],[40.66,h+raise,z],.11)
    for(let i=0;i<=7;i++)b.box(steel,25.9+14.76*i/7,lobby+(h-lobby)*i/7+1.54,z,.14,3.37,.14)
  }
  const pitch=Math.atan2(h-lobby,14.76)
  b.box(0xd0dad9,33.28,(lobby+h)*.5+3.16,walkway,Math.hypot(14.76,h-lobby)+.12,.29,4.19,b.m.lit,0,0,pitch)
  for(const x of [30,42.84]){
    const y=x===30?-6.08:h-.44
    b.box(concrete,x,y,walkway,1.57,.76,4.05)
    b.pole(0x9eaeae,x,(y-19)*.5,walkway,1.45,y+19)
  }
  const towerHeight=aerial?15.7:12.41
  b.box(0x93aeb3,78.5,.775-towerHeight*.5,walkway,4.14,towerHeight,4.75)
  b.box(0xd6e0de,78.5,.86,walkway,4.52,.38,5.08)
  for(const side of [-1,1]){
    const z=walkway+side*2.41
    b.box(0x42636f,78.5,-4.65,z,2.78,10.36,.069)
    for(let i=0;i<6;i++)b.box(steel,78.5,-i*1.87,z+side*.06,3.22,.109,.106)
  }
  b.at()
}
