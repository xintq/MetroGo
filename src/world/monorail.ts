import type * as T from 'three'
import { type Batch, PI, paint, text } from './primitives'
import { LIZIBA_SPAN, type Track } from './track'
import type { PierSite,RoadSpace } from './viaduct'

/** 轨道梁的顶面承担走行轮，两侧分别为导向面、集电轨和稳定轮接触面。 */
export function monorailBeam(b:Batch,track:Track,d:number,opposite:boolean,detail:boolean,wet:T.Material) {
  const m=b.m
  const p=track.frame(d,opposite)
  const a=track.frame(d-2,opposite),c=track.frame(d+2,opposite)
  const length=Math.hypot(a.x-c.x,a.z-c.z,a.y-c.y)
  const yaw=Math.atan2(a.x-c.x,a.z-c.z)
  const pitch=Math.asin((c.y-a.y)/length)
  b.at((a.x+c.x)*.5,p.y,(a.z+c.z)*.5,yaw,1,pitch)
  const l=length+.054
  b.box(0xb7b9b1,0,-.741,0,.849,1.469,l,wet)
  for(const s of [-1,1]){
    b.box(0x838981,s*.19,-.003,0,.292,.016,l,wet)
    b.box(0xa0a29b,s*.424,-.228,0,.012,.197,l)
    b.box(0xb2b1ab,s*.426,-1.052,0,.016,.155,l)
    b.box(0x5c6263,s*.461,-.63,0,.074,.096,l,m.metal)
    b.box(0xc9a25b,s*.507,-.715,0,.049,.044,l,m.metal)
    if(detail)b.box(0x55585a,s*.462,-.631,.3,.16,.214,.122)
  }
  if((d-2)%24===0){
    b.box(0x454947,0,-.015,.026,.851,.026,.038)
    b.box(0x4c5654,0,-1.533,0,.741,.121,1.42)
  }
}

/** 双线分别落在减振支座上。跨越道路时，门式墩的柱脚落在路肩以外。 */
export function monorailPier(b:Batch,track:Track,site:PierSite,roads:RoadSpace){
  const {frame:p,at,gap,center,columns}=site
  const fallback=Math.max(14,track.drop(at)+14)
  b.at(p.x,p.y,p.z,p.yaw)
  const left=center+Math.min(-gap*.5-1,...columns.map(x=>x-1.28))
  const right=center+Math.max(gap*.5+1,...columns.map(x=>x+1.28))
  const length=right-left
  const middle=(left+right)*.5
  b.box(0xadb3b1,middle,-2.163,0,length,1.155,1.874)
  b.box(0xbec1bc,middle,-2.688,0,length-.46,.373,1.707)
  for(const offset of columns){
    const x=center+offset
    const depth=roads.columnDepth(p,x,2.67,fallback)
    b.box(0xadaba3,x,-depth*.5-2.67,0,1.921,depth,1.645)
    for(const s of [-1,1]){
      b.box(0x9ea5a1,x+s*.936,-depth*.5-2.55,0,.215,depth,1.225)
      if(s>0?right-x<2.1:x-left<2.1)continue
      b.box(0xadb3b1,x+s*1.16,-3.034,0,1.84,.584,1.642,b.m.lit,0,0,s*.448)
    }
  }
  const bearings=gap?[-gap*.5,gap*.5]:[0]
  for(const x of bearings)b.box(0x525d63,center+x,-1.537,0,1.095,.148,1.498,b.m.metal)
}

function bay(b:Batch,x:number,y:number,z:number,side:number,shade:number,turn:boolean){
  const place=(color:number,dx:number,dy:number,dz:number,width:number,height:number,depth:number,metal=false)=>{
    if(turn)b.box(color,x+dz,y+dy,z+side*dx,depth,height,width,metal?b.m.metal:b.m.lit)
    else b.box(color,x+side*dx,y+dy,z+dz,width,height,depth,metal?b.m.metal:b.m.lit)
  }
  place(0xd9d3bb,.026,.01,0,.125,2.103,2.33)
  place(shade,.099,0,0,.063,1.919,2.15,true)
  place(0xd9ddd8,.135,.02,0,.039,1.946,.069)
  place(0xe4ddbe,.139,.388,0,.042,.065,2.169)
  place(0x9b947e,.23,-1.087,0,.48,.115,2.391)
}

