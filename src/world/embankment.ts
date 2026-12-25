import * as T from 'three'
import {Batch,type Materials,smooth} from './primitives'
import type {Track} from './track'
import type {RoadSpace} from './viaduct'
import {bishanCut,skewEnds,firstTunnelEnd,returnTunnelEnd} from './paired-track'
import {approachSlope} from './approach-slope'
import {aidaFill} from './portal-fill'
import {slopePlants} from './vegetation'

/** 格构梁的所有端点和护坡网格共用同一排顶点，两端在接近桥台处降低。 */
function slopeGrid(batch:Batch,ribs:T.Vector3[][]){
  const beam=(a:T.Vector3,b:T.Vector3,color:number,thickness:number)=>{
    const x=a.x-b.x,z=a.z-b.z
    const length=a.distanceTo(b)
    batch.at((a.x+b.x)*.5,(a.y+b.y)*.5,(a.z+b.z)*.5,Math.atan2(x,z),1,Math.asin((b.y-a.y)/length))
    batch.box(color,0,0,0,thickness,thickness,length+.031)
  }
  for(const [i,row] of ribs.entries()){
    if(i>0){
      const prev=ribs[i-1]
      for(let j=0;j<=3;j++)beam(prev[j],row[j],0xa4a399,j===0?.235:.153)
      beam(prev[3].clone().setY(prev[3].y+1.07),row[3].clone().setY(row[3].y+1.07),0x637777,.072)
    }
    if(i%2!==0)continue
    for(let j=1;j<=3;j++)beam(row[j-1],row[j],0xa5a498,.153)
    const p=row[3]
    batch.at()
    batch.pole(0x637777,p.x,p.y+.54,p.z,.084,1.121)
  }
}

/** 大坪和郑家院子洞外的双线落在连续槽底上。沿出洞方向逐渐收低挡墙，
 * 外侧是长江二路和新溉大道，不能把普通高架的横梁和桥墩放进车道。 */
function monorailCut(b:Batch,track:Track,d:number,range:[number,number]){
  const [begin,end]=range
  const gap=track.gap(d)
  const mid=-gap*.5
  track.deckFrame(d).batch(b,track.span(d)*.25)
  b.box(0x9a9c98,mid,-1.815,0,gap+5.28,.42,4.24)
  b.box(0x737c7c,mid,-1.594,0,.37,.036,4.18)
  for(const x of [0,-gap]){
    b.box(0xb8bab7,x,-1.561,0,1.31,.196,2.1)
    b.box(0x4d5658,x,-1.50,0,.941,.103,1.48)
  }
  const color=track.line.id==='cq2'?0x999e96:0xa7a7a4
  for(const side of [-1,1]){
    const edge=(where:number)=>{
      const progress=smooth((track.chainage(where)-begin)/(end-begin))
      const height=3.94-4.72*progress
      const x=-track.gap(where)*.5+side*(track.gap(where)*.5+2.65)
      return {point:track.deckFrame(where).local(x,height),height}
    }
    const a=edge(d-2),c=edge(d+2)
    const length=a.point.distanceTo(c.point)
    const center=a.point.clone().lerp(c.point,.5)
    const yaw=Math.atan2(a.point.x-c.point.x,a.point.z-c.point.z)
    const pitch=Math.asin((c.point.y-a.point.y)/length)
    const depth=(a.height+c.height)*.5+Math.max(3,track.drop(d)+.5)
    b.at(center.x,center.y,center.z,yaw,1,pitch)
    b.box(color,0,-depth*.5,0,.45,depth,length+.36)
    b.box(0xbec1bc,0,-.055,0,.55,.189,length+.08)
    b.box(0x79817f,-side*.22,-depth*.5,0,.047,depth-.14,.066)
    // 路侧实拍有黑色竖栏，透过栏杆仍能看见车辆和街树。
    const n=Math.max(2,Math.round(length/.22))
    for(let i=0;i<n;i++)b.box(0x41494b,0,.644,(i/n-.5)*length,.037,1.26,.039)
    for(const y of [.22,1.22])b.box(0x333e40,0,y,0,.092,.084,length+.044)
    b.at()
    b.box(0x364143,center.x,center.y+.64,center.z,.097,1.34,.097)
  }
}

