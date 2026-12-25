import * as T from 'three'
import { Batch, glow, type Materials, paint, PI, text } from './primitives'
import { concrete, gravel, tunnel } from './textures'
import { Track } from './track'
import { stopBlock } from './rail-ends'
import { atmosphere } from './weather'
import { monorailBeam, monorailPier } from './monorail'
import { crossingAt } from './river-city'
import { pierPhase,pierPosition,pierSites,regularPier,type RoadSpace } from './viaduct'
import { islandWidth,liujiaBetween,staggeredTunnels } from './paired-track'
import { shortBridgeSupports } from './short-bridges'
import { buildBank, groundSpan, coveredSpan } from './embankment'
import { intersections,tramRoad,tramRoadSurface } from './tram-way'
import { tramRails } from './tram-rails'
import { tramEnds } from './tram-terminals'
import { terminalSurface,wireEnd } from './tram-terminal-model'
import { avenueLamps,tramPiers } from './tram-bridge'
import { buildFootbridges } from './footbridges'
import {turnoutSide} from './turnouts'

export const BLOCK = 84
const RAIL = .7175

/** 钢轨顶面在掠射角下反射天空，碎石以变暗为主。隧道里的轨道继续使用干燥材质。 */
function outdoorSurface(m:Materials,kind:'bed'|'steel'|'stones'|'tram',continuous=false){
  const key=kind==='stones'?'gravel':'weather-'+kind+(continuous?'-sweep':'')
  const existing=m.textures.get(key)
  if(existing)return existing
  const mat=kind==='stones'?gravel(m):kind==='steel'?m.metal.clone():m.lit.clone()
  if(continuous)mat.vertexColors=true
  const grain=kind==='tram'?m.image('/world/materials/road.webp',true):null
  mat.customProgramCacheKey=()=>key
  mat.onBeforeCompile=shader=>{
    shader.uniforms.trackWet=atmosphere.wetness
    shader.uniforms.trackSnow=atmosphere.snowfall
    shader.uniforms.trackSky=atmosphere.airColor
    if(grain)shader.uniforms.trackGrain={value:grain}
    shader.fragmentShader=`uniform float trackWet,trackSnow;
      uniform vec3 trackSky;
      ${grain?'uniform sampler2D trackGrain;':''}
    `+shader.fragmentShader.replace('#include <opaque_fragment>',`
      vec3 groundPoint=cameraPosition-vViewPosition*mat3(viewMatrix);
      ${grain?`
        // 铺装纹理采用世界坐标，使前后区块共用纹理相位。
        vec3 rough=texture2D(trackGrain,groundPoint.xz/3.37).rgb;
        float patina=texture2D(trackGrain,groundPoint.zx/9.74).g;
        outgoingLight*=vec3(.69,.68,.67)+clamp(rough*1.72+patina*.48,.02,.65);
      `:''}
      if(trackWet+trackSnow>.0001){
        vec3 N=inverseTransformDirection(normal,viewMatrix);
        float skyFace=smoothstep(.15,.83,N.y);
        float angle=1.-abs(dot(normal,normalize(vViewPosition)));
        float water=.5+.3*sin(dot(groundPoint.xz,vec2(.91,2.4)))+.2*sin(dot(groundPoint.xz,vec2(4.5,-.88)));
        float liquid=trackWet*(.82+.18*water);
        float fresnel=(.08+.92*pow(angle,3.8))*skyFace;
        float reflectivity=${kind==='steel'?'.81':kind==='stones'?'.15':'.43'};
        float dark=${kind==='steel'?'.23':kind==='bed'?'.42':'.48'};
        outgoingLight=mix(outgoingLight*(1.-liquid*dark),trackSky*.79,fresnel*liquid*reflectivity);
        float accumulation=${kind==='steel'?'.04':kind==='bed'?'.79':'.64'};
        outgoingLight=mix(outgoingLight,trackSky*.64+vec3(.132,.161,.187),skyFace*accumulation*trackSnow*(.65+.35*water));
      }
      #include <opaque_fragment>`)
  }
  if(kind!=='stones')m.textures.set(key,mat)
  return mat
}

