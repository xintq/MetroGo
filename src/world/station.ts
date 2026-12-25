import * as T from 'three'
import { cities, shortName, type Stop } from '../game/network'
import type { Train } from '../game/train'
import { Batch, contact, type Materials, paint, text, PI, randomSeed, release, smooth } from './primitives'
import { signalAt, concreteApron, liningWidth } from './infrastructure'
import { billboard, tactile, tiles } from './textures'
import { lineSymbol, operatorName } from '../game/operators'
import { LIZIBA_SPAN, PLATFORM_EDGE, PLATFORM_HEIGHT as H, type Track, TRACK_GAP } from './track'
import { PlatformCrowd } from './passengers'
import { doorCenters } from './vehicle-layout'
import { liziba } from './monorail'
import { tramStop } from './tram-way'
import { enclosedHall } from './enclosed-hall'
import { islandWidth,jinaoshanStation,liujiaStation,liujiaBetween } from './paired-track'
import { liujiaHall } from './liujiaping'


function stationSign(m:Materials,track:Track,s:Stop) {
  const {line}=track
  return m.surface('sign'+s.index,()=>paint(1024,322,c=>{
    c.fillStyle='#f9fcff'
    c.fillRect(0,0,1024,322)
    c.fillStyle=line.color
    c.fillRect(0,264,1024,58)
    c.beginPath()
    c.arc(143,132,90,0,PI*2)
    c.fill()
    const ink=['#FCD600','#EB81B9'].includes(line.color)?'#182640':'#fff'
    text(c,lineSymbol(line),143,139,112,ink,'center',144)
    text(c,shortName(s.name),607,104,121,'#102233','center',663,800)
    text(c,s.en,607,211,45,'#293d53','center',663,600)
    text(c,operatorName(line),46,294,32,ink,'left',300)
    const en={dl:'Dalian Metro',sy:'Shenyang Metro',qd:'Qingdao Metro',cq:'Chongqing Rail Transit'}[line.city]
    text(c,en,976,295,31,ink,'right')
  }),true)
}

function directionSign(m:Materials,track:Track) {
  const end=track.stops.at(-1)!
  const loop=track.line.loop && track.stops[0].name===end.name
  const title=loop?(end.index>0?'内环方向':'外环方向'):'往 '+end.name
  return m.surface('direction',()=>paint(1024,198,c=>{
    c.fillStyle='#102236'
    c.fillRect(0,0,1024,198)
    c.fillStyle=track.line.color
    c.fillRect(0,0,26,198)
    text(c,'↑',116,96,134,'#fff')
    text(c,title,207,93,76,'#fff','left',552)
    text(c,'出口',812,91,67,'#ffe260','left')
    text(c,'Exit',879,154,31,'#ffe260')
  }),true)
}

function passengerDisplay(m:Materials,track:Track) {
  const end=track.stops.at(-1)!
  const loop=track.line.loop && track.stops[0].name===end.name
  const title=loop?(end.index>0?'内环 · 经天星桥':'外环 · 经凤鸣山'):'开往 '+end.name
  return m.surface('platformLed',()=>paint(768,192,c=>{
    c.fillStyle='#0c1520'
    c.fillRect(0,0,768,192)
    text(c,track.line.name,32,52,49,'#ffb34e','left',288)
    text(c,title,740,52,50,'#52ffae','right',428)
    text(c,'请站在黄线外候车',37,141,52,'#ffa54e','left')
    for(let i=0;i<192;i+=4) {
      c.fillStyle='#00000044'
      c.fillRect(0,i,768,1)
    }
  }),true)
}

function bench(b:Batch,x:number,z:number,side:number) {
  for (const k of [-1,1]) {
    b.box(0x89969f,x,H+.22,z+k*.84,.081,.44,.078)
    b.box(0x72828c,x+side*.202,H+.62,z+k*.84,.055,.87,.047,b.m.metal)
  }
  for(const k of [-1,0,1]){
    b.soft(0x5da2b6,x,H+.477,z+k*.61,.538,.115,.571,b.m.metal)
    b.soft(0x5f9eb2,x+side*.216,H+.774,z+k*.61,.093,.535,.571,b.m.metal,0,0,-.091*side)
  }
}

