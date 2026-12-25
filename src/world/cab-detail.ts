import type { Line } from '../game/network'
import type { Batch } from './primitives'
import { frontLayouts, geometryRow, windowBounds } from './front-layout'
import { vehicles } from './livery-data'

export interface DriverSeat {
  x:number
  headY:number
  backZ:number
  deskY:number
  gripZ:number
  vintage:boolean
}

/** 车头内部按实际前窗高度摆放控制台、座椅和后壁。侧看时各部件有不同的视差。 */
export function drivingCompartment(b:Batch,line:Line,end:number,half:number,roof:number,sill:number,leading:boolean){
  const tram=line.kind==='tram'
  const vintage=line.id==='dl201'
  const profile=vehicles[line.id]
  const windows=frontLayouts[profile.front]
  const [w,h]=windows.size
  const boxes=windows.panes.map(windowBounds)
  const heights=windows.panes.flatMap(points=>{
    const levels:number[]=[]
    for(let i=0;i<points.length;i+=2){
      const v=geometryRow(profile,points[i]/w,points[i+1]/h)
      levels.push(roof-(roof-sill)*v)
    }
    return levels
  })
  const top=Math.max(...heights)
  const bottom=Math.min(...heights)
  const width=half*1.89
  const rear=end+(tram?.845:1.75)
  const desk=bottom+(vintage?.054:.103)
  const driver=boxes.reduce((a,p)=>p.right-p.left>a.right-a.left?p:a)
  const seatX=boxes.length===1?(tram?0:.22):half*(1-(driver.left+driver.right)/w)
  const seatZ=end+(tram?.836:1.136)
  const wood=vintage?0x533018:0x1c2a32
  const lining=vintage?0x825c3a:0x36434a
  const inset=vintage?0x231913:0x0b1217
  const {flat,metal}=b.m

  // 隔墙、检修门、门框和顶部的司机室照明。
  b.box(wood,0,(bottom+top)*.5-.108,rear,width,top-bottom+.624,.086,flat)
  b.box(inset,0,top-.47,rear-.056,.71,1.31,.036,flat)
  b.box(lining,0,top-.47,rear-.082,.642,1.25,.021,flat)
  b.soft(inset,0,top-.338,rear-.107,.438,.663,.042,metal)
  b.box(0x09161e,0,top-.338,rear-.13,.373,.581,.012,flat)
  b.box(0x465964,-.205,top-.376,rear-.135,.024,.706,.016,metal)
  b.box(0x94a2a3,-.23,top-.804,rear-.131,.101,.027,.02,metal)
  b.box(0x70858a,.235,top-.714,rear-.138,.072,.054,.019,metal)
  for(const s of [-1,1]){
    b.box(lining,s*width*.359,top-.458,rear-.047,width*.247,1.27,.022,flat)
    b.box(wood,s*width*.311,top-.46,rear-.07,.023,1.28,.026)
    b.box(0x172129,s*width*.384,top-.463,rear-.079,.277,.422,.024,flat)
    for(let i=0;i<5;i++){
      b.box(0x33444d,s*width*.384,top-.326-i*.066,rear-.1,.224,.014,.017,flat)
    }
    // 内衬避开双曲面的圆肩，大连 12 号线还需让出司机室门上的侧窗。
    const sideStart=profile.side==='dl12'?.966:tram?.481:.387
    const length=rear-end-sideStart
    const sideX=s*half*(tram?.866:.907)
    const post=rear-length*.5
    b.box(inset,sideX,top-.624,post,.058,1.47,length,flat)
    b.box(wood,sideX-s*.036,top-.554,post,.023,1.19,length*.91)
    b.box(0x1d3039,s*.589,top+.035,rear-.206,.711,.05,.101)
    b.box(leading?0x70888d:0x485960,s*.589,top+.013,rear-.234,.548,.013,.047,flat)
  }
  b.box(inset,0,top+.13,seatZ,width*.911,.064,tram?.32:1.07,flat)

  // 座椅靠背、两根头枕导杆和有厚度的头枕。
  const headY=desk+Math.min(.546,(top-desk)*.534)
  b.soft(0x17242e,seatX,headY-.411,seatZ,.49,.517,.112,metal,0,.074)
  b.soft(0x334453,seatX,headY-.4,seatZ-.057,.401,.397,.042)
  for(const s of [-1,1]){
    b.soft(0x263643,seatX+s*.209,headY-.408,seatZ-.094,.094,.446,.14,metal,0,.098)
    b.box(0x738a8d,seatX+s*.165,headY-.4,seatZ-.089,.007,.326,.008)
  }
  for(const sign of [-1,1])b.pole(0x74828a,seatX+.104*sign,headY-.116,seatZ,.021,.19,metal)
  b.soft(0x18272e,seatX,headY-.005,seatZ-.008,.359,.192,.117,metal)
  b.soft(0x364c58,seatX,headY-.001,seatZ-.061,.311,.144,.041)

  // 控制台背向观察者，前沿只露出仪表背板及工作灯。
  const bench=end+(tram?.335:.352)
  const mainWidth=tram?width*.672:width*.875
  const gripZ=bench+(tram?.072:.194)
  const seat:DriverSeat={x:seatX,headY,backZ:seatZ,deskY:desk,gripZ,vintage}
  b.box(wood,0,desk-.231,bench-(tram?.073:.195),mainWidth,.411,tram?.045:.072,flat)
  b.soft(0x1b2c33,seatX,headY-.762,seatZ-.236,.472,.119,.424)
  b.box(0x1a2328,seatX,headY-1.202,seatZ-(tram?.48:.667),.651,.044,tram?.237:.427,flat)
  b.soft(vintage?0x382216:0x1a292f,0,desk+.009,bench,mainWidth+.053,.096,tram?.203:.529)
  b.box(vintage?0x976441:0x52656b,0,desk+.035,bench-(tram?.099:.264),mainWidth-.04,.013,.016,metal)
  if(vintage){
    b.pole(0x564738,0,desk+.095,bench,.306,.19,metal)
    b.beam(0x927c57,[0,desk+.212,bench],[-.25,desk+.231,bench],.027,metal)
    return seat
  }
  for(const s of [-1,1]){
    const x=mainWidth*.294*s
    const y=desk+.112+(s<0?.024:0)
    b.soft(0x101c22,x,y,bench,.392,.237,.101,metal,0,.12)
    b.box(0x354752,x,y+.015,bench-.054,.341,.174,.017)
    for(let i=0;i<4;i++)b.box(0x0b141b,x,y-.02+i*.019,bench-.065,.201,.008,.006,flat)
    b.box(0x647981,x,y+.113,bench-.041,.329,.008,.011,metal)
    if(leading)b.box(s>0?0x7eefbd:0x83c9e8,x+.113,y-.049,bench-.068,.024,.011,.008,flat)
  }
  b.box(0x1b2c33,seatX,desk+.063,gripZ,.393,.087,.128,flat)
  b.pole(0x171f25,seatX+.17,desk+.147,gripZ,.021,.124,metal)
  b.soft(0x293d45,seatX+.17,desk+.198,gripZ,.091,.052,.054,metal)
  b.beam(0x1e2d33,[seatX-.23,desk+.041,bench],[seatX-.24,desk+.194,bench],.014)
  b.beam(0x1e2d33,[seatX-.24,desk+.194,bench],[seatX-.163,desk+.256,bench+.031],.014)
  b.ball(0x101b23,seatX-.161,desk+.256,bench+.031,.043,.039,.061)
  return seat
}