/** 双线轨道、钢轨扣件、供电设施和区间信号。轨顶为零高程。 */
function rails(b:Batch,track:Track,d:number,opposite:boolean,underground:boolean,detail:boolean) {
  const m=b.m
  const slab=underground || track.line.city==='qd'
  const bed=underground?m.lit:outdoorSurface(m,'bed')
  track.frame(d,opposite).batch(b,track.span(d,4,opposite)*.25)
  b.box(slab?0x777e81:0x756f6b,0,-.335,0,3.55,.18,4.12,bed)
  if(!slab) b.panel(outdoorSurface(m,'stones'),0,-.239,0,3.65,4.1,0,-PI/2)
  if (detail) {
    for(let i=0;i<6;i++) {
      const z=-2+(i+.5)*4/6
      b.box(slab?0x9ca5a5:0xb1aaa0,0,-.195,z,2.38,.116,.255,bed)
      for (const sign of [-1,1]){
        b.box(0x4b4441,sign*RAIL,-.126,z,.35,.035,.205)
        if (!slab) b.box(0x8d7964,sign*.877,-.095,z,.088,.064,.125)
      }
    }
  }
  for(const sign of [-1,1]){
    b.box(0x775241,sign*RAIL,-.073,0,.104,.138,4.12)
    b.box(0xdce5e8,sign*RAIL,-.008,0,.078,.025,4.14,underground?m.metal:outdoorSurface(m,'steel'))
    if(detail) b.box(0x514842,sign*RAIL,-.116,0,.18,.022,4.1)
  }

  if (track.line.city==='qd') {
    const sign=opposite ? 1 : -1
    b.box(0x555962,sign*1.35,.055,0,.14,.12,4.12)
    b.box(0xffcd6c,sign*1.35,.139,0,.28,.05,4.12)
    if(detail) b.box(0xb9a797,sign*1.35,-.056,0,.24,.21,.23)
  } else {
    b.box(0x3e4543,0,5.06,0,.025,.025,4.14)
    b.box(0x525b5b,0,5.66,0,.019,.019,4.14)
    if(detail) b.pole(0x4e5e67,0,5.36,0,.016,.59)
  }
}

function boundary(b:Batch,track:Track,d:number,side:number,detail:boolean,opposite=side<0) {
  track.frame(d,opposite).batch(b,track.span(d,4,opposite)*.25)
  const x = side*2.08
  b.box(0xa6a7a5,x,.07,0,.43,.84,4.2)
  b.box(0xe4e4df,x,.508,0,.495,.094,4.18,outdoorSurface(b.m,'bed'))
  b.box(0x67696b,x-side*.21,.208,0,.081,.099,4.18)
  b.box(0x686d73,x-side*.42,-.128,0,.34,.19,4.18)
  b.box(0xcfd4d8,x-side*.42,-.028,0,.38,.032,4.18,outdoorSurface(b.m,'bed'))
  for(const y of [.76,1.05]) b.box(0x909da2,x,y,0,.053,.054,4.18,b.m.metal)
  b.pole(0xb6c1c6,x,.81,1.6,.074,.71)
  if (detail) {
    b.pole(0xb6c1c6,x,.81,-.4,.074,.71)
    b.box(0x606968,side*1.825,-.112,0,.025,.04,4.18)
  }
}

function overhead(b:Batch,track:Track,d:number,opposite:boolean) {
  if(track.line.city==='qd') return
  const m=b.m
  track.frame(d,opposite).batch(b,track.span(d,4,opposite)*.25)
  const side=opposite?-1:1
  const x=side*2.38
  b.box(0x747b83,x,3.02,0,.205,7.05,.26)
  b.box(0xb6c0c5,x-side*.103,3.02,0,.038,7.05,.29)
  b.box(0x525c63,x,.218,0,.55,.72,.56)
  b.box(0xd7dcd9,x,.588,0,.57,.07,.58)
  b.beam(0x525e66,[x,6.12,0],[-.41*side,5.68,0],.07)
  b.beam(0x778389,[x,4.23,0],[.12*side,5.72,0],.069)
  b.beam(0x66737b,[x,5.25,0],[side*.31,5.25,0],.053)
  b.beam(0x343e45,[side*.62,5.25,0],[0,5.063,0],.032)
  for(let i=0;i<5;i++){
    b.pole(0x303e48,x-side*(.25+i*.065),6.08-i*.011,0,.152,.04,m.lit,0,PI/2)
    b.pole(0x303e48,x-side*(.25+i*.065),5.25,0,.133,.04,m.lit,0,PI/2)
  }
  b.box(0xfaf8ee,x,2.72,.14,.23,.35,.03)
}

