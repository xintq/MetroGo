import * as T from 'three'
import type { Line,Stop } from '../game/network'
import { Batch, type Materials, contact, glow, PI, smooth, paint, text } from './primitives'
import { windowGlass, beltFinish } from './car-side'
import { destination, photoMaterial } from './vehicle-photo'
import { cabGlass } from './front-glass'
import { drivingCompartment,type DriverSeat } from './cab-detail'
import { finishes } from './body-paint'
import { CarriageCrowd } from './passengers'
import { carLength, doorCenters, floorHeight } from './vehicle-layout'

const timber=0x5e2e1f
const mahogany=0x481e19
const ochre=0xc17b2f
const brass=0xe0b05a
const black=0x1a292f
const blue=0x157dc1
const body=0xdce5e6
const rubber=0x293941

function tramWheel(b:Batch,z:number,old:boolean) {
  const size=old?.332:.285
  const m=b.m
  b.box(0x26373e,0,size,z,1.96,.21,.53,m.metal)
  for(const s of [-1,1]){
    b.pole(0x343e45,s*.718,size,z,size*2,.183,m.metal,0,PI/2)
    b.pole(0xa6abad,s*.817,size,z,size*1.72,.027,m.metal,0,PI/2)
    b.pole(0x525b62,s*.839,size,z,size*1.53,.036,m.metal,0,PI/2)
    b.pole(0x202c34,s*.93,size,z,.155,.184,m.metal,0,PI/2)
    for(let i=0;i<6;i++)b.pole(0x222b32,s*.86,size+.161*Math.cos(i*PI/3),z+.161*Math.sin(i*PI/3),.059,.014,m.metal,0,PI/2)
  }
}

function collector(b:Batch,base:number,old:boolean) {
  const color=old?0x343b37:0xb12e2c
  const middle=(base+5.22)/2
  for(const s of [-1,1]){
    b.pole(0x78442a,s*.444,base+.161,0,.148,.322)
    for(let j=0;j<4;j++)b.pole(0xbb8353,s*.444,base+.074+j*.066,0,.195,.041)
    for(const dir of old?[-1,1]:[1]){
      const elbow=dir*1.337
      b.beam(color,[s*.444,base+.342,0],[s*.448,middle,elbow],.061,b.m.metal)
      b.beam(color,[s*.448,middle,elbow],[s*.345,5.165,-.04],.045,b.m.metal)
      b.beam(color,[s*.448,middle,elbow],[s*.322,5.133,-.242],.032,b.m.metal)
      b.pole(0x313a39,s*.448,middle,elbow,.092,.13,b.m.metal,0,PI/2)
    }
    b.beam(black,[s*.75,5.203,0],[s*.937,5.083,0],.035,b.m.metal)
    b.box(0x26313a,0,5.207,s*.071,1.534,.033,.039,b.m.metal)
  }
  b.box(0x3f4548,0,base+.335,0,1.27,.086,.854,b.m.metal)
}

