import type {Batch,Tint} from './primitives'

/** 站厅局部坐标，横坐标以两线中点为零，标高以轨面为零。全部采用毫米。 */
export interface StreetHall {
  span:number // 站厅宽度
  length:number
  bottom:number // 全站连续的架空站厅底板下缘
  // 落地楼梯间中心 X/Z、底标高、宽度、长度
  cores:number[]
  // 柱心 X/Z、底标高
  legs:number[]
  // 横梁两端 X 和中心 Z
  beams:number[]
  frames:number[] // 跨街门架两端 X、中心 Z、主梁梁高
}

/** 道路穿过站厅下方时，抬起玻璃幕墙和站厅底板，仅在真实空地落柱。 */
export function openStationHall(b:Batch,hall:StreetHall,middle:number,color:Tint){
  const width=hall.span*.001,length=hall.length*.001,bottom=hall.bottom*.001
  const concrete=0xa9b4b4,cap=0xd3dad6,steel=0x657980
  const high=-.46
  const lobby=Math.max(.08,high-bottom-.47)
  b.box(concrete,middle,bottom+.195,0,width+.21,.39,length+.29)
  b.box(steel,middle,bottom+.42,0,width+.1,.085,length+.2)
  b.box(0x5c7883,middle,high-lobby*.5,0,width-.33,lobby,length-.23)
  b.box(cap,middle,high+.075,0,width+.36,.17,length+.47)
  if(lobby>.61){
    for(const sign of [-1,1]){
      const x=middle+sign*(width*.5-.094)
      b.box(0x284d60,x,high-lobby*.5,0,.15,lobby*.89,length-.42,b.m.metal)
      const bays=Math.ceil(length/3.64)
      for(let j=0;j<=bays;j++){
        const z=(j/bays-.5)*(length-.27)
        b.box(cap,x+sign*.095,high-lobby*.5,z,.127,lobby+.025,.154)
      }
      b.box(color,x+sign*.16,high-.146,0,.088,.171,length-.04)
      if(lobby>2.42)b.box(steel,x+sign*.152,high-lobby*.64,0,.081,.11,length-.02)
    }
  }
  for(let i=0;i<hall.cores.length;i+=5){
    const x=middle+hall.cores[i]*.001,z=hall.cores[i+1]*.001
    const base=hall.cores[i+2]*.001,w=hall.cores[i+3]*.001,d=hall.cores[i+4]*.001
    const h=bottom-base+.12
    b.box(concrete,x,base+h*.5,z,w,h,d)
    for(const side of [-1,1]){
      const outer=x+side*w*.5
      b.box(0x395967,outer,base+h*.54,z,.088,h*.74,d-.57,b.m.metal)
      b.box(color,outer+side*.063,bottom-.37,z,.091,.18,d-.08)
      for(let j=-1;j<=1;j++){
        b.box(cap,outer+side*.046,base+h*.5,z+j*(d*.5-.135),.15,h,.163)
      }
    }
  }
  for(let i=0;i<hall.legs.length;i+=3){
    const x=middle+hall.legs[i]*.001,z=hall.legs[i+1]*.001
    const base=hall.legs[i+2]*.001
    const height=bottom-base
    b.box(concrete,x,base+height*.5,z,1.26,height,1.37)
    b.box(steel,x,bottom-.485,z,1.43,.22,1.49)
    b.box(cap,x,bottom-.225,z,1.59,.48,1.62)
  }
  for(let i=0;i<hall.beams.length;i+=3){
    const x1=hall.beams[i]*.001,x2=hall.beams[i+1]*.001,z=hall.beams[i+2]*.001
    b.box(concrete,middle+(x1+x2)*.5,bottom-.126,z,x2-x1,.36,1.57)
  }
  for(let i=0;i<hall.frames.length;i+=4){
    const [left,right,z,depth]=hall.frames.slice(i,i+4).map(n=>n*.001)
    const center=middle+(left+right)*.5
    b.box(concrete,center,bottom-depth*.5,z,right-left,depth,1.86)
    b.box(cap,center,bottom-.125,z,right-left+.12,.26,2.01)
    b.box(steel,center,bottom-depth+.073,z,right-left+.044,.148,1.945)
  }
}