/** 侧站台以横梁和斜撑承托外挑部分，桥端留出列车和站台门的横向净空。 */
function platformFrame(b:Batch,center:number,width:number,mid:number,len:number,side:number,island:boolean){
  const count=Math.ceil(len/7.8)
  const extent=width*.5
  for(const sign of [-1,1]){
    const z=mid+sign*(len*.5-.17)
    for(let i=0;i<5;i++){
      const x=center+(i/4-.5)*(width-.49)
      b.box(0x647987,x,H+.602,z,.073,1.204,.073)
      b.box(0x455b67,x,H+.065,z,.145,.16,.134)
    }
    for(const dy of [.4,.8,1.2])b.box(0x8197a3,center,H+dy,z,width-.36,.062,.063)
    b.box(0xedbc4b,center,H+1.23,z,width-.24,.038,.077)
    b.box(0x819299,center,-.642,z,width,.26,.31)
  }
  const inner=center-side*(extent+.36)
  const outer=center+side*(extent-.48)
  b.box(0x929e9f,outer,-.8,mid,.63,.54,len-.07)
  b.box(0x758588,outer,-1.056,mid,.77,.1,len-.05)
  for(let i=0;i<=count;i++){
    const z=mid+(i/count-.5)*(len-.87)
    b.box(0x9ea9aa,center-side*.47,-.84,z,width+.8,.65,.66)
    if(island)continue
    // 靠轨道的一端咬住箱梁，向站台外缘渐薄。
    b.beam(0x88999d,[inner,-1.584,z],[outer,-.839,z],.508)
    b.box(0xb1bcba,inner,-1.26,z,1.06,1.04,.739)
  }
}