/** 灯箱须避开弯道上车端向外扫过的区域。露天普通线路还要错开每 28 米的接触网立柱。 */
export function signalPlacement(track:Track,d:number){
  const tunnel=track.environment(d)==='tunnel'
  const monorail=track.line.kind==='monorail' && !tunnel
  // 低位梁旁的挡墙距轨道中心 2.65 米。灯箱和托架收向梁侧，避免嵌入墙面。
  const x=tunnel?2.32:monorail?(track.cutting(d)?2.05:2.42):2.23
  const mast=Math.round((d-2)/28)*28+2
  if(!tunnel && !monorail && track.line.city!=='qd' && Math.abs(mast-d)<1.25){
    d=mast+(d<mast?-1.25:1.25)
  }
  return {frame:track.frame(d),x,tunnel,monorail}
}

export function signalAt(b:Batch,track:Track,d:number,green=true) {
  const {frame,x,tunnel,monorail}=signalPlacement(track,d)
  frame.batch(b)
  if(monorail){
    // 托架抱住梁底，避开侧面的导向轮、集电轨和稳定轮，不能把灯座悬在梁外。
    b.box(0x59666e,0,-1.513,0,.766,.161,.724,b.m.metal)
    b.box(0x7b858b,x*.5,-1.624,0,x+.39,.211,.429,b.m.metal)
    b.box(0x758289,x,-.817,0,.197,1.56,.258,b.m.metal)
    b.beam(0x687782,[x,-.426,0],[1.28,-1.571,0],.118,b.m.metal)
  }
  const base=tunnel?.165:monorail?-.155:.541
  b.box(0x7d848a,x,base+.128,0,.396,.275,.42)
  b.pole(0x656c70,x,(base+2.865)*.5,0,.12,2.395-base)
  b.soft(0x192331,x,2.98,0,.56,1.38,.26)
  for(let i=0;i<3;i++){
    const y=3.41-i*.43
    const light=i===(green ? 0 : 2)
    const color=light ? (green?0x45ff91:0xff4b30) : 0x25303a
    b.pole(0x111921,x,y,.148,.382,.072,b.m.lit,PI/2)
    b.pole(color,x,y,.19,.298,.05,b.m.flat,PI/2)
    b.box(0x162028,x,y+.188,.23,.412,.035,.24)
    if(light) b.panel(glow(b.m),x,y,.27,1.18,1.18,0,0,color)
  }
  const code=b.m.surface('signal',()=>paint(128,80,c=>{
    c.fillStyle='#f9ffff'
    c.fillRect(0,0,128,80)
    text(c,'S 01',64,42,49,'#162330')
  }))
  b.panel(code,x,2.035,.1,.48,.3)
  b.box(0x242c32,x,2.035,.052,.503,.327,.07)
  b.at()
}


export function liningWidth(gap:number,inside:boolean) {
  // 4.5 米线间距的内侧必须留给邻线单独的隧道，不能照搬外侧半径。
  return inside?Math.min(3.05,gap*.5-.135):3.05
}

const LINING_STEPS=22

/** 洞门横梁下方和两侧立柱之间的拱肩。内缘复用衬砌的所有分段点。
 * 只保留一个半拱模具，转向后按每侧净宽缩放，适用共用洞门和分开的洞门。 */
const spandrels=new WeakMap<Materials,T.BufferGeometry>()
function portalShoulder(m:Materials) {
  const cached=spandrels.get(m)
  if(cached)return cached
  const shape=new T.Shape()
  shape.moveTo(0,6.17)
  for(let i=0;i<=LINING_STEPS/2;i++){
    const angle=i*PI/LINING_STEPS
    shape.lineTo(Math.sin(angle),2.86+Math.cos(angle)*3.076)
  }
  shape.lineTo(1,6.17)
  shape.closePath()
  const geometry=new T.ExtrudeGeometry(shape,{depth:2.08,bevelEnabled:false})
  geometry.translate(0,0,-1.04)
  geometry.name='隧道口拱肩'
  m.extra.push(geometry)
  spandrels.set(m,geometry)
  return geometry
}

