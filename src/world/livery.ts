import * as T from 'three'
import type { Line, Stop } from '../game/network'
import { Batch, glow, PI, smooth } from './primitives'
import { CAR_LENGTH } from './track'
import { vehicles, type Vehicle } from './livery-data'
import { photoMaterial } from './vehicle-photo'
import { cabGlass } from './front-glass'
import { photoRow,geometryRow } from './front-layout'
import { drivingCompartment } from './cab-detail'
import { beltFinish, cabWindow } from './car-side'
import { finishes } from './body-paint'

const FRONT=-CAR_LENGTH*.5
const halfWidth=1.425
const top=3.681
const bottom=.671
const height=top-bottom

// 给下裙板上的原车编号留出空间。中央安装座收进车鼻，外侧圆角和灯碗位置不变。
const recess:Record<string,number>={sy1:.106,sy2:.094,sy3:.358,sy4:.115,sy9:.085,sy10:.108,dl2:.161,dl5:.092,dl13:.092,qd4:.36,qd6:.36,cqjt:.128}
function cabShape(u:number,v:number,vehicle:Vehicle) {
  const x=1-2*u
  const rise=(recess[vehicle.front]??0)*smooth((v-.65)/.35)*(1-smooth((Math.abs(x)-.236)/.287))
  const y=top-v*height+rise
  const [trim,falloff]=vehicle.shoulder??[.093,.142]
  const upper=Math.max(0,1-v/falloff)
  const lower=Math.max(0,(v-.913)/.087)
  const curve=2*halfWidth*trim*(1-Math.sqrt(Math.max(0,1-upper*upper)))+.13*lower*lower
  const width=halfWidth-curve
  const setback=.217*x**4+.071*x*x+.257*Math.max(0,1-v*1.68)**1.62+.093*lower
  return new T.Vector3(x*width,y,FRONT-.195+setback)
}

/** 车钩保留缓冲座、左右不同的导向锥与接收腔、底部气管和连接器。 */
function coupler(b:Batch,y:number){
  const m=b.m
  const rim=0x6a7579
  const z=FRONT-.245
  const disc=(color:number,x:number,h:number,at:number,diameter:number,depth:number,material:T.Material=m.metal)=>{
    b.shape(m.lens,material,color,x,h,at,diameter,depth,diameter,PI/2)
  }
  b.soft(0x26343b,0,y+.004,z+.064,.727,.395,.126,m.metal)
  b.soft(0x10191f,0,y,z-.011,.623,.309,.068)
  disc(0x596670,0,y,z-.119,.174,.26)
  for(const delta of [.073,.113,.153])disc(0x1e292f,0,y,z-delta,.212,.022)
  b.soft(0x39464d,0,y,z-.257,.438,.194,.165,m.metal)
  b.soft(rim,0,y,z-.334,.432,.207,.043,m.metal)
  disc(0x18272c,-.098,y,z-.354,.178,.034)
  disc(0xa6b1b1,-.098,y,z-.372,.16,.01)
  disc(0x0a1014,-.098,y,z-.38,.14,.011,m.lit)
  disc(0x19262c,-.098,y,z-.387,.088,.006)
  disc(0x060b0e,-.098,y,z-.393,.067,.006,m.lit)
  disc(0x394751,.096,y,z-.356,.173,.016)
  disc(0x819199,.096,y,z-.388,.14,.102)
  disc(0xb3bdbe,.096,y,z-.442,.129,.013)
  disc(0x596973,.096,y,z-.453,.108,.013)
  disc(0x27323a,.096,y,z-.466,.089,.015)
  disc(0x111f27,.096,y,z-.475,.058,.006)
  for(let i=0;i<5;i++)b.box(0x475357,(i-2)*.036,y+.15,z-.364,.017,.024,.021,m.metal)
  b.soft(0x242e34,0,y+.148,z-.246,.365,.082,.211,m.metal)
  b.box(0x9ca5a7,0,y+.152,z-.354,.238,.038,.009,m.metal)
  for(const s of [-1,1]){
    for(const k of [-1,1]) {
      b.pole(0xa6b1b8,s*.192,y+k*.074,z-.361,.019,.016,m.metal,PI/2)
      b.pole(0x8999a4,s*.323,y+k*.122,z-.018,.024,.024,m.metal,PI/2)
    }
    b.beam(0x26353b,[s*.251,y-.073,z-.063],[s*.243,y-.172,z-.132],.032)
    b.beam(0x26353b,[s*.243,y-.172,z-.132],[s*.135,y-.155,z-.247],.032)
    b.pole(0x928978,s*.128,y-.149,z-.273,.047,.07,m.metal,PI/2)
  }
}