function platform(b:Batch,track:Track,stop:Stop,side:number,origin:number,primary:boolean,seed:number){
  const m=b.m
  const edge=origin+side*PLATFORM_EDGE
  const transfer=liujiaStation(track.line.id,stop.at)
  const island=!stop.right || transfer
  const twin=transfer || track.line.id==='cq18' && stop.at===jinaoshanStation
  const width=transfer?liujiaBetween-2*PLATFORM_EDGE:twin?islandWidth:island?track.gap(stop.distance)-PLATFORM_EDGE*2:6.8
  const center=edge+width*.5*side
  const outside=edge+(width-.18)*side
  const col=edge+(island ? width/2 : 3.14)*side
  const end=track.trainLength+(twin?13.4:11)
  const start=twin?-13.4:-18
  const mid=(start+end)/2
  const len=end-start
  const tunnel=stop.type==='tunnel'
  const inBuilding=track.line.id==='cq2' && stop.name==='李子坝'
  const r=randomSeed(seed)
  const tint=track.line.color
  concreteApron(b,center,H*.5-.29,mid,width,H+.53,len)
  if(!tunnel && track.environment(stop.distance-track.trainLength*.5)==='elevated'){
    platformFrame(b,center,width,mid,len,side,island)
  }
  if(twin && !transfer){
    // 双岛站中间是预留股道空间，仅外侧正线营业。内缘设固定护栏。
    for(let z=start+.12;z<end;z+=2.61)b.box(0x667984,outside,H+.69,z,.1,1.39,.104)
    for(const dy of [.14,.7,1.34])b.box(0x748e9c,outside,H+dy,mid,.096,.071,len)
    b.box(0xa6c8cf,outside,H+.71,mid,.066,1.21,len,m.glass)
    b.box(0x909a9f,outside,-.84,mid,.54,.87,len)
  }
  b.box(0xc5c8c4,center,H-.056,mid,width,.106,len)
  b.box(0x272d36,edge-side*.015,H-.38,mid,.037,.13,len)
  for(let z=start;z<end;z+=width){
    const l=Math.min(end-z,width)
    b.panel(tiles(m),center,H,z+l/2,width,l,0,-PI/2)
  }
  for(const p of (island?[1,-1]:[1])) {
    const sign=side*p
    const px=p===1 ? edge : edge+width*side
    b.box(0xd0ccc1,px+sign*.16,H+.015,mid,.31,.05,len)
    b.box(0x545e62,px+sign*.48,H+.021,mid,.07,.029,len)
    b.box(0xffc81c,px+sign*.59,H+.023,mid,.109,.029,len,m.flat)
    for(let z=start;z<end;z+=3.2) {
      const l=Math.min(end-z,3.2)
      b.panel(tactile(m),px+sign*.929,H+.036,z+l*.5,.442,l,0,-PI/2)
    }
    for(let z=start+1;z<end;z+=4) b.box(0x384657,px+.16*sign,H+.044,z,.312,.014,.017)
  }
  if(inBuilding){
    // 楼外是露天站台。用低栏杆和连续边梁连接站楼，立柱和悬吊标牌只在楼内设置。
    const midpoint=track.trainLength*.5
    for(const entry of [false,true]){
      const near=entry?midpoint+LIZIBA_SPAN.length*.5:start
      const far=entry?end:midpoint-LIZIBA_SPAN.length*.5
      const length=far-near
      const z=(near+far)*.5
      b.box(0xcabda3,outside,.29,z,.44,1.66,length)
      b.box(0x668278,outside,.748,z,.473,.312,length)
      b.box(0xa6c5cc,outside,H+.531,z,.047,1.06,length,m.glass)
      b.box(0x74928d,outside,H+1.106,z,.085,.081,length,m.metal)
      const count=Math.ceil(length/2.63)
      for(let i=0;i<=count;i++)b.box(0x77938b,outside,H+.53,near+i*length/count,.084,1.107,.086)
    }
  }else if(!tunnel && !stop.enclosedHall){
    const roofCenter=center+side*.22
    const roofWidth=width+.74
    b.box(0xdbe3e4,roofCenter,5.75,mid,roofWidth,.24,len)
    b.box(0xb8cbd0,roofCenter,5.94,mid,roofWidth+.08,.19,len)
    for(let i=0;i<8;i++){
      const x=roofCenter-roofWidth*.5+(i+.5)*roofWidth/8
      b.box(0xa6b8bf,x,5.56,mid,.08,.19,len)
    }
    for(const dir of [-1,1]){
      const x=roofCenter+dir*(roofWidth*.5+.013)
      b.box(0xfafdfb,x,5.63,mid,.114,.86,len)
      b.box(tint,x+dir*.06,5.7,mid,.04,.235,len)
      b.box(0x607a86,x,5.19,mid,.15,.058,len)
      b.box(0x98a9af,x-dir*.56,5.438,mid,.089,.2,len)
    }
    if(!island){
      for(const y of [H+.54,H+1.3,H+2.6]) b.box(0xbbced3,outside,y,mid,.067,.078,len,m.metal)
      b.box(0x88afc2,outside,H+1.34,mid,.052,2.52,len,m.glass)
      for(let z=start;z<end;z+=2.24) b.box(0x758e97,outside,H+1.34,z,.073,2.64,.073)
    }
  }
  const ceiling=tunnel || stop.enclosedHall?5.51:5.25
  const signX=edge+side*(island?2.16:2.02)
  const signZ=inBuilding?track.trainLength*.5-21:-9.52
  if (primary){
    // 前方站名牌与车门保持错位，站停时仍能从司机室看到。
    const w=3.02,h=.95
    for(const k of [-1,1]) b.pole(0x536573,signX+k*1.023,4.836,signZ,.053,1.52)
    b.box(0x253447,signX,3.738,signZ,w+.116,h+.12,.166)
    b.panel(stationSign(m,track,stop),signX,3.738,signZ+.087,w,h)
    b.panel(stationSign(m,track,stop),signX,3.738,signZ-.087,w,h,PI)
  }
  for(let z=-15;z<end-.65;z+=7.8){
    if(inBuilding && Math.abs(z+2.9-track.trainLength*.5)>LIZIBA_SPAN.length*.5-3)continue
    const under=stop.enclosedHall?0x515e64:0xd4e1e3
    if(inBuilding)b.box(0x9b9e8d,col,5.93,z,.51,1.46,.53)
    b.box(tunnel ? 0xbfcbd0 : under,col,3.19,z,.51,4.33,.53,m.metal)
    b.box(0x738a95,col,H+.26,z,.64,.53,.663)
    b.panel(contact(m),col,H+.017,z,2.1,2.03,0,-PI/2)
    b.box(stop.enclosedHall?0x526068:0xe9eff0,col,2.535,z,.63,2.32,.62)
    b.box(tint,col,2.144,z,.642,.157,.639)
    b.box(tint,col,3.518,z,.646,.286,.647)
    if(stop.enclosedHall){
      b.box(0x596165,col,5.66,z,.52,.71,.535)
      b.box(0x737c7e,col,5.66,z,width,.26,.23)
    }else if(!tunnel){
      b.box(0xa4b6bb,col,5.317,z,width+.39,.265,.182)
      b.box(0xeaf0ed,col,5.138,z,width+.39,.084,.269)
      for (const dir of [-1,1]){
        b.beam(0xb8c9cd,[col,4.029,z],[col+dir*2.14,5.328,z],.191)
        b.beam(0x859eaa,[col,4.25,z],[col+dir*1.76,5.355,z],.07)
      }
    }
    if(z+5.68>end)continue
    for (const dir of [-1,1]){
      const x=col+dir*(island?3.11:2.22)
      b.box(0x5c717d,x,ceiling-.08,z+2.76,.247,.142,4.85)
      b.box(0xf6ffff,x,ceiling-.163,z+2.76,.205,.068,4.78,m.flat)
    }
    if(primary && z>1) {
      const p=col+side*(island?.73:1.55)
      if (r()>.34) bench(b,p,z+3.26,side)
      const boardX=edge+side*1.956
      b.pole(0x485561,boardX,4.768,z,.052,1.01)
      b.box(0x111f2e,boardX,4.046,z,2.965,.604,.129)
      b.panel(directionSign(m,track),boardX,4.046,z+.068,2.92,.563)
      b.panel(directionSign(m,track),boardX,4.046,z-.068,2.92,.563,PI)
      if (z>12 && (z-1)%24<8) {
        b.box(0x142533,boardX,3.347,z,2.968,.742,.138)
        b.panel(passengerDisplay(m,track),boardX,3.347,z+.071,2.88,.689)
      }
    }
    if(!island && z+6.05<end) {
      const x=outside-side*.145
      const y=2.79
      const screen=Math.round((z+15)/7.8)%2===0
      b.box(0x6a7c87,x,y,z+3.84,.186,screen?1.31:1.737,4.15)
      const image=screen ? stationSign(m,track,stop) : billboard(m,cities[track.line.city],Math.round(z)%2===0?0:1)
      b.panel(image,x-side*.1,y,z+3.84,4,screen?1.22:1.64,-side*PI/2)
    }
  }

}