/** 下沉区间从挡墙进入平顶站房。侧站台以外收回到轨旁，保留接触网、检修道和信号净空。 */
export function groundSpan(b:Batch,track:Track,d:number){
  const stop=track.nearest(d)
  const offset=Math.abs(d+track.trainLength*.5-stop.distance)-track.trainLength*.5
  const gap=track.gap(d)
  const mid=-gap*.5
  const mono=track.line.kind==='monorail'
  const cutting=track.cutting(d)
  if(mono && cutting){
    monorailCut(b,track,d,cutting)
    return
  }
  const sidePlatform=stop.right?smooth((34-offset)/14):0
  const width=gap+3.99+13.44*sidePlatform
  track.deckFrame(d).batch(b,track.span(d)*.25)
  const top=mono?-1.77:-.88
  b.box(0x958e7c,mid,top-.178,0,width,.366,4.24)
  if(mono){
    for(const x of [0,-gap]){
      b.box(0x989d99,x,-1.654,0,1.31,.362,2.1)
      b.box(0x616d71,x,-1.5,0,.941,.103,1.48)
    }
  }
  if(sidePlatform>0){
    for(const side of [-1,1]){
      b.box(0xa6a7a0,mid+side*(gap*.5+1.91+sidePlatform*3.19),top*.5,0,
        sidePlatform*6.37,-top+.08,4.21)
    }
  }
  if(!cutting)return
  // 相邻四米构件共用端点，坡顶栏杆和压顶沿挡墙的真实斜率铺设。
  const section=(where:number,side:number)=>{
    const at=track.chainage(where)
    const end=Math.min(at-cutting[0],cutting[1]-at)
    // 向家岗以北两座隧道中间地势较低，越近洞门挡墙越高。
    const depth=track.line.id==='cq6'?4.25-smooth(end/38)*1.15:1.88+smooth(end/22)*2.46
    const frame=track.deckFrame(where)
    const gap=track.gap(where)
    const beyond=Math.abs(where+track.trainLength*.5-stop.distance)-track.trainLength*.5
    const platform=stop.right?smooth((34-beyond)/14):0
    const x=-gap*.5+side*(gap*.5+3.61+5.23*platform)
    return {p:frame.local(x,depth),depth}
  }
  for(const side of [-1,1]){
    const a=section(d-2,side),z=section(d+2,side)
    const center=a.p.clone().lerp(z.p,.5)
    const length=a.p.distanceTo(z.p)
    const yaw=Math.atan2(a.p.x-z.p.x,a.p.z-z.p.z)
    const pitch=Math.asin((z.p.y-a.p.y)/length)
    const depth=(a.depth+z.depth)*.5
    b.at(center.x,center.y,center.z,yaw,1,pitch)
    b.box(0x939c95,0,-depth*.5-1.42,0,.61,depth+2.86,length+.48)
    b.box(0xc5c8bb,0,0,0,.84,.19,length+.105)
    b.box(0x75837d,-side*.3,-depth*.5-.43,1.66,.32,depth+1,.32)
    b.box(0x748179,-side*.59,-depth-.84,0,2.1+sidePlatform*1.7,.78,length+.45)
    b.at()
    for(const h of [.67,1.11]){
      b.beam(0x63767b,[a.p.x,a.p.y+h,a.p.z],[z.p.x,z.p.y+h,z.p.z],.083)
    }
    for(const p of [a.p,center])b.box(0x526265,p.x,p.y+.58,p.z,.078,1.11,.078)
  }
}

/** 9 号线悦港大道两幅车道间的弧形隔声屏。两侧留透光带，
 * 丛岩寺南侧靠近洞口的位置两片罩棚在双线中间留缝。 */