/** 以同一里程截面拼接相邻拱壳，弯道和变坡处不再靠重叠盒子填缝。 */
class TunnelLining {
  private xyz:number[]=[]
  private uv:number[]=[]
  private triangles:number[]=[]

  span(track:Track,d:number,opposite:boolean) {
    const count=LINING_STEPS
    const width=count+3
    const bottom=track.line.kind==='monorail'?-1.84:-.52
    for(let i=0;i<3;i++) {
      const meter=d-2+i*2
      const axis=track.frame(meter,opposite)
      const gap=track.gap(meter)
      const start=this.xyz.length/3
      for(let j=-1;j<=count+1;j++){
        const theta=Math.max(0,Math.min(count,j))*PI/count-PI*.5
        const inside=opposite?theta>0:theta<0
        const y=j<0 || j>count?bottom:2.86+Math.cos(theta)*3.076
        const point=axis.local(Math.sin(theta)*liningWidth(gap,inside),y)
        this.xyz.push(point.x,point.y,point.z)
        const perimeter=j<0?0:j>count?16.1:3.34+9.42*j/count
        this.uv.push(perimeter/5.6,meter/5.2)
      }
      if(i===0)continue
      for(let j=0;j+1<width;j++) {
        const a=start-width+j,b=start+j
        this.triangles.push(a,b,a+1,a+1,b,b+1)
      }
    }
  }

  finish(group:T.Group,m:Materials) {
    if(!this.xyz.length)return
    const mesh=new T.BufferGeometry()
    mesh.setAttribute('position',new T.Float32BufferAttribute(this.xyz,3))
    mesh.setAttribute('uv',new T.Float32BufferAttribute(this.uv,2))
    mesh.setIndex(this.triangles)
    mesh.computeVertexNormals()
    const mat=tunnel(m) as T.MeshLambertMaterial
    if(mat.map && mat.map.wrapS!==T.RepeatWrapping) {
      mat.map.wrapS=mat.map.wrapT=T.RepeatWrapping
      mat.map.needsUpdate=true
    }
    const surface=new T.Mesh(mesh,mat)
    surface.name='双线隧道衬砌'
    group.userData.lining=mesh
    group.add(surface)
  }
}

function equipment(b:Batch,track:Track,d:number,opposite:boolean,detail:boolean) {
  const m=b.m
  track.frame(d,opposite).batch(b,track.span(d,4,opposite)*.25)
  const outer=opposite?-1:1
  for(const side of [-1,1]){
    const radius=liningWidth(track.gap(d),side!==outer)
    const walk=radius-1.785
    const x=side*(radius-walk*.5)
    b.box(0x4d575f,x,-.16,0,walk,.44,4.25)
    b.box(0x888d91,x,.09,0,walk,.16,4.26)
    b.box(0x394550,side*(radius-.162),.97,0,.174,.42,4.29)
    b.box(0xeb8b33,side*(radius-.254),1.246,0,.07,.08,4.29)
    b.box(0x1d2836,side*(radius-.109),2.21,0,.073,.12,4.29)
    if(detail && side===outer) {
      b.box(0x7b8189,side*(radius-.31),.921,0,.5,.068,.134)
      b.box(0x7b8189,side*(radius-.089),1.34,0,.065,.98,.134)
    }
  }
  if ((d-2)%12===0) {
    b.box(0xe6fcff,outer*2.813,3.52,0,.17,.128,2.77,m.flat)
    b.box(0x61717a,outer*2.88,3.61,0,.21,.21,2.87)
    b.panel(glow(m),outer*2.72,3.47,1.41,2.63,1.43,0,0,0xb7dcfb)
    b.box(0xb4e3e1,-outer*(liningWidth(track.gap(d),true)-.218),1.95,0,.087,.19,.45,m.flat)
  }
  if ((d-2)%36===0) {
    b.box(0x046e56,outer*2.64,1.7,0,.13,.34,.75,m.flat)
    b.box(0xbff6ba,outer*2.56,1.71,0,.02,.065,.43,m.flat)
    b.box(0xeeeeee,outer*2.79,2.05,0,.1,.39,.2,m.flat)
  }
}