const endPanels=new WeakMap<Materials,Map<number,T.ExtrudeGeometry>>()

/** 站台端墙开两个与隧道内壁相配的拱口。衬砌在端墙内部搭接，保留列车和接触线净空。 */
function endWall(b:Batch,track:Track,gap:number,width:number,front:boolean) {
  const x=-gap/2
  const side=front?1:-1
  const end=front?-18.7:track.trainLength+11.7
  let cache=endPanels.get(b.m)
  if(!cache){
    cache=new Map<number,T.ExtrudeGeometry>()
    endPanels.set(b.m,cache)
  }
  let wall=cache.get(width)
  if(!wall){
    const outline=new T.Shape()
    const half=width*.5
    outline.moveTo(-half,-1.62)
    outline.lineTo(half,-1.62)
    outline.lineTo(half,6.42)
    outline.lineTo(-half,6.42)
    outline.closePath()
    for(const direction of [-1,1]){
      const cutout=new T.Path()
      const origin=direction*gap*.5
      const left=liningWidth(gap,direction>0)
      const right=liningWidth(gap,direction<0)
      cutout.moveTo(origin-left,-.43)
      for(let j=0;j<=22;j++) {
        const angle=(j/22-.5)*PI
        const reach=angle<0?left:right
        cutout.lineTo(origin+Math.sin(angle)*reach,2.86+Math.cos(angle)*3.076)
      }
      cutout.lineTo(origin+right,-.43)
      cutout.closePath()
      outline.holes.push(cutout)
    }
    wall=new T.ExtrudeGeometry(outline,{depth:5.7,steps:1,bevelEnabled:false})
    b.m.extra.push(wall)
    cache.set(width,wall)
  }
  b.shape(wall,b.m.lit,0xb5bfc2,x,0,front?end-5.7:end,1,1,1)
  const face=end+side*.04
  b.box(0x677a87,x,6.091,face,width,.151,.067)
  b.box(0xe4f6f7,x,6.178,face+side*.051,width-.4,.048,.077,b.m.flat)
  const outer=width*.5-gap*.5-3.05
  if(outer>1.3) {
    for(const flank of [-1,1]){
      const at=x+flank*(width-outer)*.5
      b.box(0xcdd6d5,at,3.376,face,outer-.09,5.24,.103)
      b.box(0x697d86,at,2.2,face+side*.104,1.56,2.29,.116)
      b.box(0x355561,at,2.17,face+side*.163,1.39,2.19,.084)
      b.box(0x608897,at,2.666,face+side*.217,.92,.49,.032)
      b.box(0xbdeab6,at,3.57,face+side*.084,.91,.233,.108,b.m.flat)
      b.box(track.line.color,at,4.441,face+side*.084,outer-.1,.203,.099,b.m.flat)
      b.box(0xe9f9ff,at,5.093,face+side*.166,1.844,.105,.108,b.m.flat)
    }
  } else {
    b.box(0x697d86,x,2.36,face,1.65,2.58,.121)
    b.box(0x3e5962,x,2.32,face+side*.113,1.44,2.36,.108)
    b.box(0x61b890,x,3.83,face+side*.13,.82,.238,.114,b.m.flat)
  }
}