function nose(b:Batch,line:Line,dest:Stop,leading:boolean) {
  const old=line.id==='dl201'
  const half=old?1.194:1.324
  const top=old?3.178:3.298
  const low=old?.358:.204
  const end=-carLength(line)/2
  const m=b.m
  function point(u:number,v:number) {
    const x=(1-2*u)*half
    const cap=Math.max(0,1-v/(old?.161:.207))
    const lower=Math.max(0,(v-.876)/.124)
    const radius=1-(old?.278:.228)*(1-Math.sqrt(Math.max(0,1-cap*cap)))-lower*.044
    const bend=old?Math.max(0,Math.abs(x)-.502)*.449:x*x*.247
    const pitch=old?.104*cap:.48*Math.max(0,1-v*1.714)**1.56
    return new T.Vector3(x*radius,top-(top-low)*v,end-.016+bend+pitch+lower*.066)
  }
  const geo=new T.PlaneGeometry(1,1,44,40)
  const pos=geo.getAttribute('position'),uv=geo.getAttribute('uv')
  for(let i=0;i<pos.count;i++){
    const u=uv.getX(i),v=1-uv.getY(i)
    const p=point(u,v)
    pos.setXYZ(i,p.x,p.y,p.z)
    uv.setXY(i,.5-p.x/(2*half),1-v)
  }
  geo.computeVertexNormals()
  m.extra.push(geo)
  b.shape(geo,photoMaterial(m,line,'front',leading,dest),0xffffff,0,0,0,1,1,1)
  b.shape(geo,cabGlass(m,line,dest,leading,end-.016),0xffffff,0,0,0,1,1,1)
  const seat=drivingCompartment(b,line,end,half,top,low,leading)
  // 侧壁与圆弧正脸共享边界，贴图不会跨到司机室侧窗。
  const rim:T.Vector3[]=[]
  for(let i=0;i<44;i++)rim.push(point(i/44,0))
  for(let i=0;i<40;i++)rim.push(point(1,i/40))
  for(let i=44;i>0;i--)rim.push(point(i/44,1))
  for(let i=40;i>0;i--)rim.push(point(0,i/40))
  const coords:number[]=[],triangles:number[]=[]
  rim.forEach((v,i)=>{
    const a=2*i,c=(a+2)%(rim.length*2)
    coords.push(v.x,v.y,v.z,v.x,v.y,end+.849)
    triangles.push(a,c,a+1,a+1,c,c+1)
  })
  const shell=new T.BufferGeometry()
  shell.setAttribute('position',new T.Float32BufferAttribute(coords,3))
  shell.setIndex(triangles)
  shell.computeVertexNormals()
  m.extra.push(shell)
  b.shape(shell,m.metal,old?timber:body,0,0,0,1,1,1)
  b.box(old?mahogany:0x455b67,0,1.62,end+.842,half*1.94,old?2.45:2.616,.113)
  b.box(old?ochre:0x9aaab0,0,1.877,end+.92,half*1.927,1.879,.074)
  b.box(0x172b32,0,2.038,end+.974,half*1.40,.835,.062)
  for(const s of [-1,1]){
    b.box(0x101a24,s*half,.5*(top+1.48),end+.638,.063,old?1.045:1.337,.411)
    b.box(0x28414d,s*(half+.036),.5*(top+1.48),end+.642,.029,old?.952:1.224,.348,m.metal)
    b.beam(black,[s*half,2.567,end+.636],[s*(half+.241),2.64,end+.401],.043)
    b.soft(black,s*(half+.249),2.492,end+.37,.09,.283,.159)
    b.soft(0x9eabb0,s*(half+.249),2.492,end+.443,.063,.243,.027,m.metal)
  }
  const lamp=(u:number,v:number,size:number,color:number)=>{
    const pt=point(u,v)
    b.shape(m.lens,m.metal,0x414844,pt.x,pt.y,pt.z-.033,size,.076,size,PI/2)
    b.shape(m.lens,m.metal,0xd0d5cf,pt.x,pt.y,pt.z-.076,size*.87,.035,size*.87,PI/2)
    b.shape(m.lens,m.flat,color,pt.x,pt.y,pt.z-.101,size*.72,.024,size*.72,PI/2)
    b.panel(glow(m),pt.x,pt.y,pt.z-.13,size*2.7,size*2.7,PI,0,color)
  }
  if(old){
    if(leading)lamp(.425,.749,.244,0xffefb5)
    else lamp(.767,.828,.104,0xff4a37)
    b.soft(0x393e3c,0,.34,end-.049,1.522,.154,.143,m.metal)
    for(let i=-5;i<=5;i++)b.box(0x353a36,.142*i,.25,end-.029,.038,.202,.084,m.metal)
  }else{
    for(const u of [.113,.887])lamp(u,leading?.824:.659,.14,leading?0xfffce1:0xef3922)
    b.soft(0x253339,0,.322,end-.03,.537,.184,.302,m.metal)
    b.box(0x939da2,0,.343,end-.171,.37,.09,.058,m.metal)
  }
  return seat
}

