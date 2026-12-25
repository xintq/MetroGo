import {Batch,PI,paint,text,smooth} from './primitives'
import type {Track} from './track'
import {avenueSection,detachedRails} from './tram-avenue'
import {roadPoint} from './tram-street'
import piers from './tram-piers.json'
import lighting from './tram-lighting.json'

/** 隔声屏侧别以兴工街开往小平岛前为准。起止里程取双向前方录像中可见的区段。 */
export function screenSide(at:number) {
  if(at>=6388 && at<6738)return 1
  if(at>=7932 && at<8306)return -1
  return 0
}

export function runningSign(track:Track){
  return track.stops[0].at<track.stops.at(-1)!.at?1:-1
}

/** 外景镜头沿临街一侧拉开，过渡时从接触网顶上经过。镜头不切到隔音屏后面。 */
export function bridgeCamera(track:Track,d:number){
  if(track.line.id!=='dl202')return
  const at=track.chainage(d)
  const section=at<5900?[5360,5470,5696,5830]:at<7300?[5988,6145,6762,6866]:[7730,7920,8430,8600]
  const [approach,on,off,exit]=section
  // 黑石礁西桥台的返程镜头掠过坡地树冠，随桥头纵坡越过树梢后再收回。
  const treeLine=(runningSign(track)<0?5.36:4.1)*smooth((at-6800)/39)*smooth((6925-at)/69)
  if(at<=approach || (at>=exit && !treeLine))return
  const raw=Math.max(0,Math.min(1,(at-approach)/(on-approach),(exit-at)/(exit-off)))
  const weight=raw*raw*(3-2*raw)
  const side=(at>7300?1:-1)*runningSign(track)
  const lower=smooth((at-6610)/104)*smooth((6840-at)/78)
  const height=3.37+weight*(.69-4.38*lower)+treeLine+(side<0?6.35:2.86)*Math.sin(Math.sqrt(weight)*PI)
  return {x:4.02+weight*(side*18.6-6.27),height,lead:7.9+weight*6.6,
    focus:.2+weight*(side*2.15-2.45),elevation:1.696-weight*(1.56+.61*lower),tail:3.89+weight*3.1,fov:43+weight*6}
}

/** 桥墩固定在测绘里程上。按区块的半开区间归属，换向或从中途发车都不会重复立柱。 */
export function tramPiers(b:Batch,track:Track,start:number,meters:number){
  const sign=runningSign(track)
  const origin=track.chainage(0)
  for(const pier of piers){
    const d=(pier.at-origin)*sign
    if(d<start || d>=start+meters)continue
    const frame=track.frame(d)
    const center=frame.local(-track.gap(d)*.5,0)
    b.at(center.x,frame.y,center.z,frame.yaw)
    const offsets=pier.columns.map(c=>sign*c.offset)
    const left=Math.min(-4.52,...offsets.map(x=>x-1.08))
    const right=Math.max(4.52,...offsets.map(x=>x+1.08))
    const span=right-left
    const cross=span>13
    const middle=(left+right)*.5
    const beam=cross?1.12:.72
    b.box(0x929996,middle,-1.364-beam*.5,0,span,beam,1.66)
    b.box(0xb9bdb8,middle,-1.391,0,span+.06,.13,1.74)
    for(const {offset,base,median} of pier.columns){
      const x=sign*offset
      const top=-1.34-beam
      const bottom=base-frame.y
      b.box(0xa6aead,x,(bottom+top)*.5,0,1.49,top-bottom,1.68)
      b.box(0x939d99,x,top-.12,0,1.93,.36,1.73)
      for(const side of [-1,1]){
        b.beam(0x9ca5a1,[x+side*.37,top-1.15,0],[x+side*1.72,top+.15,0],.58)
      }
      if(median){
        b.box(0xb2b1a6,x,bottom+.73,0,1.76,1.49,4.52)
        for(const z of [-1,1])for(let n=0;n<3;n++){
          b.box(n===1?0x343b3c:0xedba49,x,bottom+1.52+n*.17,z*.852,1.49,.163,.042)
        }
      }
    }
  }
  b.at()
}

export function avenueLamps(b:Batch,track:Track,start:number,meters:number,night:boolean){
  const sign=runningSign(track)
  for(const [at,side] of lighting.dl202.posts){
    const d=(at-track.chainage(0))*sign
    if(d<start || d>=start+meters)continue
    const section=avenueSection(track,d)
    const p=roadPoint(section,side*sign,10.367)
    b.at(p.x,p.y,p.z,section.yaw)
    b.pole(0x677577,0,.59,0,.228,1.08,b.m.metal)
    b.pole(0x8c9797,0,3.8,0,.137,7.53,b.m.metal)
    b.beam(0xb3c2c1,[0,7.53,0],[-side*sign*1.41,8.17,0],.083,b.m.metal)
    b.box(0x5d6a71,-side*sign*1.72,8.18,0,.96,.138,.37,b.m.metal)
    b.box(night?0xffefb7:0xd9e4e6,-side*sign*1.72,8.1,0,.848,.038,.291,b.m.flat)
  }
  b.at()
}

