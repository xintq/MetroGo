import * as T from 'three'
import { type Materials, type XYZ, PI, contact } from './primitives'
import { atmosphere } from './weather'

export type VehicleKind='car'|'suv'|'bus'|'truck'|'van'|'compact'
// 小客车车轴在车身上的纵向位置，以车长为单位。模型与行车姿态共用。
export const rearAxle=-.307
export const frontAxle=.297
export const wheelRadius:Record<VehicleKind,number>={car:.312,suv:.352,van:.312,bus:.47,truck:.435,compact:.267}
const paint=0xeeeeee
const chrome=0xb3bdc4
const dark=0x141d25
const glass=0x345268
const tire=0x222326

/** 横截面定义车身。每个面另外标记漆面、玻璃和发光部分，所有车辆按车型合批。 */
class Body {
  private positions:number[]=[]
  private colors:number[]=[]
  private finish:number[]=[]
  private triangles:number[]=[]
  private hubs:{first:number;end:number;y:number;z:number}[]=[]

  panel(a:XYZ,b:XYZ,c:XYZ,d:XYZ,color:number,material=0) {
    const start=this.positions.length/3
    this.positions.push(...a,...b,...c,...d)
    const rgb=new T.Color(color)
    for(let i=0;i<4;i++){
      this.colors.push(rgb.r,rgb.g,rgb.b)
      this.finish.push(material)
    }
    this.triangles.push(start,start+1,start+2,start+2,start+3,start)
  }

  box(x:number,y:number,z:number,w:number,h:number,l:number,color:number,material=0) {
    const a=x-w*.5,b=x+w*.5,c=y-h*.5,d=y+h*.5,e=z-l*.5,f=z+l*.5
    this.panel([a,c,f],[b,c,f],[b,d,f],[a,d,f],color,material)
    this.panel([b,c,e],[a,c,e],[a,d,e],[b,d,e],color,material)
    this.panel([a,c,e],[a,c,f],[a,d,f],[a,d,e],color,material)
    this.panel([b,c,f],[b,c,e],[b,d,e],[b,d,f],color,material)
    this.panel([a,d,f],[b,d,f],[b,d,e],[a,d,e],color,material)
    this.panel([a,c,e],[b,c,e],[b,c,f],[a,c,f],color,material)
  }

  ring(y:number,width:number,tail:number,nose:number,corner:number):XYZ[] {
    const w=width*.5
    return [
      [-w+corner,y,nose],[w-corner,y,nose],[w,y,nose-corner],[w,y,tail+corner],
      [w-corner,y,tail],[-w+corner,y,tail],[-w,y,tail+corner],[-w,y,nose-corner],
    ]
  }

  hull(levels:[number,number,number,number,number][],color:number,material=0) {
    const rings=levels.map(level=>this.ring(...level))
    for(let i=1;i<rings.length;i++) {
      const current=rings[i],below=rings[i-1]
      for(let j=0;j<8;j++){
        const next=(j+1)%8
        this.panel(below[j],below[next],current[next],current[j],color,material)
      }
    }
    const last=rings.at(-1)!
    this.panel(last[0],last[1],last[4],last[5],color,material)
    this.panel(last[1],last[2],last[3],last[4],color,material)
    this.panel(last[5],last[6],last[7],last[0],color,material)
  }

  wheel(x:number,z:number,r:number,side:number) {
    const n=14, thickness=r*.61
    const first=this.finish.length
    const location=(i:number,radius:number,offset:number):XYZ=>{
      const a=i*PI*2/n
      return [side*(x+thickness*offset),r+r*radius*Math.cos(a),z+r*radius*Math.sin(a)]
    }
    for(let i=0;i<n;i++) {
      this.panel(location(i,1,0),location(i+1,1,0),location(i+1,1,1),location(i,1,1),tire)
      this.panel(location(i,1,1),location(i+1,1,1),location(i+1,.63,1.04),location(i,.63,1.04),tire)
      this.panel(location(i,.63,1.04),location(i+1,.63,1.04),location(i+1,.51,1.07),location(i,.51,1.07),chrome)
      this.panel(location(i,.51,1.07),location(i+1,.51,1.07),location(i+1,0,1.12),location(i,0,1.12),chrome,6)
    }
    this.hubs.push({first,end:this.finish.length,y:r,z})
  }