/** 双透镜用实拍灯碗和光源。薄压圈沿曲面法线放置，不再用实心圆片遮住灯组。 */
function twinHeadlights(b:Batch,vehicle:Vehicle,leading:boolean){
  const bezel=new T.TorusGeometry(.062,.0026,6,40)
  b.m.extra.push(bezel)
  for(const [x,y] of [[143,768],[197,804]]){
    for(const side of [-1,1]){
      const u=side>0?x/1024:1-x/1024
      const light=cabShape(u,y/1088,vehicle)
      const r=1-2*u
      const yaw=-Math.atan((.868*r**3+.142*r)/halfWidth)
      b.shape(bezel,b.m.metal,0x82919c,light.x,light.y,light.z-.004,1,1,1,0,yaw)
      if(leading && x===143)b.panel(glow(b.m),light.x,light.y,light.z-.019,.232,.232,PI+yaw,0,0xfff8db)
    }
  }
}

/** 下托架缩进裙板，车钩两侧分设回折的防撞端板，露出面板与通风格栅。 */
function underframe(b:Batch){
  b.soft(0x263039,0,.597,FRONT+.709,2.214,.302,1.043,b.m.metal)
  for(const side of [-1,1]){
    const yaw=-side*.19
    b.soft(0x333e45,.812*side,.628,FRONT+.129,.82,.162,.213,b.m.metal,yaw)
    b.soft(0x161f25,.81*side,.623,FRONT+.036,.727,.08,.066,b.m.metal,yaw)
    for(const x of [.55,.72,.90,1.07]){
      b.soft(0x536069,x*side,.629,FRONT+.001+(x-.81)*.19,.018,.116,.026,b.m.metal,yaw)
    }
    b.soft(0x232e36,.484*side,.532,FRONT+.222,.166,.174,.412,b.m.metal)
  }
}

/** 在圆肩上铺贴沿车顶延伸的色带，端点对齐同一条车头曲线。 */
export function roofStripe(b:Batch,line:Line,side:number,front:boolean,rear:boolean) {
  const stripe=finishes[line.id].header
  if(!stripe)return
  const profile=vehicles[line.id]
  const points:number[]=[],triangles:number[]=[]
  const edge=-FRONT-.138
  const steps=16
  const low=stripe.y-stripe.height*.5
  const high=Math.min(top-.007,stripe.y+stripe.height*.5)
  for(let i=0;i<=steps;i++){
    const y=low+(high-low)*i/steps
    const cap=cabShape(side===1?0:1,(top-y)/height,profile)
    const inset=Math.max(0,(y-3.445)/(top-3.445))
    const middleX=side*(1.46-.133*inset**2)
    const frontX=cap.x+side*.005
    points.push(front?frontX:middleX,y,front?cap.z+.004:-edge,
                middleX,y,-edge+1.228, middleX,y,edge-1.228,
                rear?frontX:middleX,y,rear?-cap.z-.004:edge)
    if(i===steps)continue
    for(let k=i*4;k<i*4+3;k++){
      if(side>0)triangles.push(k,k+4,k+1,k+1,k+4,k+5)
      else triangles.push(k,k+1,k+4,k+1,k+5,k+4)
    }
  }
  const cover=new T.BufferGeometry()
  cover.setAttribute('position',new T.Float32BufferAttribute(points,3))
  cover.setIndex(triangles)
  cover.computeVertexNormals()
  b.m.extra.push(cover)
  b.shape(cover,beltFinish(b.m,stripe.color),0xffffff,0,0,0,1,1,1)
}