/** 洞口统一跨两条轨道，中央支柱始终落在线间中心，净宽不会小于隧道内壁。 */
function portal(b:Batch,track:Track,d:number,direction:number,opposite:boolean) {
  const separate=track.singlePortal(d)
  if(opposite && !separate)return
  if(separate){
    const ref=track.chainage(d)
    const entry=staggeredTunnels[track.line.id].find(({first,back})=>
      Math.abs(ref-(track.isReturn(opposite)?back:first))<6)!
    d=track.distanceAt(track.isReturn(opposite)?entry.back:entry.first)
  }
  track.frame(d,opposite).batch(b)
  const gap=track.gap(d)
  const narrow=separate && gap<8.72
  const center=separate?0:-gap*.5
  const gapColumn=gap-2*liningWidth(gap,true)
  const span=separate?8.7:gap+8.7
  const lower=track.line.kind==='monorail'?1.34:0
  const shoulder=portalShoulder(b.m)
  for(const other of separate?[opposite]:[false,true]){
    const x=other && !separate?-gap:0
    for(const side of [-1,1]){
      const width=liningWidth(gap,other?side>0:side<0)
      b.shape(shoulder,b.m.lit,0xb6b8b5,x,0,0,width,1,1,0,side<0?PI:0)
    }
  }
  for(const sign of [-1,1]) {
    if(narrow && sign===(opposite?1:-1)){
      const width=Math.min(1.05,gapColumn)
      const x=sign*(liningWidth(gap,true)+width*.5)
      b.box(0xb8bab8,x,2.69,0,width,7.36,2.16)
      for(let i=0;i<7;i++)b.box(i%2?0xf9bd29:0x323d40,x,i*.34+.21,1.1*direction,width*.85,.34,.043)
      continue
    }
    const x=sign>0?3.58:separate?-3.58:-gap-3.58
    b.box(0xb8bab8,x,2.69-lower*.5,0,1.08,7.36+lower,2.1)
    b.box(0xd7d8d1,x,2.73,1.07*direction,1.12,6.65,.17)
    b.box(0x75797c,x+sign*.49,1.52,2.7*direction,.27,4.12,5.43)
    b.box(0x9aa3a3,x+sign*.48,3.64,2.7*direction,.46,.184,5.6)
    if(separate && !narrow){
      // 分开的洞门比单线梁宽。用检修步道封住翼墙与路缘之间的缺口。
      b.box(0x9ea5a4,sign*3.15,-.31,direction*2.85,2.14,.42,5.95)
      b.box(0x969e9e,sign*3.15,-.83,direction*2.85,1.93,.74,5.95)
      for(const h of [.46,1.04])b.box(0x737e85,sign*3.11,h,direction*5.61,2.03,.076,.087)
      for(const side of [2.26,3.15,4.04])b.box(0x74808a,sign*side,.49,direction*5.61,.081,1.18,.081)
    }
    for(let i=0;i<7;i++) b.box(i%2?0xf9bd29:0x323d40,x-sign*.22,i*.34+.21,1.18*direction,.45,.34,.043)
  }
  if(!separate){
    b.box(0x919999,center,2.81-lower*.5,0,gapColumn,6.64+lower,2.13)
    for(const sign of [-1,1]) {
      for(let i=0;i<9;i++) b.box(i%2?0xf3c23b:0x212f38,center,i*.33+.21,1.091*sign,Math.min(gapColumn,.41),.33,.038)
    }
  }
  b.box(0xb4b8b2,center,6.665,0,span,1.42,2.12)
  b.box(0xe2e4dc,center,7.41,0,span+.27,.22,2.46)
  b.box(0x879597,center,6.091,direction*1.14,span,.139,.248)
}