/** 老电车窗框实拍的上下两排玻璃分别镂空，以车内的座椅、乘客和车外光照替代原片玻璃。 */
function woodenFrame(b:Batch,side:number,z:number,cy:number,width:number,h:number,door:boolean) {
  const m=b.m
  const profile=door?'dl201-door':'dl201-window'
  const timberPhoto=m.surface(profile,()=>m.image('/world/fleet-hd/'+profile+'.webp'))
  const skin=timberPhoto as T.MeshLambertMaterial
  skin.side=T.DoubleSide
  skin.map!.anisotropy=16
  const face=new T.Shape()
  face.moveTo(-width/2,-h/2)
  face.lineTo(width/2,-h/2)
  face.lineTo(width/2,h/2)
  face.lineTo(-width/2,h/2)
  face.closePath()
  const holes=door?[[.096,.08,.681,.188],[.096,.218,.68,.442]]:[
    [.03,.108,.213,.295],[.016,.378,.202,.813],[.279,.11,.461,.297],[.266,.378,.449,.816],
    [.525,.112,.705,.297],[.512,.38,.693,.816],[.77,.117,.95,.309],[.769,.385,.949,.818],
  ]
  const x=door?1.205:1.193
  const angle=side*PI/2
  for(const [u,v,r,t] of holes){
    const l=(u-.5)*width,right=(r-.5)*width
    const lo=(.5-t)*h,hi=(.5-v)*h
    const cut=new T.Path()
    cut.moveTo(l,lo)
    cut.lineTo(l,hi)
    cut.lineTo(right,hi)
    cut.lineTo(right,lo)
    cut.closePath()
    face.holes.push(cut)
    const at=z-side*(l+right)*.5
    const y=cy+(lo+hi)*.5
    b.panel(windowGlass(m),side*(x-.027),y,at,right-l,hi-lo,angle)
    for(const border of [-1,1]){
      b.box(timber,side*(x-.036),y,at+border*((right-l)*.5+.014),.066,hi-lo+.05,.028,m.metal)
      b.box(ochre,side*(x-.036),y+border*((hi-lo)*.5+.011),at,.064,.023,right-l,m.metal)
    }
  }
  const mesh=new T.ShapeGeometry(face)
  const uv=mesh.getAttribute('uv'),pos=mesh.getAttribute('position')
  for(let i=0;i<pos.count;i++)uv.setXY(i,pos.getX(i)/width+.5,pos.getY(i)/h+.5)
  m.extra.push(mesh)
  b.shape(mesh,skin,0xffffff,x*side,cy,z,1,1,1,0,angle)
  if(door){
    const sign=m.surface('老车上车牌',()=>paint(128,128,c=>{
      c.fillStyle='#efe1b3'
      c.beginPath()
      c.arc(64,64,62,0,Math.PI*2)
      c.fill()
      text(c,'上',64,67,86,'#ab4327')
    }),true)
    ;(sign as T.MeshBasicMaterial).alphaTest=.42
    b.panel(sign,side*(x+.004),cy+.176*h,z+.112*side*width,.183,.183,angle)
    b.pole(brass,side*(x+.045),cy-.263,z-side*.387,.026,1.116,m.metal)
  }
}

function vintageWall(b:Batch,side:number) {
  const m=b.m
  const x=side*1.141
  b.box(mahogany,x,1.003,0,.098,.927,6.661,m.metal)
  b.box(timber,x,2.833,0,.098,.263,6.66,m.metal)
  for(const s of [-1,1]){
    woodenFrame(b,side,s*1.661,2.092,3.323,1.251,false)
    b.box(mahogany,x,1.688,4.745*s,.107,2.424,.64,m.metal)
    b.box(0x3e5559,side*1.201,2.219,4.754*s,.049,.903,.52,m.metal)
  }
  for(const y of [.602,1.395,2.759,2.851]){
    b.box(0xffffff,side*1.203,y,0,.014,y===1.395?.071:.034,6.657,beltFinish(m,y===1.395?ochre:brass))
  }
  for(let i=-7;i<=7;i++){
    b.box(0x572a18,side*1.198,.993,i*.432,.006,.681,.019)
    b.pole(0xcd9057,side*1.205,.703,i*.432,.019,.018,m.metal,0,PI/2)
  }
  const fleet=m.surface('老式电车侧面车号',()=>paint(640,122,c=>{
    text(c,'7 - 2278',320,67,98,'#ffdea2','center',606,670)
  }),true) as T.MeshBasicMaterial
  fleet.alphaTest=.42
  b.panel(fleet,side*1.21,.999,0,1.063,.207,side*PI/2)
}

function modernPanel(b:Batch,side:number,from:number,to:number){
  const n=Math.max(1,Math.ceil((to-from)/2.19))
  const length=(to-from)/n
  const m=b.m
  const x=side*1.268
  const accent=finishes.dl202
  for(let i=0;i<n;i++){
    const z=from+length*(i+.5)
    b.box(body,x,.898,z,.111,1.046,length,m.metal)
    b.box(body,x,2.759,z,.105,.341,length,m.metal)
    b.box(blue,side*1.271,.413,z,.124,.297,length,m.metal)
    for(const band of [accent.header!,accent.waist!]){
      b.box(0xffffff,side*1.335,band.y,z,.023,band.height,length,beltFinish(m,band.color))
    }
    if(length<.592){
      b.box(black,x,2,z,.111,1.189,length)
      continue
    }
    for(const s of [-1,1]){
      b.box(black,x,2.004,z+s*(length*.5-.056),.127,1.212,.113,m.metal)
      b.box(black,x,2.004+s*.571,z,.128,.077,length)
      b.box(0x707e87,side*1.239,2.007+s*.502,z,.077,.037,length-.158,m.metal)
    }
    b.panel(windowGlass(m),side*1.306,2,z,length-.18,1.117,side*PI/2)
    b.box(black,x,2.336,z,.092,.043,length)
    b.box(0x4c6168,side*1.297,2.433,z,.059,.206,.038)
  }
}