/** 连续金属扶手和分段式隔音屏由同一对护栏端点生成，弯中不留缝隙。 */
function protection(b:Batch,track:Track,d:number,side:number,soundWall:boolean,detail:boolean) {
  const x=side*5.214
  const p=track.frame(d-1).local(x-2.25,0)
  const q=track.frame(d+1).local(x-2.25,0)
  const span=p.distanceTo(q)
  const yaw=Math.atan2(p.x-q.x,p.z-q.z)
  const pitch=Math.atan2(q.y-p.y,Math.hypot(p.x-q.x,p.z-q.z))
  b.at((p.x+q.x)*.5,(p.y+q.y)*.5,(p.z+q.z)*.5,yaw,1,pitch)
  if(soundWall){
    const post=0x657675
    b.box(0xd0c7ae,0,.618,0,.132,1.052,span+.01)
    b.box(0xb6c1bd,0,2.526,0,.125,.655,span+.01)
    if(!b.m.textures.has('电车桥隔声窗')){
      const glazing=b.m.glass.clone()
      glazing.opacity=.17
      b.m.textures.set('电车桥隔声窗',glazing)
    }
    b.box(0x92afb4,0,1.668,0,.046,1.087,span+.022,b.m.textures.get('电车桥隔声窗')!)
    b.box(post,0,1.484,span*.5,.196,2.77,.115,b.m.metal)
    for(const h of [1.124,2.213,2.834])b.box(post,0,h,0,.169,.069,span+.024,b.m.metal)
    // 上沿向轨道内折，窗带两端仍能透过玻璃看见住宅。
    b.box(0xb3bdb9,-side*.19,3.126,0,.132,.735,span+.015,b.m.lit,0,0,side*.57)
    b.box(post,-side*.19,3.126,span*.5,.189,.773,.113,b.m.metal,0,0,side*.57)
    b.box(0x566564,-side*.392,3.433,0,.174,.075,span+.02,b.m.metal)
    if(detail){
      for(const y of [.36,.61,.86,2.45,2.64])b.box(0x858d82,-side*.071,y,0,.015,.022,span)
      for(let j=0;j<4;j++)b.box(0x879a93,-side*(.136+.083*j),2.9+j*.132,0,.082,.041,span)
    }
  }else{
    b.box(0x426e64,0,.706,span*.5,.093,1.198,.099,b.m.metal)
    b.box(0x659681,0,.284,0,.056,.06,span+.02)
    b.box(0x70a48e,0,1.27,0,.08,.08,span+.024,b.m.metal)
    const bars=detail?11:5
    for(let i=1;i<=bars;i++){
      b.box(0x649482,0,.77,span*(i/(bars+1)-.5),.03,.96,detail?.028:.041,b.m.metal)
    }
    if(detail)b.box(0x99b5ae,0,1.316,0,.043,.018,span+.018)
  }
}

function overhead(b:Batch,track:Track,d:number,at:number){
  const axis=track.frame(d)
  const center=axis.local(-track.gap(d)*.5,0)
  b.at(center.x,center.y,center.z,axis.yaw)
  b.pole(0x929996,0,3.234,0,.21,6.712,b.m.metal)
  b.pole(0x6a7670,0,.185,0,.315,.46)
  b.box(0xb1b5b3,0,.038,0,.57,.212,.612)
  for(const side of [-1,1]){
    b.beam(0x505c5f,[0,5.896,0],[side*2.581,5.71,0],.055,b.m.metal)
    b.beam(0x586462,[0,6.374,0],[side*2.25,5.724,0],.044)
    b.beam(0x474e51,[side*2.25,5.71,0],[side*2.25,5.25,0],.033)
    for(let i=0;i<4;i++)b.pole(0x874737,side*2.25,5.36+.07*i,0,.146,.039)
  }
  for(let n=0;n<4;n++)b.pole(n%2?0x34393a:0xe9bb37,0,.514+n*.18,0,.226,.183)
  if(at===6942 || at===7098){
    const material=b.m.surface('黑石礁行人提示',()=>paint(256,256,ctx=>{
      ctx.fillStyle='#19548a'
      ctx.fillRect(0,0,256,256)
      ctx.strokeStyle='#edf7ff'
      ctx.lineWidth=5
      ctx.strokeRect(6,6,244,244)
      text(ctx,'注意避让',128,81,55,'#ffffff')
      text(ctx,'行人',128,175,88,'#ffffff')
    }),true,true)
    for(const end of [-1,1])b.panel(material,0,2.225,end*.128,.58,.58,end<0?PI:0)
  }
}

export function independentTramway(b:Batch,track:Track,d:number,detail:boolean){
  const sign=runningSign(track)
  const s=track.chainage(d)
  for(const step of [-1,1]){
    const center=d+step,at=track.chainage(center)
    if(!detachedRails(at) || track.platform(center,3) || Math.abs(at-7362)<9)continue
    const bridge=track.environment(center)==='elevated'
    for(const side of [-1,1]){
      protection(b,track,center,side,bridge && screenSide(at)===side*sign,detail)
    }
    if(!detail)continue
    for(let j=0;j<3;j++){
      const frame=track.frame(center+(j-1)*2/3)
      frame.batch(b)
      for(const axis of [0,-4.5]){
        if(!bridge)b.box(0x897960,axis,-.095,0,2.49,.156,.232)
        for(const side of [-1,1]){
          const x=axis+side*.7175
          b.box(0x604e40,x,-.039,0,.39,.047,.142,b.m.metal)
          b.box(0x594a40,x+side*.136,-.006,0,.066,.048,.101,b.m.metal)
        }
      }
    }
  }
  // 两个行驶方向按同一组绝对里程放置中央接触网杆。
  const marker=Math.floor((s+2)/26)*26
  if(marker>s-2 && Math.abs(marker-7362)>12)overhead(b,track,d+(marker-s)*sign,marker)
}
