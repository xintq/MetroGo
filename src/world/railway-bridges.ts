import * as T from 'three'
import {Batch,type Materials} from './primitives'
import {RailFrame} from './track'
import {RailSweep} from './tram-rails'
import {drawTurnout,type Turnout} from './turnouts'

export interface CrossingRail {
  name:string
  ways:number[]
  at:number[]
  style:'beam'|'rail'|'metro'|'highspeed'|'river'|'shared'
  gap:number
  lower?:boolean
  platform?:[number,number]
  /** 按厘米记录 X、轨顶高程和 Z。 */
  points:number[][]
  /** 截面序号和一至两组柱脚的横距及地面高程，单位厘米。 */
  piers:number[][]
  ends:string[]
  turnout?:Turnout
}

export function crossingFrames(rail:CrossingRail){
  const points=rail.points
  return points.map(([x,y,z],i)=>{
    const a=points[Math.max(0,i-1)],b=points[Math.min(points.length-1,i+1)]
    const yaw=Math.atan2(a[0]-b[0],a[2]-b[2])
    const pitch=Math.atan2(b[1]-a[1],Math.hypot(a[0]-b[0],a[2]-b[2]))
    return new RailFrame(x*.01,z*.01,yaw,y*.01,pitch)
  })
}

export function crossingDepth(style:CrossingRail['style']){
  if(style==='beam')return 1.49
  if(style==='river')return 2.85
  if(style==='highspeed')return 2.36
  return 1.96
}

/** 上跨支线与本线共用截面生成器，并把两股道的墩柱合为同一组。 */
function pier(b:Batch,rail:CrossingRail,f:RailFrame,columns:number[]){
  const mono=rail.style==='beam'
  const river=rail.style==='river' || rail.style==='shared'
  const top=-crossingDepth(rail.style)
  const height=river?1.64:mono?.94:1.04
  const diameter=river?2.89:mono?1.58:1.96
  const half=rail.gap*.5+(mono?1.09:1.68)
  const left=Math.min(-half,columns[0]*.01-diameter*.65)
  const right=Math.max(half,columns[columns.length-2]*.01+diameter*.65)
  const width=right-left
  b.at(f.x,f.y,f.z,f.yaw)
  b.box(0x9ca9a8,(left+right)*.5,top-height*.5+.036,0,width,height,river?2.34:1.72)
  b.box(0xc0c7c3,(left+right)*.5,top-.048,0,width+.07,.175,river?2.43:1.8)
  for(let i=0;i<columns.length;i+=2){
    const x=columns[i]*.01,base=columns[i+1]*.01-f.y,head=top-height+.062
    if(rail.ways[0]===404548103){
      // 铁山站出发实拍可见矩形混凝土墩和向外展开的墩帽。
      b.box(0xb7b9b4,x,(base+head)*.5,0,1.56,head-base,1.47)
      b.box(0x999e9c,x,head-.21,0,1.95,.49,1.65)
    }else{
      b.pole(0xacb4ae,x,(base+head)*.5,0,diameter,head-base)
      b.pole(0x939d9a,x,head-.17,0,diameter+.28,.481)
    }
    if(river){
      b.pole(0x9ba5a2,x,base+2.17,0,diameter+1.6,4.52)
      b.box(0x939e9b,x,head-.38,0,diameter+1.15,.88,diameter+.16)
    }
  }
}

