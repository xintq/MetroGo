import * as T from 'three'
import type { Line,Stop } from '../game/network'
import type { Materials } from './primitives'
import { cabMask,frontLayouts,windowBounds } from './front-layout'
import { vehicles } from './livery-data'
import { atmosphere } from './weather'
import { wiperRig, wiperTrace } from './wiper-motion'

/** 在给定的横向或纵向范围内找整个窗格共用的净空。斜框、窗底圆角和上沿缺口
 * 都来自车头分件轮廓。只需检查线段两端和范围内的顶点，材质创建时计算一次。 */
function paneSpan(points:number[],axis:0|1,low:number,high:number){
  const samples=[low,high]
  for(let i=axis;i<points.length;i+=2){
    if(points[i]>low && points[i]<high)samples.push(points[i])
  }
  let start=-Infinity,end=Infinity
  for(const sample of samples){
    let from=Infinity,to=-Infinity
    for(let i=0;i<points.length;i+=2){
      const j=(i+2)%points.length
      const length=points[j+axis]-points[i+axis]
      if(!length)continue
      const fraction=(sample-points[i+axis])/length
      if(fraction<0 || fraction>1)continue
      const cut=T.MathUtils.lerp(points[i+1-axis],points[j+1-axis],fraction)
      from=Math.min(from,cut)
      to=Math.max(to,cut)
    }
    start=Math.max(start,from)
    end=Math.min(end,to)
  }
  return [start,end]
}

/** 按实际玻璃分格确定两侧刮片的行程，保留中柱和逃生门。 */
export function wiperPanes(line:Line) {
  const shape=frontLayouts[vehicles[line.id].front]
  const [w,h]=shape.size
  const single=shape.panes.length===1
  // 单轨车最右的小窗很窄，雨刮按驾驶窗和中门窗布置。
  const second=shape.panes.length===3 && line.kind==='monorail'?1:shape.panes.length-1
  const [left,,right,bottom]=vehicles[line.id].display
  return [shape.panes[0],shape.panes[second]].map((poly,i)=>{
    const pane=windowBounds(poly)
    const middle=(pane.left+pane.right)*.5
    const height=pane.bottom-pane.top
    const [innerLeft,innerRight]=paneSpan(poly,1,pane.top+.1*height,pane.bottom-.15*height)
    const inset=(innerRight-innerLeft)*(single?.013:.027)
    const x0=single && i===1?middle:innerLeft+inset
    const x1=single && i===0?middle:innerRight-inset
    const margin=(x1-x0)*.06
    const [top,floor]=paneSpan(poly,0,i===0?x0+margin:x0,i===0?x1:x1-margin)
    const screen=x0/w<right && x1/w>left && bottom>top/h
    return new T.Vector4(x0/w,screen?bottom+.007:top/h,x1/w,floor/h-.003)
  })
}

const vertex=`
  #include <common>
  #include <logdepthbuf_pars_vertex>
  #include <fog_pars_vertex>
  varying vec2 faceUV;
  varying vec3 eyeRay,faceNormal;
  void main(){
    faceUV=uv;
    mat4 body=modelMatrix;
    #ifdef USE_INSTANCING
      body*=instanceMatrix;
    #endif
    vec4 world=body*vec4(position,1.);
    mat3 basis=mat3(body);
    vec3 scale=vec3(dot(basis[0],basis[0]),dot(basis[1],basis[1]),dot(basis[2],basis[2]));
    faceNormal=normalize(basis*(normal/scale));
    eyeRay=world.xyz-cameraPosition;
    vec4 mvPosition=viewMatrix*world;
    gl_Position=projectionMatrix*mvPosition;
    #include <logdepthbuf_vertex>
    #include <fog_vertex>
  }
`