  detail(l:number,w:number,height:number,axles:number[],r:number,large:boolean) {
    for(const side of [-1,1]) {
      for(const axle of axles)this.wheel(w*.5-r*.52,axle,r,side)
      const reach=w*.5-.29
      this.box(reach*side,height,l*.5+.006,.33,.13,.05,0xf6f5eb,3)
      this.box(reach*side,height+.06,-l*.5-.009,.366,.15,.051,0xd72c30,4)
      this.box(reach*side,height-.17,l*.5+.011,.18,.072,.036,0xe3a454)
      this.box(reach*side,height-.18,-l*.5-.01,.25,.034,.056,chrome)
      const mirrorAt=l*(large?.413:.211)
      this.box(side*w*.51,height+.42,mirrorAt,.31,.095,.086,dark)
      this.box(side*(w*.5+.123),height+.472,mirrorAt,.19,large?.32:.13,.166,paint,1)
      this.box(side*(w*.5+.123),height+.472,mirrorAt-.09,.154,large?.275:.095,.02,glass,2)
    }
    this.box(0,height-.051,l*.5+.018,w*.48,.18,.046,dark)
    this.box(0,height+.017,l*.5+.044,w*.48,.024,.021,chrome)
    for(const direction of [-1,1]) {
      this.box(0,height-.17,direction*(l*.5+.051),.45,.144,.034,0x1254a1,5)
      this.box(0,height-.176,direction*(l*.5+.071),.35,.025,.008,0xb0cddd)
    }
  }

  geometry() {
    const g=new T.BufferGeometry()
    g.setAttribute('position',new T.Float32BufferAttribute(this.positions,3))
    g.setAttribute('color',new T.Float32BufferAttribute(this.colors,3))
    g.setAttribute('finish',new T.Float32BufferAttribute(this.finish,1))
    const hub=new Float32Array(this.finish.length*3)
    for(const {first,end,y,z} of this.hubs){
      for(let i=first;i<end;i++){
        // 第三项标出整只车轮所在的轴。车身、灯和反光镜的位移始终为零。
        hub[i*3+2]=Math.sign(z)
        if(this.finish[i]!==6)continue
        hub[i*3]=(this.positions[3*i+1]-y)/(.51*y)
        hub[i*3+1]=(this.positions[3*i+2]-z)/(.51*y)
      }
    }
    g.setAttribute('hubPosition',new T.BufferAttribute(hub,3))
    g.setIndex(this.triangles)
    g.computeVertexNormals()
    g.computeBoundingSphere()
    return g
  }
}