function lowFloorDoor(b:Batch,side:number,z:number,half:number){
  const x=1.301*side
  const mid=z+.345*half
  b.box(black,x,.863,mid,.096,1.032,.682,b.m.metal)
  b.box(black,x,2.477,mid,.096,.295,.682,b.m.metal)
  b.box(0xdfebe6,side*1.353,.785,mid,.017,.693,.612,b.m.metal)
  for(const s of [-1,1]){
    b.box(rubber,x,1.854,mid+.301*s,.101,1.225,.083)
    b.box(0xb7c2cf,side*1.31,1.781,mid+.296*s,.099,1.209,.018,b.m.metal)
  }
  b.panel(windowGlass(b.m),side*1.31,1.833,mid,.551,1.115,side*PI/2)
  b.box(0xf6c346,side*1.351,1.277,mid,.02,.055,.625)
  b.box(0x6a7985,x,.39,mid,.132,.102,.682,b.m.metal)
}

function interior(b:Batch,line:Line,dest:Stop,car:number,span:number,old:boolean) {
  const m=b.m
  const floor=floorHeight(line)
  const start=-span*.5+(car===0?.85:.22)
  const end=span*.5+(car===line.cars-1?-.85:-.22)
  const mid=(start+end)*.5
  const len=end-start
  const x=old?1.034:1.165
  const material=old?0xceb78f:0xedefec
  const corners=doorCenters(line,car)
  b.box(old?0x83624a:0x657f8b,0,floor-.026,mid,x*2+.145,.051,len,m.lit)
  if(old)for(let i=-8;i<=8;i++)b.box(0x493729,i*.121,floor+.002,mid,.008,.003,len)
  b.box(material,0,2.817,mid,x*2+.104,.068,len)
  for(const s of [-1,1]){
    const seat=old?0x45736a:0x428dab
    const section=old?6.24:!corners.length?len-.53:2.773
    const z=old||!corners.length?0:(corners[0]+corners[1])*.5
    b.box(old?timber:0xa8bec5,s*(x-.063),floor+.194,z,.236,.38,section)
    b.soft(seat,s*(x-.172),floor+.438,z,.477,.108,section,m.metal)
    b.soft(seat,s*x,floor+.68,z,.108,.444,section,m.metal,0,0,-s*.079)
    b.box(0xffffef,s*.581,2.757,mid,.117,.039,len-.261,m.flat)
    const raised=old?.174:0
    b.beam(old?brass:0xccdbdb,[s*.476,2.528+raised,start+.08],[s*.476,2.528+raised,end-.08],.042,m.metal)
    for(let at=start+.57;at<end-.26;at+=.666){
      if(corners.some(k=>Math.abs(k-at)<.7))continue
      b.box(old?0x8c6034:0x7d8f8a,s*.476,2.463+raised,at,.039,.127,.04)
      for(const q of [-1,1])b.beam(old?brass:0xefd44c,[s*.476,2.41+raised,at],[s*.476,2.285+raised,at+q*.087],.023)
      b.box(old?brass:0xefd44c,s*.476,2.287+raised,at,.027,.02,.179)
    }
    for(const door of corners){
      for(const sign of [-1,1]) {
        const pivot=door+sign*(old?.597:.735)
        b.pole(old?brass:0xb8cece,s*(x-.287),floor+1.062,pivot,.04,2.123,m.metal)
        b.box(old?timber:0x3b4e56,s*(x+.072),1.534,pivot,.092,2.191,.046,m.metal)
      }
      b.box(material,s*x,2.687,door,.178,.204,1.489)
      b.box(black,s*(x-.108),2.682,door,.051,.172,1.285)
      b.panel(destination(m,dest,line),s*(x-.14),2.682,door,1.21,.136,-s*PI/2)
      b.box(0xedc446,s*(x-.02),floor+.012,door,.136,.028,1.324)
    }
  }
  for(const dir of [-1,1]){
    if((dir<0 && car===0) || (dir>0 && car===line.cars-1))continue
    for(const s of [-1,1]){
      b.box(material,s*1.006,1.584,dir*(span*.5-.354),.467,2.368,.169)
      b.pole(0xd2d8d5,s*.839,1.58,dir*(span*.5-.482),.041,2.241,m.metal)
    }
  }
}