const fragment=`
  #include <common>
  #include <logdepthbuf_pars_fragment>
  #include <fog_pars_fragment>
  uniform sampler2D maskMap,reflectionMap,waterMap;
  uniform float exposure;
  uniform mat4 reflectionProjection;
  uniform vec3 skyLight;
  uniform vec4 leftPane,rightPane;
  uniform vec2 bladeTravel;
  uniform float directView,daylight,platform,wet,snow,time,front;
  varying vec2 faceUV;
  varying vec3 eyeRay,faceNormal;

  float stroke(vec2 p,vec2 a,vec2 b,float radius,float pixel){
    vec2 d=b-a;
    vec2 delta=p-a-d*clamp(dot(p-a,d)/max(dot(d,d),1.e-7),0.,1.);
    return 1.-smoothstep(radius-pixel,radius+pixel,length(delta));
  }

  ${wiperTrace}

  // 从车头看，左窗对应司机右侧。局部 +x 朝向各自外缘，+y 朝上。
  vec2 panePoint(vec2 uv,vec4 pane,float dir){
    vec2 from=vec2(dir>0.?pane.z:pane.x,pane.w);
    return (uv-from)*vec2(-dir,-1.)/(pane.zw-pane.xy);
  }
  vec3 wiper(vec2 uv,vec4 pane,float phase,float dir,float pixel){
    vec2 scale=(pane.zw-pane.xy)*vec2(-dir,-1.);
    vec2 pivot=vec2(dir>0.?pane.z:pane.x,pane.w)+wiperPivot*scale;
    float angle=wipeLimit*phase;
    vec2 axis=vec2(cos(angle),sin(angle))*scale;
    vec2 normal=vec2(-sin(angle),cos(angle))*scale;
    vec2 seat=pivot+rubberLift*normal;
    vec2 joint=seat+axis*(${wiperRig.clip}./${wiperRig.units}.);
    vec2 heel=seat+axis*(${wiperRig.heel}./${wiperRig.units}.);
    vec2 tip=seat+axis*(${wiperRig.tip}./${wiperRig.units}.);
    float mask=stroke(uv,heel,tip,.0042,pixel);
    mask=max(mask,stroke(uv,pivot,joint,.0035,pixel));
    mask=max(mask,stroke(uv,pivot+.031*axis-.004*normal,joint-.026*axis-rubberLift*normal,.0023,pixel));
    mask=max(mask,stroke(uv,joint-.034*axis,joint+.034*axis,.006,pixel));
    mask=max(mask,stroke(uv,pivot,pivot,.008,pixel));
    vec2 edge=vec2(-.00195,-.00192);
    float chrome=max(stroke(uv,heel+edge,tip+edge,.00108,pixel),
                      stroke(uv,pivot+edge,joint+edge,.00114,pixel));
    chrome=max(chrome,stroke(uv,pivot,pivot,.0036,pixel));
    chrome=max(chrome,stroke(uv,joint,joint,.0029,pixel));
    vec2 shade=uv-vec2(.0028,.006);
    float shadow=max(stroke(shade,heel,tip,.005,pixel+.004),
                     stroke(shade,pivot,joint,.006,pixel+.004));
    return vec3(mask,chrome,shadow);
  }

  float coating(vec2 uv,vec4 pane,float dir,float row){
    vec2 trace=wipeTrace(panePoint(uv,pane,dir));
    return mix(exposure,texture2D(waterMap,vec2(trace.x,row)).r,trace.y);
  }

  vec3 hash(vec2 p){
    vec3 a=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
    a+=dot(a,a.yzx+33.33);
    return fract((a.xxy+a.yzz)*a.zyx);
  }

  void main(){
    #include <logdepthbuf_fragment>
    vec3 region=texture2D(maskMap,faceUV).rgb;
    if(region.g>=.5)discard;
    vec2 uv=vec2(faceUV.x,1.-faceUV.y);
    vec3 n=normalize(faceNormal);
    vec3 ray=normalize(eyeRay);
    float incidence=clamp(dot(-ray,n),0.,1.);
    float grazing=pow(1.-incidence,2.2);
    float pixel=clamp(max(fwidth(uv.x),fwidth(uv.y))*.65,.0007,.03);
    float detail=1.-smoothstep(.006,.019,pixel);
    float crystal=0.;
    float bead=0.;
    float moisture=1.;
    if((wet+snow)*detail>.002){
      if(exposure>=0.){
        float film=min(coating(uv,leftPane,1.,.75),coating(uv,rightPane,-1.,.25));
        moisture=smoothstep(.011,.49,film);
      }
      vec2 cell=uv*vec2(67.,60.);
      cell.y-=time*.48*step(.74,hash(vec2(floor(cell.x),2.)).x)*wet;
      vec3 seed=hash(floor(cell));
      vec2 delta=fract(cell)-.25-.5*seed.xy;
      float radius=(.061+seed.z*seed.z*.14);
      float frost=1.-smoothstep(radius*.5,radius+.045,length(delta));
      float distribution=smoothstep(.14,.66,seed.x+.28*seed.y);
      crystal=frost*snow*detail*moisture*distribution;
      delta.y*=.71;
      bead=(1.-smoothstep(.018,radius,length(delta)))*wet*detail*moisture*distribution;
      n=normalize(n+vec3(delta.x,-delta.y,delta.x*.35)*bead*.39);
    }
    vec3 direction=reflect(ray,n);
    float above=smoothstep(-.25,.36,direction.y);
    vec3 outdoors=mix(vec3(.035,.058,.068),skyLight,above);
    vec3 interior=mix(vec3(.013,.029,.045),vec3(.106,.154,.181),platform)*(.46+.54*above);
    vec3 reflected=mix(interior,outdoors,daylight);
    if(directView>0.){
      // 从车头采集的当前场景只按反射方向寻址，观察位置和玻璃曲率都会改变取样点。
      float depth=mix(mix(7.,11.,platform),46.,daylight);
      vec4 clip=reflectionProjection*vec4(cameraPosition+eyeRay+direction*depth,1.);
      vec2 at=clip.xy/max(.001,clip.w);
      float edge=(1.-smoothstep(.83,1.,max(abs(at.x),abs(at.y))))*step(.01,clip.w);
      vec3 image=texture2D(reflectionMap,at*.5+.5,.09+1.07*wet*moisture).rgb;
      reflected=mix(reflected,image,edge*directView);
    }
    // 前挡夹层玻璃在接近正视时透出司机室，斜看时天空和站灯的反射增加。
    vec4 pane=uv.x<(leftPane.z+rightPane.x)*.5?leftPane:rightPane;
    float height=front>.5?clamp((pane.w-uv.y)/(pane.w-pane.y),0.,1.):.54;
    float shoulder=smoothstep(.12,.48,abs(uv.x-.5));
    float fresnel=.11+.116*height+.078*shoulder+.68*grazing+.051*wet*moisture;
    vec3 tint=mix(vec3(.56,.78,.86),vec3(.84,.92,.97),grazing);
    float highlight=smoothstep(.35,1.,max(max(reflected.r,reflected.g),reflected.b));
    // 站台的连续灯箱很亮。保留上沿的高光，在司机眼睛所在的中段降低眩光。
    float glare=platform*(1.-smoothstep(.06,.32,abs(height-.58)))*(1.-grazing);
    vec3 color=vec3(.002,.006,.009)+reflected*tint*(fresnel+.073*highlight)*(1.-.33*glare);
    color+=vec3(.004,.009,.014)*(above*height+.34*shoulder)*daylight;
    color+=bead*vec3(.15,.193,.22);
    color=mix(color,vec3(.52,.63,.69),crystal);
    float opacity=clamp(.434+.143*height+.38*grazing+.091*wet*moisture+.34*crystal,0.,.97);
    if(front>.5 && pixel<.02){
      vec3 blade=max(wiper(uv,leftPane,bladeTravel.x,1.,pixel),
                     wiper(uv,rightPane,bladeTravel.y,-1.,pixel));
      float ink=blade.x*(1.-smoothstep(.011,.02,pixel));
      color*=1.-blade.z*.43;
      color=mix(color,vec3(.002,.004,.006)+vec3(.111,.14,.164)*blade.y*(.52+.48*daylight),ink);
      opacity=mix(opacity,1.,ink);
    }
    gl_FragColor=vec4(color,opacity);
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`