/** 洞口后方的衬砌会从邻线看见，补齐两侧外墙与顶板。窄间距处只占本股的半幅。 */
function portalShell(b:Batch,track:Track,d:number,opposite:boolean){
  const ends=staggeredTunnels[track.line.id]
  if(!ends)return
  const at=track.chainage(d)
  const back=track.isReturn(opposite)
  if(!ends.some(row=>Math.abs(at-(back?row.back:row.first))<90))return
  const gap=track.gap(d)
  const outer=opposite?-1:1
  const inner=liningWidth(gap,true)
  const wall=Math.min(.59,gap*.5-inner)
  track.frame(d,opposite).batch(b,track.span(d,4,opposite)*.25)
  b.box(0x979e99,outer*3.35,2.68,0,.61,7.26,4.27)
  b.box(0xa6aca9,-outer*(inner+wall*.5),2.68,0,wall,7.26,4.27)
  const width=3.74+inner+wall
  b.box(0xb5b7ad,outer*(3.74-width*.5),6.36,0,width,.76,4.29)
  b.box(0x727d7b,outer*3.67,6.36,0,.17,.82,4.32)
}

export function disposeRightOfWay(group:T.Group) {
  const lining=group.userData.lining as T.BufferGeometry|undefined
  lining?.dispose()
  const bank=group.userData.embankment as T.BufferGeometry|undefined
  bank?.dispose()
  const terrain=group.userData.formation as T.Group|undefined
  if(terrain)for(const mesh of terrain.children)if(mesh instanceof T.Mesh)mesh.geometry.dispose()
  const street=group.userData.tramSurface as T.Group|undefined
  if(street)for(const mesh of street.children)if(mesh instanceof T.Mesh)mesh.geometry.dispose()
  group.traverse(object=>{if(object instanceof T.InstancedMesh)object.dispose()})
  group.removeFromParent()
}

/** 路口没有落墩位置时，在两根走行梁下沿曲线补连续纵梁。相邻缺口共用中间一跨。 */
function bridgeJunction(b:Batch,track:Track,roads:RoadSpace,d:number,spacing:number){
  const mono=track.line.kind==='monorail'
  const previous=pierPosition(track,d-spacing,roads,mono)
  const next=pierPosition(track,d+spacing,roads,mono)
  const from=previous?.at??d-spacing*.5
  const to=next?.at??d+spacing*.5
  const steps=Math.ceil((to-from)/4)
  const depth=mono?1.18:.934
  const width=mono?1.26:2.537
  for(let i=0;i<steps;i++){
    const start=from+(to-from)*i/steps
    const end=from+(to-from)*(i+1)/steps
    const mid=(start+end)*.5
    if(track.environment(mid)!=='elevated' || crossingAt(track,mid))continue
    for(const opposite of [false,true]){
      const a=track.frame(start,opposite),c=track.frame(end,opposite)
      const length=Math.hypot(a.x-c.x,a.z-c.z,a.y-c.y)
      const yaw=Math.atan2(a.x-c.x,a.z-c.z)
      const pitch=Math.asin((c.y-a.y)/length)
      b.at((a.x+c.x)*.5,(a.y+c.y)*.5,(a.z+c.z)*.5,yaw,1,pitch)
      const top=mono?-1.462:-1.787
      b.box(0x677c84,0,top-depth*.5,0,width-.252,depth,length+.043)
      for(const y of [top-.064,top-depth+.045])b.box(0x889da2,0,y,0,width,.124,length+.068)
      for(const sign of [-1,1])b.box(0x536973,sign*(width*.5-.098),top-depth*.5,0,.068,depth-.08,.102)
    }
  }
}