export class TramCar {
  group=new T.Group()
  crowd?:CarriageCrowd
  seat?:DriverSeat
  private shutters:{side:number;sign:number;leaf:T.Group}[]=[]
  private old:boolean
  constructor(m:Materials,line:Line,dest:Stop,index:number,opposing:boolean){
    const old=this.old=line.id==='dl201'
    const span=carLength(line)
    const first=index===0,last=index===line.cars-1
    const width=old?2.362:2.618
    const trim=(first?.806:0)+(last?.806:0)
    const mid=((first?.806:0)-(last?.806:0))*.5
    const length=span-trim-.455
    const b=new Batch(m)
    const floor=floorHeight(line)
    this.group.name=old?'大连 201 · 木窗单节电车':'大连 202 · 低地板铰接单元'
    b.panel(contact(m,true),0,.031,0,width+.91,span+.16,0,-PI/2)
    b.box(old?0x393839:0x364650,0,floor-.168,mid,width-.288,.266,length+.244,m.metal)
    b.soft(old?0x966530:0xc2ced3,0,old?2.986:2.959,mid,width,.255,length+.116,m.metal)
    b.soft(old?0xc2a57a:0xced5d7,0,old?3.125:3.106,mid,width-.246,.181,length+.12)
    if(old){
      for(const s of [-1,1]){
        for(const z of [-.633,.633])tramWheel(b,s*3.071+z,true)
        b.box(black,0,.463,s*3.071,2.062,.172,2.157)
        b.box(0x827a61,0,3.252,s*2.7,1.065,.219,1.726)
        for(let i=0;i<11;i++)b.box(0x504d40,0,3.366,s*2.7+(i-5)*.136,.915,.013,.067)
      }
      collector(b,3.218,true)
    }else{
      const center=first?-.495:last?.495:0
      for(const dir of [-1,1])tramWheel(b,center+dir*.936,false)
      if(first)collector(b,3.197,false)
      else{
        b.soft(0x99a6aa,0,3.252,0,1.784,.297,3.141)
        for(let i=0;i<14;i++)b.box(0x6a7377,0,3.406,(i-6.5)*.189,1.348,.03,.105)
      }
    }
    for(const s of [-1,1]){
      if((s===-1 && first) || (s===1 && last)){
        b.at(0,0,0,s===1?PI:0)
        const seat=nose(b,line,dest,s===-1)
        if(s===-1)this.seat=seat
        b.at()
      }
      const openings=doorCenters(line,index)
      let start=-span*.5+(first?.839:.277)
      if(old)vintageWall(b,s)
      for(const door of openings){
        if(!old){
          modernPanel(b,s,start,door-.704)
          b.box(body,s*1.27,2.766,door,.099,.311,1.444,m.metal)
          start=door+.704
        }
        for(const sign of old?[Math.sign(door)]:[-1,1]){
          const panel=new Batch(m)
          if(old){
            woodenFrame(panel,s,door,1.609,1.103,2.369,true)
            b.box(timber,s*1.144,2.875,door,.119,.205,1.12)
            b.box(0x6b6660,s*1.219,.59,door,.217,.138,1.127,m.metal)
            b.box(0xdfb865,s*1.284,.44,door,.186,.073,1.088,m.metal)
          }else lowFloorDoor(panel,s,door,sign)
          const leaf=new T.Group()
          panel.finish(leaf)
          this.group.add(leaf)
          if(!opposing)this.shutters.push({side:s,sign,leaf})
        }
      }
      if(!old)modernPanel(b,s,start,span*.5-(last?.839:.277))
    }
    interior(b,line,dest,index,span,old)
    if(index===0 && !opposing)this.crowd=new CarriageCrowd(m,this.group,line)
    b.finish(this.group)
  }
  update(door:number,right:boolean){
    for(const {side,sign,leaf} of this.shutters){
      const amount=(side>0)===right?smooth(door):0
      leaf.position.x=side*smooth(amount/.133)*(this.old?.137:.151)
      leaf.position.z=sign*(this.old?1.121:.696)*smooth((amount-.128)/.872)
    }
  }
}