/** 李子坝的列车通道留空。上下楼板、沿街住宅和站内承轨结构分别受力。 */
export function liziba(b:Batch,mid:number,trackLength:number) {
  const m=b.m
  const center=trackLength*.5
  const {halfWidth:half,length,roof}=LIZIBA_SPAN
  const facade=0xd9c69e
  const ribs=0xc0ad8e
  const cap=0x9f8875
  const level=3.12
  const windows=[0x426575,0x557786,0x3e5a69,0x819693,0x446774,0x5d747b]
  // 六至八层为轨道交通使用空间，八层所在的轨面上下都有独立减振缝。
  b.box(0xac9f87,mid,-14.5,center,2*half,25.2,length)
  b.box(0xe4d6b7,mid,-1.744,center,half*2+.56,.365,length+.66)
  b.box(0xccb686,mid,roof-.242,center,half*2+.44,.471,length+.48)
  for(const side of [-1,1]){
    const x=mid+side*half
    b.box(0xb7a082,x-side*1.725,2.32,center,3.456,8.069,length)
    for(let i=0;i<17;i++){
      const z=center+(i-8)*level
      b.box(0xa48e69,x+.05*side,2.243,z,.29,8.112,.359)
      b.box(0x416676,x+.049*side,2.945,z+1.543,.176,3.62,2.789,m.metal)
      b.box(0xc1c4bb,x+.166*side,3.076,z+1.543,.092,.102,2.874)
      b.box(0x888170,x+.176*side,-.41,z+1.541,.269,2.19,2.78)
    }
    const sign=m.surface('李子坝外墙',()=>paint(1024,180,c=>{
      c.fillStyle='#175442'
      c.fillRect(0,0,1024,180)
      text(c,'李 子 坝 站',515,70,95,'#ffffff','center',810)
      text(c,'LIZIBA  STATION',515,144,42,'#d7e5df')
    }),true)
    b.panel(sign,x+side*.372,5.668,center,9.78,1.719,side*PI/2)
    for(let j=0;j<2;j++) {
      const z=center+side*(length*.5+.086)
      const jamb=j?1:-1
      b.box(ribs,mid+jamb*9.427,2.51,z,5.779,8.234,.373)
      b.box(0x527185,mid+jamb*9.427,2.89,z+side*.202,5.121,3.385,.145,m.metal)
      for(let f=-2;f<=2;f++)b.box(0xede2c6,mid+jamb*9.427+f*.947,2.89,z+side*.302,.075,3.421,.097)
      b.box(0xf6e6c6,mid+jamb*6.452,2.51,z,.527,8.232,.482)
    }
    // 下沿与楼板齐平。给梁底、集电轨和跨坐在梁侧的稳定轮留出连续通道。
    for(const y of [-2.143,5.829])b.box(0x967d65,mid,y,center+side*26.874,2*half+.23,1.139,.769)
    for(let f=0;f<6;f++){
      const y=-3.692-f*3.13
      b.box(0x4a6971,x+side*.022,y,center,.138,1.739,length-.81,m.metal)
      const outsideZ=center+side*(length*.5+.072)
      b.box(0x506973,mid,y,outsideZ,half*2-.677,1.891,.173,m.metal)
      b.box(0xdac6a7,mid,y-1.024,outsideZ+side*.11,half*2,.184,.314)
      for(let j=-6;j<=6;j++){
        b.box(0xb9ad91,mid+j*1.931,y,outsideZ+side*.098,.162,2.088,.153)
        if((f+j)%4===0)b.box(0x799498,mid+j*1.931+.981,y,outsideZ+side*.092,1.571,1.805,.055,m.metal)
      }
      for(let i=-8;i<=8;i++)b.box(0xded7c6,x+side*.115,y,center+i*3.06,.312,1.83,.144)
    }
  }
  // 上部住宅的墙体、楼板、分格窗、阳台和空调外机。
  for(let f=0;f<11;f++){
    const y=roof+(f+.5)*level
    const width=half-1.11
    b.box(f%3===0?0xd4bf99:facade,mid,y,center,width*2,level,length-1.9)
    b.box(ribs,mid,y-level*.5,center,width*2+.31,.138,length-1.59)
    for(const s of [-1,1]){
      const x=mid+s*width
      for(let i=-7;i<=7;i++){
        const z=center+i*3.294
        const shade=windows[(i*7+f*13+62)%windows.length]
        bay(b,x,y,z,s,shade,false)
        if((i+7)%4===1){
          b.box(0xb4a38c,x+s*.612,y-.948,z,1.25,.126,3.09)
          b.box(0x9c9883,x+s*1.137,y-.543,z,.134,.85,3.035)
          b.box(0xeee7d0,x+s*1.14,y-.051,z,.186,.094,3.174)
        }
        if((i*3+f)%5===0)b.box(0xdad7be,x+s*.399,y-.619,z+.67,.455,.655,.866,m.metal)
      }
      const z=center+s*(length-1.9)*.5
      for(let i=-3;i<=3;i++)bay(b,mid+i*3.038,y,z,s,windows[(f+i+6)%windows.length],true)
    }
  }
  b.box(cap,mid,roof+level*11,center,23.04,.608,length-1.153)
  b.box(0xc4b698,mid+4.18,roof+level*11+1.635,center,6.8,2.873,13.13)
}