/** 双曲面车头，UV 的左右关系与迎面观察一致，灯和车钩保留实体。 */
export function photographicNose(b:Batch,line:Line,head:boolean,station:Stop) {
  const m=b.m
  const profile=vehicles[line.id]
  const locate=(u:number,v:number)=>cabShape(u,v,profile)
  const cols=52,rows=56
  const face=new T.PlaneGeometry(1,1,cols,rows)
  const pos=face.getAttribute('position')
  const uv=face.getAttribute('uv')
  for(let i=0;i<pos.count;i++) {
    const u=uv.getX(i),v=1-uv.getY(i)
    const p=locate(u,v)
    pos.setXYZ(i,p.x,p.y,p.z)
    const tx=.5-p.x/(2*halfWidth)
    uv.setXY(i,tx,1-photoRow(profile,tx,v))
  }
  face.computeVertexNormals()
  m.extra.push(face)
  b.shape(face,photoMaterial(m,line,'front',head,station),0xffffff,0,0,0,1,1,1)
  b.shape(face,cabGlass(m,line,station,head,FRONT-.195),0xffffff,0,0,0,1,1,1)

  // 用裙板和圆肩把照片边界接至司机室侧墙，避免从斜后方看到悬空的边。
  const edges:T.Vector3[]=[]
  for(let i=0;i<cols;i++) edges.push(locate(i/cols,0))
  for(let i=0;i<rows;i++) edges.push(locate(1,i/rows))
  for(let i=cols;i>0;i--) edges.push(locate(i/cols,1))
  for(let i=rows;i>0;i--) edges.push(locate(0,i/rows))
  const points:number[]=[],triangles:number[]=[]
  for(const p of edges)points.push(p.x,p.y,p.z,p.x,p.y,FRONT+1.356)
  edges.forEach((p,index)=>{
    const k=index*2, j=((index+1)%edges.length)*2
    const next=edges[(index+1)%edges.length]
    if(profile.side==='dl12' && Math.abs(p.x)>1.4 && Math.abs(next.x)>1.4 &&
        p.y>1.085 && p.y<3.305 && next.y>1.085 && next.y<3.305){
      // 司机室侧门玻璃后面不能再铺一层实心金属侧墙。半封闭的前裙接到门前缘。
      const a=points.length/3
      points.push(p.x,p.y,p.z,next.x,next.y,next.z,
        Math.sign(p.x)*1.451,p.y,FRONT+.274,Math.sign(next.x)*1.451,next.y,FRONT+.274)
      triangles.push(a,a+1,a+2,a+2,a+1,a+3)
    }else triangles.push(k,j,k+1,k+1,j,j+1)
  })
  const shell=new T.BufferGeometry()
  shell.setAttribute('position',new T.Float32BufferAttribute(points,3))
  shell.setIndex(triangles)
  shell.computeVertexNormals()
  m.extra.push(shell)
  b.shape(shell,m.metal,0xdbe3e5,0,0,0,1,1,1)
  const seat=drivingCompartment(b,line,FRONT,halfWidth,top,bottom,head)
  underframe(b)
  const recessed=!!recess[profile.front]
  const coupling=recessed?.694:line.id==='dl12'?.977:line.id.startsWith('dl3')?.951:.812
  if(recessed){
    b.soft(0x25323b,0,.751,FRONT+.139,1.258,.436,.433,m.metal)
    for(const sign of [-1,1])for(let i=0;i<6;i++){
      b.box(0x121b1f,sign*(.413+i*.032),.655,FRONT-.088,.013,.136,.018)
    }
  }
  coupler(b,coupling)
  if(profile.front==='sy9')twinHeadlights(b,profile,head)
  for(const s of [-1,1]){
    if(profile.front!=='sy9'){
      const [u,v]=!head && profile.tail ? profile.tail : profile.lamp
      const light=locate(s===1?u:1-u,geometryRow(profile,u,v))
      const color=head?0xfffce9:0xe52425
      const aim=-s*(.071*2+.217*4*(1-2*u)**2)*(1-2*u)/halfWidth
      const tilt=Math.atan(aim)
      // 灯碗轴线垂直于该处车皮，避免从斜面看见灯芯悬空。
      b.shape(m.lens,m.metal,0x283444,light.x,light.y,light.z-.009,.151,.039,.151,PI/2,0,-tilt)
      b.shape(m.lens,m.metal,0x98a6ac,light.x-Math.sin(tilt)*.027,light.y,light.z-.033,.125,.02,.125,PI/2,0,-tilt)
      b.shape(m.lens,m.metal,0x596772,light.x-Math.sin(tilt)*.035,light.y,light.z-.042,.109,.013,.109,PI/2,0,-tilt)
      b.shape(m.lens,m.flat,color,light.x-Math.sin(tilt)*.046,light.y,light.z-.053,.092,.01,.092,PI/2,0,-tilt)
      b.panel(glow(m),light.x-Math.sin(tilt)*.046,light.y,light.z-.068,head?.463:.298,head?.463:.298,PI,0,color)
    }
    if(profile.side!=='dl12')cabWindow(b,line,s,FRONT)
    b.soft(0x27323a,s*1.486,2.664,FRONT+.426,.079,.263,.086,m.metal)
    b.soft(0x8fa0a9,s*1.486,2.664,FRONT+.461,.062,.22,.022,m.metal)
    b.beam(0x263645,[s*1.343,2.796,FRONT+.491],[s*1.517,2.796,FRONT+.449],.045)
    if(profile.side==='dl12') {
      const wall=new T.PlaneGeometry()
      if(s>0) {
        const uv=wall.getAttribute('uv')
        for(let i=0;i<uv.count;i++) uv.setX(i,1-uv.getX(i))
      }
      m.extra.push(wall)
      b.shape(wall,photoMaterial(m,line,'cab'),0xffffff,s*1.453,2.184,FRONT+1.334,2.136,2.324,1,0,s*PI/2)
      b.shape(wall,cabGlass(m,line,station,head,FRONT,false),0xffffff,s*1.453,2.184,FRONT+1.334,2.136,2.324,1,0,s*PI/2)
    }
  }
  return seat
}
