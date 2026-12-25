import {DoubleSide,ShaderMaterial} from 'three'
import type {Batch,XYZ,Materials} from './primitives'
import {atmosphere,landscapeHaze} from './weather'
import type {Edge,Pavement,Road} from './roads'
import {STREET_GRID,STREET_DECK_DEPTH,type JunctionSheet,type Roadbed,type StreetMouth} from './road-plan'
import {roadOpacity,roadPose} from './road-flow'

export const JUNCTION_KERB=.147

/** 同一条路的路缘在直段、转角和尽端使用同一种石材。 */
export function kerbTone(rank:number){
  return rank>=3?.435:rank>0?.37:.25
}

function junctionGuard(base:Pavement,trim:Batch,a:Edge,b:Edge,caps:number){
  base.strip(a,b,.08,.12,.765,.567,.48,.567,.08,caps)
  // 护栏柱子沿实际分段插值。小于半米的弧边留给相邻长边，避免柱子挤成块。
  const length=b.distance-a.distance
  if(length<.56)return
  const posts=Math.max(1,Math.ceil(length/3.15))
  for(let n=0;n<posts;n++){
    const end=(n===0 && (caps&1)) || (n===posts-1 && (caps&2))
    const t=(n+.5)/posts
    const x=a.x+(b.x-a.x)*t+.136*(a.rightX+(b.rightX-a.rightX)*t)
    const z=a.z+(b.z-a.z)*t+.136*(a.rightZ+(b.rightZ-a.rightZ)*t)
    trim.opacity=roadOpacity(a,b,t)
    trim.box(0x818b93,x,a.y+(b.y-a.y)*t+.44,z,.089,.793,.083,trim.m.metal)
    if(end)trim.box(0xf1bd51,x,a.y+(b.y-a.y)*t+.804,z,.102,.069,.096,trim.m.flat)
  }
  trim.opacity=1
}

/** 护栏跨过步道口时只截去入口这一段。水平位置、标高、墙深与原斜边按相同比例插值。 */
function walkEntrance(base:Pavement,trim:Batch,a:Edge,b:Edge,opening:[number,number],
  firstDepth:number,lastDepth:number,crest:number,tone:number,caps:number,withGuard:boolean,returns:number){
  const [start,stop]=opening
  if(start<0 || start>=stop || stop>1)throw new Error('步道开口超出路缘')
  const section=(t:number):Edge=>({
    x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,z:a.z+(b.z-a.z)*t,
    rightX:a.rightX+(b.rightX-a.rightX)*t,rightZ:a.rightZ+(b.rightZ-a.rightZ)*t,
    coverage:(a.coverage??1)*(1-t)+(b.coverage??1)*t,
    half:0,distance:t*b.distance,junction:1,
  })
  const from=start?section(start):a
  const to=stop<1?section(stop):b
  const left=firstDepth+(lastDepth-firstDepth)*start
  const right=firstDepth+(lastDepth-firstDepth)*stop
  if(start>0){
    base.loweredKerb(a,from,0,JUNCTION_KERB,crest,-firstDepth,tone,-left,0,(returns&1)|2)
    if(withGuard)junctionGuard(base,trim,a,from,(caps&1)|2)
  }
  base.skirt(from,to,0,0,left,right)
  if(stop<1){
    base.loweredKerb(to,b,0,JUNCTION_KERB,crest,-right,tone,-lastDepth,0,(returns&2)|1)
    if(withGuard)junctionGuard(base,trim,to,b,(caps&2)|1)
  }
}