function hall(b:Batch,track:Track,stop:Stop) {
  const gap=track.gap(stop.distance)
  const len=track.trainLength+35
  const center=(track.trainLength-7)/2
  const width=gap+(stop.right?17.63:6.25)
  endWall(b,track,gap,width,true)
  endWall(b,track,gap,width,false)
  const x=-gap/2
  b.box(0xb7c7cf,x,6.51,center,width,.423,len)
  for(let i=0;i<22;i++) {
    const gx=x-width*.5+(i+.5)*width/22
    b.box(i%2?0xa9bbc0:0xc2cec9,gx,6.207,center,.35,.23,len)
  }
  for(let i=-19;i<track.trainLength+11;i+=5.5) {
    b.box(0x778891,x,5.982,i,width,.323,.32)
    b.box(0xefffff,x,5.785,i,width-.48,.08,.188,b.m.flat)
  }
  for(const side of [-1,1]){
    const wall=x+side*width/2
    b.box(0xbbccd1,wall,3.02,center,.422,7.2,len)
    b.box(track.line.color,wall-.24*side,2.388,center,.103,.31,len)
    b.box(0x6d8188,wall-.24*side,1.07,center,.118,.24,len)
    b.box(0xf5ffff,wall-.29*side,4.47,center,.19,.132,len,b.m.flat)
    for(let z=-17,i=0;z<len-20;z+=9,i++) {
      const mat=i%2 ? billboard(b.m,cities[track.line.city],i%3?1:0) : stationSign(b.m,track,stop)
      b.panel(mat,wall-side*.34,2.68,z,4.71,i%2?1.98:1.444,-side*PI/2)
    }
  }
}

function screens(b:Batch,track:Track,side:number,half:boolean,leaves:[Batch,Batch],origin=0) {
  const x=origin+side*1.672
  const h=half ? 1.37 : 2.71
  let prev=-17
  for(let i=0;i<track.line.cars;i++) {
    for(const location of doorCenters(track.line,i)) {
      const z=location+(i+.5)*track.carLength
      const width=z-.91-prev
      const y=H+h/2
      b.box(0x7797af,x,y,prev+width*.5,.066,h,width,b.m.glass)
      b.box(0x546774,x,H+.13,prev+width*.5,.109,.26,width)
      b.box(0x556772,x,H+h,prev+width*.5,.109,.095,width)
      for(let j=0;j<2;j++){
        const s=j===0?-1:1
        b.box(0x687987,x,y,z+s*.91,.105,h,.12,b.m.metal)
        const panel=leaves[j]
        panel.box(0x6c92ac,x-side*.04,y,z+s*.456,.052,h,.92,b.m.glass)
        panel.box(0x586371,x-side*.04,y,z+s*.025,.083,h,.032)
        panel.box(0xffc440,x-side*.07,H+h*.71,z+s*.461,.064,.082,.909)
        panel.box(0x475864,x-side*.04,H+h,z+s*.461,.068,.084,.909)
      }
      prev=z+.91
    }
  }
  b.box(track.line.color,x,H+h+.084,(track.trainLength-6)/2,.142,.144,track.trainLength+28)
}