/** 唐家沱两股车场线并排入洞。按高程网格从洞门向山体内延伸明洞，封住坡面露空的一侧。 */
function depotPortal(sweep:RailSweep,b:Batch,f:RailFrame,half:number){
  const end=f.local(0,0,-53)
  const roof=[f,new RailFrame(end.x,end.z,f.yaw,end.y,f.pitch)]
  sweep.strip(roof,0,2*half+2.42,7.36,6.39,0xaab2af,true)
  sweep.strip(roof,0,2*half+1.6,7.67,7.31,0x697f42)
  for(const sign of [-1,1]){
    sweep.strip(roof,sign*(half+.52),1.08,6.48,-9.6,0x979d99,true)
    sweep.strip(roof,sign*(half+.96),.25,7.59,7.23,0xd4d3c9)
    b.box(0xcfd2c8,sign*(half+.5),-.86,.26,1.34,16.3,1.08)
    b.box(0x485453,sign*(half*.5),2.71,-4.32,half,7.45,.42)
    b.box(0x273136,sign*(half*.5),2.76,-4.05,half-.16,6.94,.18)
    for(let i=0;i<7;i++)b.box(i%2?0x363633:0xf9bc45,sign*(half+.27),.22+i*.332,.84,.42,.332,.095)
  }
  b.box(0x939c9c,0,2.77,-2.16,.5,7.35,5.2)
  b.box(0x9ca5a5,0,-4.92,-2,2*half+1.65,8.48,4.7)
  b.box(0xcdcec5,0,6.84,.39,2*half+2.69,1.29,1.29)
  b.box(0x707e7d,0,7.58,.42,2*half+2.85,.29,1.39)
}

function slab(sweep:RailSweep,b:Batch,rail:CrossingRail,frames:RailFrame[],low:boolean){
  const {style,gap}=rail
  const mono=style==='beam' || style==='river'
  const height=crossingDepth(style)
  const half=gap*.5+(mono?1.1:2.33)
  const deckWidth=half*2
  const express=style==='highspeed'
  const tracks=gap?[-gap*.5,gap*.5]:[0]
  if(style!=='beam'){
    const fill=express?0xc2c3b9:0xb7bfbb
    const base=mono?-1.42:-.285
    sweep.strip(frames,0,deckWidth,base,base-.335,fill,true)
    sweep.strip(frames,0,deckWidth*.74,base-.312,-height+.156,0x939e9d,true)
    sweep.strip(frames,0,deckWidth*.789,-height+.172,-height,0x808e91,true)
    const spans=rail.platform?[frames.slice(0,rail.platform[0]+1),frames.slice(rail.platform[1])]:[frames]
    for(const span of spans)for(const sign of [-1,1]){
      const x=sign*(half-.13)
      sweep.strip(span,x,.231,base+.43,base-.574,0xc3cbc7,true)
      sweep.strip(span,x,.247,base+.52,base+.41,0x849ca1,true)
      for(const h of [.72,1.3])sweep.strip(span,x,.061,base+h,base+h-.055,0x5d7883,true)
    }
    for(let i=0;i<frames.length;i+=low?2:1){
      if(rail.platform && i>=rail.platform[0] && i<=rail.platform[1])continue
      frames[i].batch(b)
      for(const sign of [-1,1])b.box(0x617982,sign*(half-.13),base+.91,0,.071,.822,.073)
    }
  }
  for(const x of tracks){
    if(mono){
      sweep.strip(frames,x,.849,0,-1.486,0xc1c4ba,true)
      for(const sign of [-1,1]){
        sweep.strip(frames,x+sign*.435,.044,-.561,-.69,0x55646b,true)
        sweep.strip(frames,x+sign*.457,.047,-.712,-.761,0xa2824a,true)
      }
      continue
    }
    sweep.strip(frames,x,3.54,-.174,-.315,express?0x9da7a4:0x817d76)
    for(const sign of [-1,1]){
      sweep.strip(frames,x+sign*.7175,.082,0,-.183,0x775f4d)
      sweep.strip(frames,x+sign*.7175,.084,.013,-.012,0xcdd4d2)
    }
    if(style!=='shared'){
      sweep.strip(frames,x,.038,5.66,5.622,0x49585d,true)
      if(rail.turnout)sweep.strip(frames,x,.049,5.092,5.048,0x444746,true)
    }
  }
  for(let i=0;i<frames.length;i+=1){
    const f=frames[i]
    if(rail.platform && i>=rail.platform[0] && i<=rail.platform[1])continue
    if(style==='shared'){
      // 曾家岩公路层下设轨道层，两侧以连续桁架和横梁相接。
      const x=half+.43
      if(i+1<frames.length)sweep.strip([f,frames[i+1]],0,2*x+1.8,7.645,7.16,0x889da6,true)
      if(i%4!==0)continue
      const next=frames[Math.min(i+4,frames.length-1)]
      b.at(f.x,f.y,f.z,f.yaw)
      b.box(0x647f8d,0,6.98,0,x*2+.43,.56,.58)
      for(const sign of [-1,1]){
        b.box(0x78949f,sign*x,2.77,0,.574,8.85,.629)
        const a=f.local(sign*x,-1.429),c=next.local(sign*x,7.12)
        b.at()
        b.beam(0x78939e,a.toArray(),c.toArray(),.547)
        b.at(f.x,f.y,f.z,f.yaw)
      }
    }else if(!mono && i%10===4){
      const offset=half-.43
      b.at(f.x,f.y,f.z,f.yaw)
      for(const side of [-1,1]){
        b.box(0x647479,side*offset,3.05,0,.143,6.497,.183)
        b.box(0x919999,side*offset,.26,0,.42,.81,.397)
        b.beam(0x7d8c8d,[side*offset,4.32,0],[side*(offset-1.74),5.87,0],.065)
      }
      b.box(0x637780,0,5.971,0,offset*2+.24,.127,.121)
      for(const x of tracks)b.pole(0x465854,x,5.778,0,.084,.401)
    }
  }
  for(const [index,...columns] of rail.piers)pier(b,rail,frames[index],columns)
  for(const [side,index] of [0,frames.length-1].entries()){
    const f=frames[index]
    const end=rail.ends[side]
    b.at(f.x,f.y,f.z,f.yaw)
    if(end==='bank'){
      b.box(0x9da5a2,0,-3.15,0,deckWidth+.43,5.6,3.82)
      for(const sign of [-1,1]){
        b.box(0xaab3b0,sign*half,-1.84,(side?-1:1)*1.8,.47,4.83,6.03)
      }
    }
    if(end==='tunnel' && rail.ways[0]===1085235065)depotPortal(sweep,b,f,half)
    else if(end==='tunnel'){
      const direction=side?-1:1
      b.box(0x9da6a5,0,6.37,direction*3.1,deckWidth+2.8,.94,7.26)
      b.box(0x24333c,0,2.44,direction*6.46,deckWidth+.52,7.01,.31)
      for(const sign of [-1,1])b.box(0x97a4a7,sign*(half+.64),1.91,direction*3.14,1.16,8.28,7.34)
    }
  }
  b.at()
}