/** 路缘只包住路口外沿。顶面向外展开，路口内部没有端墙、挡车柱或横向白条。 */
export function addJunctions(base:Pavement,patch:JunctionSheet,low:boolean,trim:Batch,margins?:number[]){
  const {points,faces,sides,soffit}=patch
  const openings=patch.walkCuts && new Map<number,[number,number]>(
    patch.walkCuts.map(([side,from,to])=>[side,[from/10000,to/10000]]))
  const lowered=patch.curbCuts && new Map<number,[number,number]>(
    patch.curbCuts.map(([side,from,to])=>[side,[from/10000,to/10000]]))
  const closures=patch.kerbEnds && new Map(patch.kerbEnds)
  const head=base.xyz.length/3
  for(let i=0;i<points.length;i+=7){
    const code=points[i+6]&511
    const fade=(points[i+6]>>9)&255
    const taper=((points[i+6]>>17)&63)/63
    const shadow=(points[i+6]>>23)/31
    if(fade){
      base.coverage??=[]
      base.coverage[base.xyz.length/3]=1-fade/255
    }
    if(shadow){
      base.portalShade??=[]
      base.portalShade[base.xyz.length/3]=shadow
    }
    base.xyz.push(points[i]/STREET_GRID,points[i+1]*.001,points[i+2]/STREET_GRID)
    base.uv.push(points[i+3]*.01,points[i+4]*.01)
    const marking=code&1 ? 1 : taper
    base.lanes.push(points[i+5]*.01,((code&63)>>1)-10,(code>>6)-1,marking)
  }
  // 负权重表示两条街道间共用铺装的步行带。材质等级仍沿用原街道，
  // 否则从沥青插值到步道会经过土路的等级，在两侧留下不规则的黄边。
  for(const id of patch.walkNodes??[]){
    const start=(id+head)*4
    base.lanes[start+3]=-1
  }
  if(patch.paint?.length){
    const paint=base.paint??=[]
    for(let i=0;i<patch.paint.length;i+=5){
      const start=(head+patch.paint[i])*4
      const role=patch.paint[i+4]
      if(role===4){
        // 以主路车道宽为横向单位。末两项 1、0 只在完整的合流区三角面上同时成立。
        paint[start]=patch.paint[i+1]/patch.paint[i+3]
        paint[start+1]=patch.paint[i+2]*.01
        paint[start+2]=1
        paint[start+3]=0
        continue
      }
      paint[start]=patch.paint[i+1]*.01
      paint[start+1]=patch.paint[i+2]*.01
      paint[start+2]=patch.paint[i+3]*(role===2?-.01:.01)
      paint[start+3]=role===3?-1:1
    }
  }
  for(const index of faces)base.indices.push(index+head)

  // 上下层匝道在桥头会相接，下方封板必须和实际路面用相同的三角形。
  if(soffit.length){
    const bottom=new Int32Array(points.length/7).fill(-1)
    for(const face of soffit){
      for(let j=0;j<3;j++){
        const id=faces[face*3+j]
        if(bottom[id]===-1){
          bottom[id]=base.kerb.length/3
          const opacity=base.coverage?.[head+id]
          if(opacity!==undefined)(base.edgeCoverage??=[])[bottom[id]]=opacity
          base.kerb.push(points[id*7]/STREET_GRID,points[id*7+1]*.001-STREET_DECK_DEPTH,points[id*7+2]/STREET_GRID)
          base.shade.push(.175,.191,.2)
        }
        base.walls.push(bottom[id])
      }
    }
  }

  // 同一弯道两个相邻路缘段共享外法线。分岔处不再分别向横街中间伸出护栏。
  const normals=new Float32Array(points.length/7*2)
  for(let i=0;i<sides.length;i+=5){
    const a=sides[i],b=sides[i+1]
    const x=points[7*b]-points[7*a],z=points[7*b+2]-points[7*a+2]
    const size=Math.max(1,Math.hypot(x,z))
    normals[2*a]+=z/size
    normals[2*a+1]-=x/size
    normals[2*b]+=z/size
    normals[2*b+1]-=x/size
  }
  for(let i=0;i<normals.length;i+=2){
    const dx=normals[i],dz=normals[i+1]
    const length=Math.max(.45,Math.hypot(dx,dz))
    normals[i]=Math.round(1000*dx/length)*.001
    normals[i+1]=Math.round(1000*dz/length)*.001
  }
  for(let i=0;i<(patch.normals?.length??0);i+=3){
    const id=patch.normals[i]
    normals[id*2]=patch.normals[i+1]*.001
    normals[id*2+1]=patch.normals[i+2]*.001
  }
  function corner(id:number):Edge{
    return {x:points[7*id]/STREET_GRID,y:points[7*id+1]*.001,z:points[7*id+2]/STREET_GRID,
      coverage:base.coverage?.[head+id],
      rightX:normals[id*2],rightZ:normals[id*2+1],half:0,distance:0,junction:1}
  }
  for(let i=0;i<sides.length;i+=5){
    const a=corner(sides[i]),b=corner(sides[i+1])
    const length=Math.hypot(b.x-a.x,b.z-a.z)
    if(length<.0005)continue
    b.distance=length
    const upper=sides[i+4]&1
    // 路堤和高架相接时两端记录的是各自的支承深度，不能把整面挡墙
    // 斜拉到桥下。封板与下方实际绘制的梁底共边，路缘只在上侧外挑。
    if(upper)base.skirt(a,b,0,0,STREET_DECK_DEPTH,STREET_DECK_DEPTH)
    if(sides[i+4]&2){
      if(!upper)base.skirt(a,b,0,0,sides[i+2]*.01,sides[i+3]*.01)
      continue
    }
    const guard=!!(sides[i+4]&5)
    if(!upper)margins?.push(a.x,a.z,b.x,b.z)
    const rankA=((points[7*sides[i]+6]>>6)&7)-1
    const rankB=((points[7*sides[i+1]+6]>>6)&7)-1
    const rank=Math.max(rankA,rankB)
    if(rankA>=3 && rankA===rankB){
      const u=7*sides[i],v=7*sides[i+1]
      const laneA=(points[u+6]>>1)&31,laneB=(points[v+6]>>1)&31
      const left=Math.max(Math.abs(points[u+3]+points[u+5]),Math.abs(points[v+3]+points[v+5]))
      const along=Math.abs(points[u+4]-points[v+4])*.01
      if(laneA>10 && laneA===laneB && left<=3 && along>.84*length && along<1.17*length){
        base.medians??=[]
        base.medians.push(head+sides[i],head+sides[i+1])
      }
    }
    const crest=low && guard ? .695 : guard || rank>0 ? .115 : 0
    const tone=kerbTone(rank)
    const caps=closures?.get(i/5)??0
    const opening=openings?.get(i/5)??lowered?.get(i/5)
    if(opening){
      if(upper || guard!==!!openings?.has(i/5) || rank>(guard?1:3))throw new Error('步道开口未对应支路路缘')
      walkEntrance(base,trim,a,b,opening,sides[i+2]*.01,sides[i+3]*.01,crest,tone,sides[i+4]>>3,guard&&!low,caps)
      continue
    }
    if(upper)base.strip(a,b,0,JUNCTION_KERB,crest,0,tone,0,0,caps)
    else if(caps && !guard)base.loweredKerb(a,b,0,JUNCTION_KERB,crest,-sides[i+2]*.01,tone,-sides[i+3]*.01,0,caps)
    else base.strip(a,b,0,JUNCTION_KERB,crest,-sides[i+2]*.01,tone,-sides[i+3]*.01,0,caps)
    if(guard && !low)junctionGuard(base,trim,a,b,sides[i+4]>>3)
  }
}