/** 站房、雨棚、站台和信号机的实体部分，供驾驶画面和离线路网净空复核共同使用。 */
export class StationStructure {
  group=new T.Group()
  leaves=[new T.Group(),new T.Group()]
  constructor(m:Materials,track:Track,public stop:Stop) {
    const side=stop.right?1:-1
    const transfer=liujiaStation(track.line.id,stop.at)
    const twin=transfer || track.line.id==='cq18' && stop.at===jinaoshanStation
    const other=-track.gap(stop.distance)
    const seed=stop.index*37+track.line.speed
    const b=new Batch(m)
    track.platformFrame(stop).place(this.group)
    if(stop.type==='tunnel')hall(b,track,stop)
    if(stop.enclosedHall)enclosedHall(b,-TRACK_GAP*.5,track.trainLength*.5,track.trainLength+38)
    if(track.line.id==='cq2' && stop.name==='李子坝')liziba(b,-TRACK_GAP*.5,track.trainLength)
    if(transfer){
      const branch=track.line.id==='cq6b'
      const sign=(branch?1:-1)*(track.isReturn()?-1:1)
      liujiaHall(b,branch?'cq6b':'cq6',other*.5,track.trainLength*.5,sign,track.line.color)
    }
    if(track.line.kind==='tram')tramStop(b,track,stop)
    else {
      platform(b,track,stop,side,0,true,seed)
      if(stop.right || twin)platform(b,track,stop,-side,other,false,seed+7)
    }
    if (stop.type==='tunnel' || track.line.city==='qd' || track.line.city==='cq') {
      const doors:[Batch,Batch]=[new Batch(m),new Batch(m)]
      screens(b,track,side,stop.type!=='tunnel',doors)
      // 对向侧站台也有屏蔽门，不能随本车一起开启。
      if(stop.right || twin)screens(b,track,-side,stop.type!=='tunnel',[b,b],other)
      if(transfer){
        // 同台换乘的另外两条轨道只显示闭合的门，开关门联锁只驱动本次停靠的一面。
        screens(b,track,-side,true,[b,b],side*liujiaBetween)
        screens(b,track,side,true,[b,b],other-side*liujiaBetween)
      }
      doors.forEach((batch,i)=>{
        batch.finish(this.leaves[i],false)
        this.group.add(this.leaves[i])
      })
    }
    b.finish(this.group)
    const signal=new Batch(m)
    if(track.line.kind!=='tram')signalAt(signal,track,stop.distance+22)
    const signalGroup=new T.Group()
    signal.finish(signalGroup)
    this.group.userData.signal=signalGroup
  }
  attach(parent:T.Object3D) {
    parent.add(this.group,this.group.userData.signal)
  }
  dispose(){
    release(this.group.userData.signal)
    release(this.group)
  }
}

export class StationView extends StationStructure {
  private crowd:PlatformCrowd
  constructor(m:Materials,track:Track,stop:Stop) {
    super(m,track,stop)
    this.crowd=new PlatformCrowd(m,this.group,stop.index,stop.right,track.crowdSeed,track.line)
  }
  update(t:Train,dt:number,cab:boolean) {
    const s=t.state
    const close=t.atPlatform && t.current.index===this.stop.index
    const opening=close ? smooth(s.door) : 0
    this.leaves[0].position.z=-opening*.864
    this.leaves[1].position.z=opening*.864
    this.crowd.update(t,dt,cab,s.position-this.stop.distance)
  }
  override dispose(){
    this.crowd.dispose()
    super.dispose()
  }
}