/** 等到路网标高和车道宽度就绪后再确定落点，四城共用相同的下穿避让。 */
export function buildPiers(group:T.Group,m:Materials,track:Track,start:number,roads:RoadSpace){
  const from=Math.max(start,track.railStart)
  const to=Math.min(start+BLOCK,track.railEnd)
  if(to<=from)return
  const mono=track.line.kind==='monorail'
  const spacing=mono?24:28
  const b=new Batch(m)
  if(track.line.kind!=='tram')buildBank(group,m,track,from,to-from,roads)
  if(track.line.id==='dl13')shortBridgeSupports(b,track,from,to-from,roads)
  const phase=pierPhase(track,spacing)
  const first=phase+Math.ceil((from-phase)/spacing)*spacing
  for(let d=first;d<to;d+=spacing){
    if(!regularPier(track,d) || crossingAt(track,d))continue
    if(track.coveredStation && Math.abs(d-track.coveredStation.distance)<27)continue
    const sites=pierSites(track,d,roads,mono)
    if(!sites.length){
      bridgeJunction(b,track,roads,d,spacing)
      continue
    }
    for(const site of sites){
      if(site.islandSide){
        const {frame,islandSide}=site
        b.at(frame.x,frame.y,frame.z,frame.yaw)
        const width=track.line.id==='cq6b'?liujiaBetween-3.14:islandWidth
        const x=islandSide*(1.57+width*.5)
        b.box(0x9ca9aa,x,-1.37,0,width+.37,.84,1.72)
        b.box(0x798684,x,-1.76,0,width+.45,.15,1.87)
      }else if(site.platform){
        const {frame,center}=site
        b.at(frame.x,frame.y,frame.z,frame.yaw)
        for(const side of [-1,1]){
          const x=center+side*6.66
          b.box(0xa6b1b2,x,-1.47,0,7.47,.72,1.69)
          b.box(0xc3ccc7,x,-1.124,0,7.62,.21,1.84)
          b.box(0x788786,x,-1.785,0,7.37,.15,1.73)
          b.beam(0x98a5a6,[center+side*2.83,-2.14,0],[center+side*9.68,-1.424,0],.82)
        }
      }
      if(mono){
        monorailPier(b,track,site,roads)
        continue
      }
      const {at,frame,center,gap,columns}=site
      const fallback=Math.max(12,track.drop(at)+13)
      const left=center+Math.min(-gap*.5-1.56,...columns.map(x=>x-1.49))
      const right=center+Math.max(gap*.5+1.56,...columns.map(x=>x+1.49))
      b.at(frame.x,frame.y,frame.z,frame.yaw)
      b.box(0x949e9d,(left+right)*.5,-2.14,0,right-left,.91,1.73)
      for(const offset of columns){
        const depth=roads.columnDepth(frame,center+offset,2.36,fallback)
        b.box(0x949e9d,center+offset,-2.36-depth*.5,0,2.35,depth,1.76)
      }
    }
  }
  b.finish(group)
}