/** 路堑挡墙沿地表三角形的交线起伏。压顶覆盖路缘以外预留的三厘米平肩。 */
export function addCutWalls(base:Pavement,bed:Roadbed){
  const data=bed.walls
  let trimmed=0
  for(let i=0;i<data.length;i+=8){
    const flush=bed.flush?.[trimmed]===i/8
    if(flush)trimmed++
    const dx=data[i+4]-data[i],dz=data[i+5]-data[i+1]
    const length=Math.hypot(dx,dz)
    if(length<2)continue
    base.cutting(data,i,dz/length,-dx/length,flush)
  }
}

/** 沿高架两侧的落地挡墙封闭梁端。只使用车道下方的空间，支座和桥下通道单独留空。 */
export function addAbutments(base:Pavement,rows:number[]){
  for(let i=0;i<rows.length;i+=8){
    const dx=rows[i+4]-rows[i],dz=rows[i+6]-rows[i+2]
    const span=Math.hypot(dx,dz)
    if(span<2)continue
    const point=(k:number,distance:number):Edge=>({
      x:rows[k]*.001,y:rows[k+1]*.001,z:rows[k+2]*.001,
      distance,half:0,rightX:dz/span,rightZ:-dx/span,junction:1,
    })
    const a=point(i,0),b=point(i+4,span*.001)
    base.skirt(a,b,0,0,a.y-rows[i+3]*.001,b.y-rows[i+7]*.001)
  }
}