function yuegangScreen(b:Batch,track:Track,d:number){
  const at=track.chainage(d)
  const gap=track.gap(d)
  const mid=-gap*.5
  const half=gap*.5+3.1
  const opening=at>=37882 && at<37978
  track.deckFrame(d).batch(b,Math.max(track.span(d),track.span(d,4,true))*.25)
  for(const side of [-1,1]){
    const edge=mid+side*half
    b.box(0x989f9d,edge,.24,0,.22,2.12,4.18)
    b.box(0x89b4c3,edge,2.76,0,.084,2.97,4.17,b.m.glass)
    b.box(0xa6afaf,edge,4.56,0,.18,.69,4.18)
    for(const y of [1.32,2.93,4.16])b.box(0x606f73,edge,y,0,.18,.115,4.19)
    for(const z of [0,1.85]){
      b.box(0x6a797e,edge,2.12,z,.235,5.63,.133)
    }
    for(const sign of [-1,1]){
      b.beam(0x707d80,[edge,1.37,sign*1.93],[edge,4.13,-sign*1.93],.066)
    }
    // 沿椭圆断面拼接罩棚和内侧横肋，接触线从两侧拱架下方悬吊。
    const range=opening?1.415:Math.PI*.5
    const point=(angle:number)=>({x:mid+side*half*Math.cos(angle),y:4.85+2.96*Math.sin(angle)})
    let a=point(0)
    for(let j=1;j<=6;j++){
      const c=point(range*j/6)
      const x=(a.x+c.x)*.5,y=(a.y+c.y)*.5
      const length=Math.hypot(c.x-a.x,c.y-a.y)
      const turn=Math.atan2(c.y-a.y,c.x-a.x)
      b.box(0xc4cbca,x,y,0,length+.035,.135,4.22,b.m.lit,0,0,turn)
      b.box(0x738084,x,y-.085,1.85,length+.047,.178,.124,b.m.lit,0,0,turn)
      a=c
    }
    b.box(0x627275,a.x,a.y-.06,0,.112,.166,4.22)
    b.box(0x6a7779,mid+side*gap*.5,6.51,1.83,.07,1.72,.092)
    b.box(0xe4f6ef,mid+side*3.85,6.23,.13,.115,.08,2.37,b.m.flat)
  }
}

/** 有顶的高架、车站通道和过江引桥仍保留两侧天光，不能一律套上圆形隧道。 */
export function coveredSpan(b:Batch,track:Track,d:number){
  const station=track.nearest(d)
  const fromCenter=Math.abs(d+track.trainLength*.5-station.distance)
  if(station.enclosedHall && fromCenter<track.trainLength*.5+18)return
  const gap=track.gap(d)
  const right=track.canopy(d)
  const left=track.canopy(d,true)
  const full=right && left
  const mid=full?-gap*.5:right?0:-gap
  const platform=station.right && fromCenter<track.trainLength*.5+26
  if(full && !platform && track.line.id==='cq9' && track.chainage(d)>37870){
    yuegangScreen(b,track,d)
    return
  }
  const half=(full?gap*.5:0)+(platform?8.85:3.26)
  track.deckFrame(d).batch(b,track.span(d)*.25)
  b.box(0xc3cfcc,mid,7.17,0,2*half+.37,.22,4.416)
  b.box(0x6a8086,mid,6.977,1.89,2*half+.24,.23,.186)
  if(track.line.city!=='qd' && track.line.kind!=='monorail'){
    for(const x of full?[0,-gap]:[mid]){
      b.box(0x727d7b,x,6.31,1.89,.072,1.32,.081)
      b.box(0x454e4f,x,5.79,1.89,.099,.149,.112)
    }
  }
  for(const side of [-1,1]){
    const x=mid+side*half
    b.box(0x95afb3,x,3.8,0,.079,6.28,4.285,b.m.glass)
    b.box(0x84959b,x,3.04,1.88,.18,7.96,.21)
    b.box(0xa4adac,x,-.16,0,.38,1.76,4.22)
    b.box(0x70858b,x,3.99,0,.117,.099,4.25)
    b.box(0x667e82,x,6.81,0,.22,.38,4.3)
    b.box(0xe4f6ef,x-side*.35,6.69,.55,.124,.088,2.43,b.m.flat)
    if(!platform)b.box(0x75838a,x-side*.84,-.81,0,1.89,.48,4.23)
  }
}

/** 靠近道路时收窄坡脚，改用石砌挡墙。轨面标高不动，最外层埋进实际地形。 */
function bankEdge(track:Track,d:number,side:number,roads:RoadSpace,spread:number){
  const frame=track.deckFrame(d)
  const gap=track.gap(d)
  const center=-gap*.5
  const station=track.nearest(d)
  const offset=Math.abs(d+track.trainLength*.5-station.distance)-track.trainLength*.5
  const platform=station.right?smooth((34-offset)/14):0
  const shoulder=gap*.5+1.91+platform*6.72
  const point=(width:number)=>frame.local(center+side*width,0)
  const high=frame.y-(track.line.kind==='monorail'?1.91:1.08)
  const soil=(width:number)=>{
    const p=point(width)
    const value=roads.elevation(p.x,p.z)
    return Number.isFinite(value)?value:frame.y-track.drop(d)
  }
  const height=Math.max(.35,high-soil(shoulder))
  const reach=shoulder+.23+spread*Math.min(5.57,height*1.35+.32)
  let width=reach
  // 先从路堤中心向外探测。只检查最外侧一点会漏掉正好被跨过的窄路。
  for(let offset=0;offset<=reach+.5;offset+=.5){
    const p=point(Math.min(offset,reach))
    if(!roads.occupied(p.x,p.z,high,1.05))continue
    width=Math.max(0,offset-.8)
    break
  }
  const crest=Math.min(shoulder,Math.max(0,width-.16))
  const upper=point(crest)
  const foot=point(width)
  const depth=Math.max(.45,high-Math.min(soil(width),soil(crest))+.73)
  upper.y=high
  foot.y=high-depth
  return {upper,foot,depth,grass:smooth((width-crest-.4)/1.84)}
}