function passenger(type:VehicleKind) {
  const b=new Body()
  const van=type==='van',suv=type==='suv',compact=type==='compact'
  const w=compact?1.581:van?1.95:suv?1.91:1.817
  const l=vehicleMetrics[type][1]
  const h=compact?1.61:van?2.16:suv?1.74:1.487
  const hood=van?1.06:suv?.994:.86
  const tail=compact?-1.42:van?-2.5:suv?-2.22:-1.72
  const front=compact?1.08:van?1.82:suv?1.35:1.3
  const topRear=tail+(compact?.21:van?.193:suv?.38:.704)
  const topFront=front-(compact?.56:van?.57:.77)
  const glassTop=h-.093
  b.hull([
    [.18,w-.23,-l*.5+.1,l*.5-.17,.246],
    [.319,w-.03,-l*.5,l*.5,.249],
    [hood-.18,w,-l*.5,l*.5,.173],
    [hood,w-.08,-l*.5+.11,l*.5-.17,.191],
    [hood+.065,w-.14,tail,front,.129],
  ],paint,1)
  b.hull([[hood+.057,w-.151,tail,front,.13],
          [glassTop,w-.393,topRear,topFront,.12]],glass,2)
  b.hull([[glassTop,w-.368,topRear-.023,topFront+.018,.136],
          [h,w-.511,topRear+.135,topFront-.11,.141]],paint,1)
  for(const s of [-1,1]) {
    const a=(w-.14)*.5*s,c=(w-.367)*.5*s
    for(const z of van?[-1.235,-.01,.71]:[-.174]) {
      b.panel([a,hood+.042,z-.054],[a,hood+.042,z+.054],[c,glassTop+.008,z+.045],[c,glassTop+.008,z-.054],dark)
    }
    b.panel([a,hood+.033,tail+.026],[a,hood+.033,tail+.17],[c,glassTop,topRear+.135],[c,glassTop,topRear-.011],paint,1)
    b.panel([a,hood+.038,front-.071],[a,hood+.038,front+.031],[c,glassTop,topFront+.046],[c,glassTop,topFront-.044],paint,1)
    for(const z of compact?[-.03]:[-1.04,-.073])b.box((w*.5-.008)*s,hood-.117,z,.035,.057,.175,chrome)
    b.box((w*.5-.02)*s,.241,0,.063,.1,compact?1.92:2.38,dark)
    if(suv||van)b.box(.623*s,h+.026,-.426,.05,.058,1.882,0x384551)
  }
  b.box(0,glassTop-.084,topRear-.044,.37,.045,.02,0xc32928,4)
  b.detail(l,w,hood-.211,[l*rearAxle,l*frontAxle],wheelRadius[type],false)
  return b.geometry()
}

function cityBus() {
  const b=new Body()
  const width=2.49
  b.hull([[.233,2.38,-5.373,5.369,.24],[.51,width,-5.4,5.4,.175],
    [2.91,width,-5.4,5.4,.175],[3.14,2.34,-5.29,5.29,.21]],paint,1)
  b.box(0,1.94,5.406,2.14,1.76,.045,glass,2)
  b.box(0,2.787,5.438,1.81,.208,.041,dark)
  b.box(0,2.82,5.466,.75,.054,.03,0xffbb4e,5)
  b.box(0,1.931,-5.411,2.01,1.163,.041,glass,2)
  b.box(0,3.239,1.15,1.67,.28,2.676,0xe0e1dc)
  b.box(0,3.3,-1.8,1.83,.394,2.43,0xe0e1dc)
  for(let i=0;i<8;i++)b.box(0,3.502,-2.61+i*.199,1.19,.01,.063,0x62717a)
  for(const s of [-1,1]) {
    b.box(1.25*s,1.17,0,.02,.394,10.47,0xdde8ee)
    for(let j=0;j<8;j++){
      const windowCenter=-4.53+1.293*j
      const door=s<0 && (j===3||j===7)
      b.box(1.259*s,door?1.52:2.012,windowCenter,.027,door?2.33:1.277,1.24,glass,2)
      if(door)b.box(1.28*s,1.53,windowCenter,.033,2.353,.072,dark)
    }
  }
  b.detail(10.8,width,.72,[-3.38,3.23],wheelRadius.bus,true)
  return b.geometry()
}

function lorry() {
  const b=new Body()
  b.box(0,.68,0,2.25,.63,7.757,dark)
  b.box(0,2.13,-1.08,2.427,2.499,5.84,0xdce1df)
  b.hull([[.525,2.25,1.97,4.,.23],[2.23,2.327,1.97,4.,.197],[2.84,2.21,1.97,3.78,.256]],paint,1)
  b.panel([-1.,1.62,4.021],[1.,1.62,4.021],[.926,2.591,3.931],[-.926,2.591,3.931],glass,2)
  for(const s of [-1,1]){
    for(let j=0;j<14;j++)b.box(1.222*s,2.116,-3.84+j*.427,.035,2.374,.041,0xc0c7ca)
    b.box(1.171*s,2.093,2.996,.04,.884,1.428,glass,2)
    b.box(1.11*s,.663,-3.938,.191,.2,.17,0xcd2a23,4)
  }
  b.detail(8,2.36,.877,[-2.832,-1.799,2.924],wheelRadius.truck,true)
  return b.geometry()
}