/** 实体洞身深处按观察方向延续墙、路和灯带。镜头横移时消失点跟着变化。 */
function passage(m:Materials,apron=false){
  const key=apron?'street-approach':'street-recess'
  const cached=m.textures.get(key)
  if(cached)return cached
  const material=new ShaderMaterial({
    side:DoubleSide,forceSinglePass:true,
    uniforms:atmosphere,
    defines:apron?{ENTRY_FLOOR:1}:{},
    vertexShader:`
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec2 extent,offset;
      varying vec3 ray;
      void main(){
        vec4 world=modelMatrix*instanceMatrix*vec4(position,1.);
        vec3 right=instanceMatrix[0].xyz,up=instanceMatrix[1].xyz;
        extent=.5*vec2(length(right),length(up));
        offset=(uv*2.-1.)*extent;
        vec3 view=world.xyz-cameraPosition;
        ray=vec3(dot(view,normalize(right)),dot(view,normalize(up)),dot(view,normalize(instanceMatrix[2].xyz)));
        gl_Position=projectionMatrix*viewMatrix*world;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      #include <common>
      #include <logdepthbuf_pars_fragment>
      ${landscapeHaze}
      varying vec2 extent,offset;
      varying vec3 ray;
      uniform float cloudHaze,sunStrength;
      uniform vec3 airColor;
      void main(){
        vec3 surface;
        #ifdef ENTRY_FLOOR
          float blend=smoothstep(-extent.y,extent.y,offset.y);
          surface=mix(vec3(.091,.102,.107)*(.55+.45*sunStrength),vec3(.017,.02,.023),blend);
        #else
          // 求观察射线在延伸的洞壁、顶板和地面上最先相交的位置。
          vec2 direction=ray.xy/max(.1,-ray.z);
          vec2 distanceToPlane=(extent-offset*sign(direction))/max(abs(direction),vec2(.0001));
          float depth=max(0.,min(distanceToPlane.x,distanceToPlane.y));
          vec2 hit=offset+direction*depth;
          float side=step(distanceToPlane.x,distanceToPlane.y);
          float ceiling=(1.-side)*step(.0,hit.y);
          float road=1.-side-ceiling;
          float light=1.-smoothstep(.2,.82,abs(mod(depth+2.9,5.8)-2.9));
          float lamp=1.-smoothstep(.045,.15,abs(abs(hit.x)-extent.x*.53));
          float line=1.-smoothstep(.04,.12,abs(abs(hit.x)-extent.x+.26));
          float panels=.86+.14*smoothstep(.0,.11,abs(mod(depth+1.,2.)-1.));
          surface=mix(vec3(.016,.019,.022),vec3(.039,.042,.044)*panels,side);
          surface+=vec3(.093,.083,.061)*line*road+vec3(.64,.53,.34)*lamp*ceiling*light;
          surface+=side*light*vec3(.13,.092,.03)*(1.-smoothstep(.01,.115,abs(hit.y+extent.y-.71)));
          surface=mix(vec3(.003,.005,.006),surface,exp(-depth*.088));
          if(!gl_FrontFacing)surface=vec3(.10,.115,.104);
        #endif
        gl_FragColor=vec4(mix(surface,airColor,landscapeFog(length(ray),cloudHaze)),1.);
        #include <colorspace_fragment>
        #include <logdepthbuf_fragment>
      }`,
  })
  m.textures.set(key,material)
  return material
}

/** 公路洞门以实际车道端点向来路退让。洞内的灯带、斜切墙面和顶板跟随进洞纵坡。 */
export function buildStreetMouth(b:Batch,road:Road,mouth:StreetMouth,low:boolean){
  const {side,length,height,passage:covered}=mouth
  const end=side<0?0:road.points.at(-2)!*.01
  const inner=mouth.inside??roadPose(road,end,0)
  const open=mouth.shared??roadPose(road,mouth.inside?end:end-side*length,0)
  const narrow=mouth.trim!==undefined
  const half=mouth.shared?.half??road.width*.5+(narrow?-mouth.trim!:.09)
  tunnelEntrance(b,open,inner,half,height,covered,narrow,!!mouth.inside && !mouth.shared,low)
}

interface PortalCenter{x:number;y:number;z:number}