function slopeMaterial(m:Materials){
  const key='railway-earthworks'
  let material=m.textures.get(key)
  if(material)return material
  material=new T.MeshLambertMaterial({vertexColors:true,side:T.DoubleSide})
  material.customProgramCacheKey=()=>key
  const rock=m.image('/world/materials/slope.webp',true)
  material.onBeforeCompile=shader=>{
    shader.uniforms.rock={value:rock}
    shader.vertexShader='varying vec2 slopeMeters;\n'+shader.vertexShader.replace('#include <begin_vertex>',`
      #include <begin_vertex>
      slopeMeters=uv;`)
    shader.fragmentShader='varying vec2 slopeMeters; uniform sampler2D rock;\n'+shader.fragmentShader
      .replace('#include <color_fragment>',`
        #include <color_fragment>
        vec2 st=slopeMeters;
        vec3 surface=texture2D(rock,st/4.83).rgb;
        float soil=texture2D(rock,st/13.7).g;
        float masonry=1.-smoothstep(.0,.038,diffuseColor.g-diffuseColor.r);
        vec2 brick=vec2(st.x/1.26+floor(st.y/.55)*.5,st.y/.55);
        vec2 seam=abs(fract(brick+.5)-.5);
        vec2 aa=max(vec2(.006),fwidth(brick)*.7);
        vec2 face=smoothstep(vec2(.011,.026)-aa,vec2(.011,.026)+aa,seam);
        float relief=mix(1.,.72+.28*face.x*face.y,masonry*(1.-smoothstep(.12,.6,aa.y)));
        diffuseColor.rgb*=clamp(.65+.85*surface+soil*.46,.68,1.29)*relief;`)
  }
  m.textures.set(key,material)
  return material
}