export const vehicleMetrics:Record<VehicleKind,[number,number]>={
  compact:[1.59,3.27],
  car:[1.82,4.69],suv:[1.91,4.76],van:[1.95,5.17],bus:[2.49,10.8],truck:[2.43,8],
}

export function vehicleShape(type:VehicleKind,m:Materials) {
  const shape=type==='bus'?cityBus():type==='truck'?lorry():passenger(type)
  m.extra.push(shape)
  return shape
}

/** 电车街两层车流共用。车辆在远处的载入边缘逐渐显现，阴影使用相同权重。
 * 车身仍写入深度，避免透明排序把背面的灯和玻璃透到前面。 */
function streetVisibility(mat:T.Material,shadow:boolean){
  const key=mat.customProgramCacheKey()
  mat.customProgramCacheKey=()=>key+'-street-visibility'
  mat.onBeforeCompile=shader=>{
    const weights='varying float carWeight;\n'
    shader.vertexShader=weights+'attribute float visibility;\n'+shader.vertexShader
      .replace(/void\s+main\s*\(\s*\)\s*\{/,match=>match+'\n carWeight=visibility;')
    shader.fragmentShader=weights+shader.fragmentShader
    if(shadow){
      shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
        diffuseColor.a*=carWeight;
        #include <opaque_fragment>
      `)
    }else{
      shader.fragmentShader=shader.fragmentShader.replace('#include <logdepthbuf_fragment>',`
        if(carWeight<1.){
          float threshold=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
          if(carWeight<=threshold)discard;
        }
        #include <logdepthbuf_fragment>
      `)
    }
  }
}

export function trafficInstances(m:Materials,night:boolean,capacity:number,street:boolean,kind?:VehicleKind){
  const shape=kind?vehicleShape(kind,m):m.plane
  const material=kind?vehicleFinish(m,night,street):contact(m,true)
  if(kind){
    const wheel=new T.InstancedBufferAttribute(new Float32Array(capacity*4),4)
    shape.setAttribute('wheelMotion',wheel.setUsage(T.DynamicDrawUsage))
    const twist=new T.InstancedBufferAttribute(new Float32Array(capacity),1)
    shape.setAttribute('axleTwist',twist.setUsage(T.DynamicDrawUsage))
  }
  if(!street)return new T.InstancedMesh(shape,material,capacity)
  // 车影原本复用车厢底部的平面，单独拷贝以免写入列车本身。
  const geometry=kind?shape:shape.clone()
  if(!kind)m.extra.push(geometry)
  const weight=new T.InstancedBufferAttribute(new Float32Array(capacity),1)
  weight.setUsage(T.DynamicDrawUsage)
  geometry.setAttribute('visibility',weight)
  if(kind)return new T.InstancedMesh(geometry,material,capacity)
  const shadow=material.clone()
  streetVisibility(shadow,true)
  m.textures.set('电车街车影',shadow)
  return new T.InstancedMesh(geometry,shadow,capacity)
}

/** 轮毂在轮圈内转动，轮胎和车轴保持与路面接触。帧间跨过一个辐条时平滑过渡到平均亮度。 */
export function rollWheels(mesh:T.InstancedMesh,kind:VehicleKind,distance:number,travel:number,braking:number,twist=0){
  const radius=wheelRadius[kind]
  const angle=distance/radius
  const visible=T.MathUtils.smoothstep(1-Math.abs(travel)/(radius*PI/3),0,1)
  mesh.geometry.getAttribute('wheelMotion').setXYZW(mesh.count,Math.cos(angle),Math.sin(angle),visible,braking)
  mesh.geometry.getAttribute('axleTwist').setX(mesh.count,twist)
}

export function uploadCars(mesh:T.InstancedMesh){
  if(!mesh.count)return
  mesh.instanceMatrix.needsUpdate=true
  if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true
  const weight=mesh.geometry.getAttribute('visibility')
  if(weight)weight.needsUpdate=true
  const wheel=mesh.geometry.getAttribute('wheelMotion')
  if(wheel)wheel.needsUpdate=true
  const twist=mesh.geometry.getAttribute('axleTwist')
  if(twist)twist.needsUpdate=true
}

export function vehicleFinish(m:Materials,night:boolean,street=false,parked=false) {
  const key=parked?'停放小客车':street?'电车街机动车':'traffic'
  const existing=m.textures.get(key)
  if(existing)return existing
  const material=new T.ShaderMaterial({
    defines:parked?{PARKED:1}:{},
    uniforms:{night:{value:night?1:0},...atmosphere},
    vertexShader:`
      #include <common>
      #include <logdepthbuf_pars_vertex>

      attribute vec3 color;
      attribute float finish;
      attribute vec3 hubPosition;
      #ifdef PARKED
        const float axleTwist=0.;
        const vec4 wheelMotion=vec4(1.,0.,1.,0.);
      #else
        attribute float axleTwist;
        attribute vec4 wheelMotion;
      #endif
      varying vec3 normalView,base,ray;
      varying float part;
      varying vec4 hub;
      void main(){
        // 前后轴碰到不同横坡时，用悬挂行程吸收高度差，车身保持两轴的平均侧倾。
        vec3 local=position;
        local.y+=position.x*hubPosition.z*axleTwist;
        vec4 world=instanceMatrix*vec4(local,1.);
        ray=cameraPosition-world.xyz;
        normalView=mat3(instanceMatrix)*normal;
        base=finish>.5&&finish<1.5?instanceColor:color;
        part=finish;
        hub=vec4(mat2(wheelMotion.x,-wheelMotion.y,wheelMotion.y,wheelMotion.x)*hubPosition.xy,wheelMotion.zw);
        gl_Position=projectionMatrix*viewMatrix*world;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      #include <common>
      #include <logdepthbuf_pars_fragment>

      varying vec3 normalView,base,ray;
      varying float part;
      varying vec4 hub;
      uniform float cloudHaze,sunStrength,wetness,night;
      uniform vec3 airColor;
      void main(){
        vec3 n=normalize(normalView);
        vec3 v=normalize(ray);
        if(dot(n,v)<0.)n=-n;
        vec3 l=normalize(vec3(-.72,.93,.64));
        float r=clamp(dot(n,v),0.,1.);
        float spec=pow(max(0.,dot(n,normalize(l+v))),15.);
        vec3 c=base*(.55+(.24+.67*sunStrength)*max(0.,dot(l,n))+.13*n.y)*(1.-night*.74);
        if(part>.5 && part<2.5) {
          float glass=step(1.5,part);
          float fresnel=pow(1.-r,3.);
          float sky=clamp(.19+reflect(-v,n).y*.58,0.,1.);
          c=mix(c,airColor*(.38+.52*sky),(.09+.45*fresnel+.13*wetness)*(.68+.7*glass));
          c+=spec*sunStrength*.16*(1.-smoothstep(20.,95.,length(ray)));
          if(glass>.5)c*=vec3(.69,.85,.96);
        }else if(part>5.5){
          float radius=length(hub.xy);
          float u=hub.x/max(.001,radius);
          float triple=u*(4.*u*u-3.);
          float spokes=smoothstep(.57,.84,abs(triple));
          float detail=hub.z*(1.-smoothstep(8.,39.,length(ray)));
          float metal=mix(.53,spokes,detail);
          metal=mix(.8,metal,smoothstep(.2,.34,radius))+.19*smoothstep(.77,1.,radius);
          c=c*(.17+.86*metal)+spec*sunStrength*.06;
        }
        #ifndef PARKED
        else if(part>4.5)c=base;
        else if(part>3.5)c+=base*(.17+night*.77+hub.w*2.7)+vec3(.11,.013,.002)*hub.w;
        else if(part>2.5)c+=base*(.46+night*1.78);
        #endif
        float fog=1.-exp(-length(ray)*(.00024+cloudHaze*cloudHaze*.0037));
        gl_FragColor=vec4(mix(c,airColor,fog),1.);
        #include <colorspace_fragment>
        #include <logdepthbuf_fragment>
      }`,
    side:T.DoubleSide,
  })
  if(street)streetVisibility(material,false)
  m.textures.set(key,material)
  return material
}