/** 挡风玻璃没有车头照片的采样器。车皮和玻璃的可见片元互斥。 */
export class CabGlass extends T.ShaderMaterial {
  constructor(mask:T.Texture,line:Line,public leading:boolean,public front:boolean,public noseZ:number) {
    const [left,right]=wiperPanes(line)
    super({
      vertexShader:vertex,fragmentShader:fragment,
      uniforms:{
        ...T.UniformsUtils.clone(T.UniformsLib.fog),
        maskMap:{value:mask},reflectionMap:{value:null},waterMap:{value:null},exposure:{value:-1},
        reflectionProjection:{value:new T.Matrix4()},directView:{value:0},
        skyLight:atmosphere.airColor,daylight:{value:0},platform:{value:0},
        wet:{value:0},snow:{value:0},time:{value:0},front:{value:Number(front)},
        leftPane:{value:left},rightPane:{value:right},bladeTravel:{value:new T.Vector2()},
      },
      transparent:true,depthWrite:false,fog:true,
    })
    this.name=front?'驾驶室前挡风玻璃':'驾驶室门玻璃'
  }
}

export function cabGlass(m:Materials,line:Line,station:Stop,leading:boolean,noseZ:number,front=true){
  const key='司机玻璃 '+station.index+' '+leading+' '+front
  let material=m.textures.get(key)
  if(!material){
    material=new CabGlass(cabMask(m,line.id,front),line,leading,front,noseZ)
    m.textures.set(key,material)
  }
  return material
}