/** 地面铁路用封闭的截面接到桥台。相邻区块在同一里程取样，不会露出横向断口。 */
export function bankGeometry(track:Track,start:number,meters:number,roads:RoadSpace){
  const vertices:number[]=[],colors:number[]=[],uv:number[]=[],indices:number[]=[]
  const vertex=(p:T.Vector3,at:number,v:number,tint:T.Color)=>{
    vertices.push(p.x,p.y,p.z)
    colors.push(tint.r,tint.g,tint.b)
    uv.push(at,v)
  }
  const rock=new T.Color(0x9b9587)
  const turf=new T.Color(0x839951)
  const isGround=(d:number)=>d>=track.railStart && d<=track.railEnd && track.environment(d,track.isReturn())==='ground'
  const ends=skewEnds[track.line.id]
  function slice(d:number){
    const at=track.chainage(d)
    const k=vertices.length/3
    // 桥头前十米从草坡逐渐过渡到直立的石砌翼墙，避免路基以绿色三角面截止。
    let spread=1
    for(let offset=2;offset<=10;offset+=2){
      if(isGround(d-offset) && isGround(d+offset))continue
      spread=smooth((offset-2)/10)
      break
    }
    for(const side of [-1,1]){
      // 以正向边缘为基准，反向边缘在桥头附近平滑移到各自的里程，端墙随之斜交。
      let where=d
      if(ends && track.isReturn(side<0)){
        for(const end of ends){
          const away=Math.abs(at-end.forward)
          if(away>=36)continue
          const shift=(end.back-end.forward)*smooth(1-away/36)
          where=track.distanceAt(at+shift)
        }
      }
      const {upper,foot,depth,grass}=bankEdge(track,where,side,roads,spread)
      const tone=rock.clone().lerp(turf,grass)
      tone.multiplyScalar(.94+.05*Math.sin(upper.x*.16+upper.z*.21))
      vertex(upper,at,0,tone.clone().multiplyScalar(.69))
      const face=upper.clone().lerp(foot,.65)
      vertex(face,at,depth*.65,tone)
      vertex(foot,at,depth,tone.clone().multiplyScalar(.63))
    }
    return k
  }
  function abutment(edge:number){
    // 端墙独立法线和横向砌块分缝。横断面不能复用沿里程的纹理坐标。
    const offset=vertices.length/3
    const left=new T.Vector3().fromArray(vertices,edge*3)
    const right=new T.Vector3().fromArray(vertices,(edge+3)*3)
    const width=left.distanceTo(right)
    for(let i=0;i<6;i++){
      const point=new T.Vector3().fromArray(vertices,(edge+i)*3)
      const u=uv[edge*2]+(i<3?0:width)
      vertex(point,u,left.y-point.y,rock.clone().multiplyScalar(i%3===2?.62:1.04))
    }
    indices.push(offset,offset+3,offset+1,offset+1,offset+3,offset+4,
      offset+1,offset+4,offset+2,offset+2,offset+4,offset+5)
  }
  let previous=-1
  for(let a=start;a<start+meters;a+=2){
    const b=a+2
    const here=isGround(a)
    const next=isGround(b)
    if(!here && !next){previous=-1;continue}
    let begin=a,end=b
    if(here!==next){
      let lo=a,hi=b
      for(let j=0;j<10;j++){
        const mid=(lo+hi)*.5
        if(isGround(mid)===here)lo=mid
        else hi=mid
      }
      if(here)end=hi
      else begin=lo
    }
    const p=previous<0?slice(begin):previous
    const q=slice(end)
    if(begin===track.railStart)abutment(p)
    if(end===track.railEnd)abutment(q)
    for(const slot of [0,1,3,4]){
      const x=p+slot,y=q+slot
      if(slot<3)indices.push(x,x+1,y,y,x+1,y+1)
      else indices.push(x,y,x+1,y,y+1,x+1)
    }
    if(!here || !next)abutment(here?q:p)
    previous=next?q:-1
  }
  if(!indices.length)return
  const geo=new T.BufferGeometry()
  geo.setAttribute('position',new T.Float32BufferAttribute(vertices,3))
  geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  geo.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

export function buildBank(group:T.Group,m:Materials,track:Track,start:number,meters:number,roads:RoadSpace){
  // 山坡以稀疏等高点插值。双洞出口及分离式路堑的侧墙沿各自的地面收口。
  const liujia=track.line.id==='cq6'
  const aida=track.line.id==='dl13'
  if(track.line.id==='cqbt' || track.line.id==='cq18' || liujia || aida){
    const batch=new Batch(m)
    const shape=aida?aidaFill(track,start,meters,roads):approachSlope(track,start,meters,roads)
    if(shape){
      const formation=new T.Group()
      const soil=new T.Mesh(shape.geometry,slopeMaterial(m))
      soil.name='洞口覆土和路堑护坡'
      soil.receiveShadow=true
      formation.add(soil)
      slopePlants(formation,m,shape.plants,group.userData.night,shape.seed)
      for(const rows of shape.lattice)slopeGrid(batch,rows)
      group.userData.formation=formation
      group.add(formation)
    }
    for(let d=start+2;d<start+meters;d+=4){
      const s=track.chainage(d)
      const cut=track.line.id==='cqbt' && s>=bishanCut[0] && s<bishanCut[1]
      const portal=liujia?s>=5406 && s<=5506:track.line.id==='cq18' && s>=returnTunnelEnd-90 && s<firstTunnelEnd
      if(!cut && !portal)continue
      for(const opposite of [false,true]){
        const back=track.isReturn(opposite)
        if(cut?!back:track.environment(d,opposite)!=='tunnel')continue
        const f=track.frame(d,opposite)
        const soil=roads.elevation(f.x,f.z)
        if(!Number.isFinite(soil) || soil>=f.y+6.6)continue
        const depth=Math.max(1.9,f.y-soil+2.6)
        f.batch(batch,track.span(d,4,opposite)*.25)
        batch.box(0x888d81,0,-.8-depth*.5,0,7.23,depth,4.37)
        if(cut){
          batch.box(0x92978a,0,-.74,0,7.05,1.35,4.3)
          for(const side of [-1,1])batch.box(0xc3bfb0,side*3.29,-.16,0,.37,.45,4.22)
        }
      }
    }
    batch.finish(group)
  }
  const geometry=bankGeometry(track,start,meters,roads)
  if(!geometry)return
  const bank=new T.Mesh(geometry,slopeMaterial(m))
  bank.name='铁路填方路堤和挡墙'
  bank.receiveShadow=true
  group.userData.embankment=geometry
  group.add(bank)
}