export function buildCrossingRails(group:T.Group,m:Materials,entries:CrossingRail[],low:boolean){
  let surface=m.textures.get('connecting-rail')
  if(!surface){
    surface=new T.MeshLambertMaterial({vertexColors:true})
    m.textures.set('connecting-rail',surface)
  }
  for(const rail of entries){
    const sweep=new RailSweep(),b=new Batch(m)
    const frames=crossingFrames(rail)
    slab(sweep,b,rail,frames,low)
    const deck=new T.Mesh(sweep.geometry(),surface)
    deck.name=rail.name
    deck.userData.railBridge=rail.ways
    deck.receiveShadow=true
    deck.castShadow=!low
    group.add(deck)
    b.finish(group,!low,true)
    if(rail.turnout){
      // 道岔的尖轨、枕木和承轨板使用专用材质。桥身和其他地块仍接受地表净空裁切。
      const link=new T.Group()
      link.name=rail.name+'接轨段'
      const rails=new RailSweep(),parts=new Batch(m)
      const mouth=rail.ends[0]==='switch'?frames[0]:frames.at(-1)!
      drawTurnout(rails,parts,rail.turnout,rail.style==='beam',mouth,rail.gap)
      parts.finish(link,!low,true)
      for(const key of ['turnout-base','turnout-rail']){
        if(m.textures.has(key))continue
        const material=new T.MeshLambertMaterial({vertexColors:key==='turnout-rail',side:T.DoubleSide})
        material.userData.railTurnout=true
        m.textures.set(key,material)
      }
      for(const mesh of link.children)if(mesh instanceof T.InstancedMesh)mesh.material=m.textures.get('turnout-base')!
      const points=new T.Mesh(rails.geometry(),m.textures.get('turnout-rail')!)
      points.userData.turnout=rail.ways[0]
      points.receiveShadow=true
      points.castShadow=!low
      link.add(points)
      group.add(link)
    }
  }
}