export function buildRightOfWay(m:Materials,track:Track,start:number,detail:boolean,night=false) {
  const group=new T.Group()
  group.userData.night=night
  group.userData.trackStart=start
  const first=Math.max(start,track.railStart)
  const last=Math.min(start+BLOCK,track.railEnd)
  if(first>=last)return group
  const b=new Batch(m)
  const lining=new TunnelLining()
  const nearPoles=new Batch(m)
  buildFootbridges(b,track,first,last-first,detail)
  const monorail=track.line.kind==='monorail'
  const ends=track.line.kind==='tram'?tramEnds(track):undefined
  if(ends){
    const street=new T.Group()
    const from=Math.max(start,ends.first.cut)
    const to=Math.min(start+BLOCK,ends.last.cut)
    if(to<=from)return group
    tramRoadSurface(track,from,to-from).add(street,m,night)
    for(const end of [ends.first,ends.last]){
      if(end.cut!==from && end.cut!==to)continue
      terminalSurface(track,end).add(street,m,night)
      wireEnd(b,track,end)
    }
    const rails=tramRails(track,from,to-from,intersections[track.line.id])
    const steel=new T.Mesh(rails.steel,outdoorSurface(m,'steel',true))
    const bed=new T.Mesh(rails.deck,outdoorSurface(m,'tram',true))
    steel.name='电车钢轨和接触线'
    bed.name='电车铺装和防护边线'
    steel.receiveShadow=bed.receiveShadow=true
    steel.castShadow=bed.castShadow=detail
    street.add(steel,bed)
    if(track.line.id==='dl202'){
      const piers=new Batch(m)
      tramPiers(piers,track,start,BLOCK)
      avenueLamps(b,track,start,BLOCK,night)
      piers.finish(street)
      for(const object of street.children){
        if(object instanceof T.InstancedMesh)object.name='202 路独立高架桥墩'
      }
    }
    group.userData.tramSurface=street
    group.add(street)
  }
  if(first===track.railStart)stopBlock(b,track,first,-1)
  if(last===track.railEnd)stopBlock(b,track,last,1)
  for(let d=first+2;d<last;d+=4){
    if(ends){
      if(d-2>=ends.first.cut && d+2<=ends.last.cut)tramRoad(b,nearPoles,track,d,detail)
      continue
    }
    const env=track.environment(d)
    const neighbor=track.environment(d,true)
    const divided=track.divided(d)
    const enclosed=env==='tunnel' && neighbor==='tunnel'
    const gap=track.gap(d)
    const platform=track.platform(d,2)
    if(monorail && enclosed){
      // 跨座式单轨没有普通双轨的道床，洞底须另铺底板，避免从两梁之间看见洞外地形。
      const length=Math.max(track.span(d),track.span(d,4,true))
      track.deckFrame(d).batch(b,length*.25)
      b.box(0x525b5d,-gap*.5,-1.79,0,gap+6.32,.37,4.32)
      for(const x of [0,-gap]){
        b.box(0x737b79,x,-1.561,0,1.23,.196,1.83)
      }
    }
    if(!monorail && !divided){
      // 岛式站台前两轨渐宽，弯道外股可能比参考轴多走数十厘米。
      // 共用桥面板和箱梁都要覆盖较长的一股，接缝不能在外股下方张开。
      const axis=track.isReturn()
      const length=track.span(d,4,axis)
      const elevated=env==='elevated' || neighbor==='elevated'
      const stretch=elevated && length>0?Math.max(1,track.span(d,4,!axis)/length):1
      track.deckFrame(d).batch(b,length*.25)
      b.box(enclosed?0x444953:0x878e8f,-gap/2,-.63,0,gap+4.72,.61,4.23*stretch,enclosed?m.lit:outdoorSurface(m,'bed'))
      if(!enclosed){
        b.box(0x747c7c,-gap/2,-.314,1.81,gap-.72,.025,.048)
        if(!platform || platform.right) {
          b.box(0x4a5355,-gap/2,-.257,0,.244,.09,4.07)
          b.box(0x878b8a,-gap/2,-.205,0,.203,.033,3.87)
        }
        b.box(0x979e9f,-gap/2,-1.34,0,gap+3.41,.94,4.27*stretch)
      }
    }
    if(env==='ground' && neighbor==='ground' && !divided)groundSpan(b,track,d)
    if(!enclosed && (track.canopy(d) || track.canopy(d,true)))coveredSpan(b,track,d)
    for (const opposite of [false,true]) {
      const kind=opposite?neighbor:env
      const underground=kind==='tunnel'
      if(divided && !monorail){
        track.frame(d,opposite).batch(b,track.span(d,4,opposite)*.25)
        const top=underground?m.lit:outdoorSurface(m,'bed')
        b.box(underground?0x444953:0x878e8f,0,-.63,0,4.86,.61,4.23,top)
        b.box(0x9ca5a3,0,-1.34,0,3.54,.94,4.28)
      }
      if(monorail)monorailBeam(b,track,d,opposite,detail,underground?m.lit:outdoorSurface(m,'bed'))
      else rails(b,track,d,opposite,underground || track.canopy(d,opposite),detail)
      if (underground) {
        if (!platform) {
          lining.span(track,d,opposite)
          equipment(b,track,d,opposite,detail)
          portalShell(b,track,d,opposite)
        }
        if(track.environment(d-4,opposite)!=='tunnel')portal(b,track,d-2,1,opposite)
        if(track.environment(d+4,opposite)!=='tunnel')portal(b,track,d+2,-1,opposite)
      } else if(!monorail){
        const opening=turnoutSide(track.line.id,track.chainage(d),track.isReturn(opposite))
        if(opening!=='outer'){
          if(!platform || !platform.right)boundary(b,track,d,opposite?-1:1,detail)
          if((d-2)%28===0 && !platform && !track.canopy(d,opposite))overhead(opposite?b:nearPoles,track,d,opposite)
        }
        if(divided && !platform && opening!=='inner')boundary(b,track,d,opposite?1:-1,detail,opposite)
      }
    }
    if((d-2)%420===0 && !track.platform(d,62)){
      signalAt(monorail && env!=='tunnel'?nearPoles:b,track,d)
    }
  }
  b.finish(group)
  lining.finish(group,m)
  const posts=nearPoles.finish(new T.Group())
  if(posts.children.length) {
    group.userData.foregroundPoles=posts
    group.add(posts)
  }
  return group
}

export function concreteApron(b:Batch,x:number,y:number,z:number,w:number,h:number,d:number) {
  b.box(0xe4e1d9,x,y,z,w,h,d,concrete(b.m))
}