export function tunnelEntrance(b:Batch,open:PortalCenter,inner:PortalCenter,half:number,height:number,
  covered:boolean,narrow:boolean,apron:boolean,low:boolean,through=false){
  const dx=inner.x-open.x,dz=inner.z-open.z
  const span=Math.hypot(dx,dz,inner.y-open.y)
  if(span<.7)return
  const yaw=Math.atan2(-dx,-dz)
  const pitch=Math.atan2(inner.y-open.y,Math.hypot(dx,dz))
  b.at(open.x,open.y,open.z,yaw,1,pitch)
  const shade=covered?0x989487:0x9ca5a5
  const face=covered?0xb7b1a3:0xc2c5bd
  const rail=narrow?.164:covered?.23:.36
  const depth=covered?.32:.44
  const gallery=through && half>6
  const dark=gallery?0x646e6d:0x1d2428
  if(apron){
    // 接街一侧保留完整通行宽度，沿洞身实际方向补上路面和向内变暗的路肩。
    b.panel(passage(b.m,true),0,-.024,-span*.5,2*half,span+.036,0,-Math.PI*.5)
  }
  b.box(shade,0,height+depth*.5,-span*.5,2*(half+rail),depth,span+.11)
  b.box(0x263039,0,height-.014,-span*.5,2*half,.031,span)
  b.box(face,0,height+depth*.5,.017,2*(half+rail)+.16,depth+.092,.24)
  // 洞内远景从实际洞身的最后一个截面开始，车道上没有横向实体墙。
  if(through){
    // 可贯通的洞口只在门楣设置引导照明，洞内直接看见对面的出口。
    b.panel(b.m.flat,0,height+.16,.143,half*.89,.091,0,0,0xffefcf)
  }else b.panel(passage(b.m),0,height*.5,-span-.043,2*half+.13,height+.14)
  if(gallery){
    // 双幅洞门的檐口在鸟瞰中也清晰可见。右行的两个入口车道共用一块导向板。
    b.box(0xd6d5c7,0,height+depth+.047,.10,2*(half+rail)+.56,.19,.68)
    b.box(0x697f82,0,height+depth+.156,.195,2*(half+rail)+.50,.046,.46)
    b.box(0x145e51,half*.49,height+.11,.224,half*.91,.72,.097)
    for(const lane of [.258,.729]){
      const x=half*lane
      b.box(0xf1ffec,x,height+.139,.286,.069,.365,.035,b.m.flat)
      for(const sign of [-1,1]){
        b.box(0xf1ffec,x+sign*.095,height+.018,.286,.072,.296,.035,b.m.flat,0,0,-sign*.768)
      }
    }
  }
  for(const sign of [-1,1]){
    const x=sign*(half+rail*.5)
    b.box(shade,x,height*.5-.18,-span*.5,rail,height+.44,span+.14)
    b.box(dark,sign*(half-.013),height*.5,-span*.5,.03,height,span,gallery?b.m.flat:b.m.lit)
    if(gallery){
      // 低位反光带和内衬共同指向洞深，侧墙不会读成一块横在路端的黑面。
      b.box(0x8c9996,sign*(half-.035),1.21,-span*.5,.021,1.26,span,b.m.flat)
      b.box(0xf2bb56,sign*(half-.05),1.84,-span*.5,.022,.104,span,b.m.flat)
      b.box(0xede9d6,x,height*.52,.197,rail+.20,height*.965,.064)
    }
    b.box(face,x,height*.5,.044,rail+.09,height+.11,.271)
    if(!covered && half>2.18){
      // 左右对称的拱肩和内衬，顶部不在通道中央另立方柱。
      const run=Math.min(.91,half*.22)
      let prior:XYZ=[sign*(half+.08),height-run,.105]
      for(let j=1;j<=4;j++){
        const angle=Math.PI*j/8
        const next:XYZ=[sign*(half+.08-run+run*Math.cos(angle)),height-run+run*Math.sin(angle),.105]
        b.beam(0xb9c0bd,prior,next,.19)
        prior=next
      }
    }
    if(!low){
      for(let j=0;j<6;j++){
        b.box(j%2?0x303638:0xf2bc42,x,.26+.29*j,.187,rail*.86,.28,.036)
      }
      for(let z=1.1;z<span;z+=3.8){
        b.box(0xffefd0,sign*half*.53,height-.058,-z,.13,.076,.95,b.m.flat)
        b.box(0xe4c57e,sign*(half-.054),.71,-z,.076,.1,.19,b.m.flat)
      }
    }
  }
  b.at()
}
