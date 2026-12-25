import * as T from 'three'
import { type Materials,randomSeed,PI } from './primitives'
import { atmosphere, landscapeHaze } from './weather'

// 两级近景共用交界范围与像素阈值。远景和实体枝冠在此区间互补，避免靠近时整棵跳变。
export const pineTransition=`
  float flatPine(float meters) {return smoothstep(143.,219.,meters);}
  float pixelNoise(vec2 p){return fract(52.982*.99999*fract(dot(p,vec2(.06711056,.00583715))));}
`

/** 按树高归一化的松树。主干是真实锥形截面，每根侧枝有对应的侧面和俯视投影。 */
function model(){
  const nodes:number[]=[],tex:number[]=[],details:number[]=[],faces:number[]=[]
  const random=randomSeed(46202)
  const sides=8
  const heights=[-.046,0,.087,.19,.32,.49,.64,.76,.88,.958]
  for(const [tier,h] of heights.entries()){
    const radius=.0158*(1-h*.94)+(h<.015?.006:0)
    for(let i=0;i<sides;i++){
      const a=i*PI*2/sides
      nodes.push(Math.sin(a)*radius,h,Math.cos(a)*radius)
      tex.push(i/sides,h*6)
      details.push(0,.69+.26*Math.cos(a+.23)+random()*.14,0)
      if(!tier)continue
      const k=tier*sides+i,next=tier*sides+(i+1)%sides
      faces.push(k-sides,next-sides,k,k,next-sides,next)
    }
  }
  // 上下两层间轮换枝向，迎风侧略短。俯视层按真实分枝的扬梢高度弯曲。
  function bough(base:number,azimuth:number,width:number,form:number,slope:number){
    const dx=Math.cos(azimuth),dz=Math.sin(azimuth)
    const light=.84+random()*.22
    const spread=.81+random()*.26
    const axis=form===1?[[-.04,-.006],[.96,.177]]:
      [[-.04,0],[.18,-.045],[.4,.055],[.65,.10],[.85,.25],[.96,.30]]
    function add(along:number,across:number,rise:number,u:number,v:number,top:boolean){
      const offset=along*width
      const side=across*width*spread
      nodes.push(dx*offset-dz*side,base+width*(rise+along*slope),dz*offset+dx*side)
      tex.push(u,v)
      details.push(top?form+2:form,light,base)
    }
    const start=nodes.length/3
    for(const u of [0,1])for(const v of [0,1])add(u-.04,0,(v-.3)*.5,u,v,false)
    faces.push(start,start+1,start+2,start+2,start+1,start+3)
    const flat=nodes.length/3
    for(const [index,[t,h]] of axis.entries()){
      for(const v of [0,1])add(t,(.5-v)*.8,h,t+.04,v,true)
      if(!index)continue
      const a=flat+2*index
      faces.push(a-2,a-1,a,a,a-1,a+1)
    }
  }
  const whorls=[
    [.255,.206,3],[.345,.295,5],[.447,.321,6],[.556,.362,6],
    [.65,.322,7],[.747,.287,6],[.828,.219,6],[.89,.152,5],[.93,.105,4],
  ]
  for(const [i,[height,length,count]] of whorls.entries()){
    const phase=i*2.39+random()*.6
    for(let j=0;j<count;j++){
      const angle=phase+(j+random()*.32)*PI*2/count
      const span=length*(.78+random()*.39)*(.94+.12*Math.cos(angle))
      const mount=height+(random()-.5)*.045
      const slope=(random()-.55)*.17+(height-.48)*.24
      bough(mount,angle,span,random()>.56?2:1,slope)
    }
  }
  return {nodes,tex,details,faces}
}
const pine=model()

function detailMaterial(m:Materials,night:boolean){
  const key='pine-boughs'
  const existing=m.textures.get(key)
  if(existing)return existing
  const shade=new T.ShaderMaterial({
    uniforms:{
      fanA:{value:m.image('/world/foliage/pine-bough.webp')},
      fanB:{value:m.image('/world/foliage/pine-bough-fork.webp')},
      upperA:{value:m.image('/world/foliage/pine-bough-top.webp')},
      upperB:{value:m.image('/world/foliage/pine-bough-fork-top.webp')},
      night:{value:night?1:0},...atmosphere,
    },
    vertexShader:`
      #include <common>
      #include <logdepthbuf_pars_vertex>
      attribute vec4 tree;
      attribute vec3 variation,bough;
      varying vec2 uvPlant;
      varying vec3 tint;
      varying float mist,part;
      uniform float sunStrength,night;
      void main(){
        float base=bough.x<.5?position.y:bough.z;
        float turn=variation.x+base*(variation.z-.45)*2.12;
        vec2 lateral=position.xz;
        float level=position.y;
        if(bough.x>.5){
          float asymmetry=sin(base*(9.6+variation.z*22.)+variation.x);
          lateral*=variation.y*(1.+.21*asymmetry);
          level+=.028*sin(14.5*base+variation.x)*min(1.,length(lateral)*5.);
        }
        float bend=sin(base*4.7+variation.x)*base*.023;
        lateral.x+=bend+base*base*(variation.z-.45)*.12;
        vec2 offset=mat2(cos(turn),sin(turn),-sin(turn),cos(turn))*lateral;
        level+=level*(1.-level)*.25*(variation.z-.47);
        vec3 p=tree.xyz+tree.w*vec3(offset.x,level,offset.y);
        float warmth=variation.z;
        float partLight=bough.x>2.5?1.12:.9;
        tint=vec3(.67+.42*warmth,.86+.22*warmth,1.01-.18*warmth)*
          (.60+.62*max(0.,position.y))*partLight*bough.y*(.77+.39*sunStrength)*(1.-night*.862);
        mist=distance(cameraPosition,tree.xyz);
        part=bough.x;
        uvPlant=uv;
        gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      #include <common>
      ${landscapeHaze}
      #include <logdepthbuf_pars_fragment>
      uniform sampler2D fanA,fanB,upperA,upperB;
      uniform vec3 airColor,seasonTone;
      uniform float cloudHaze,wetness,snowfall,night;
      varying vec2 uvPlant;
      varying vec3 tint;
      varying float mist,part;
      ${pineTransition}
      void main(){
        if(pixelNoise(gl_FragCoord.xy)<flatPine(mist))discard;
        vec3 c;
        if(part<.5){
          float ridge=sin(uvPlant.x*92.+uvPlant.y*.43+.27*sin(uvPlant.y*3.1));
          c=vec3(.174,.102,.056)*tint*(1.+.18*ridge);
        }else{
          vec4 plant=part<1.5?texture2D(fanA,uvPlant):part<2.5?texture2D(fanB,uvPlant):
            part<3.5?texture2D(upperA,uvPlant):texture2D(upperB,uvPlant);
          if(plant.a<mix(.32,.204,smoothstep(56.,205.,mist)))discard;
          c=plant.rgb*tint;
          c=mix(c,vec3(.023,.077,.038)*(1.-night*.87),.12);
          c*=1.+seasonTone.x*vec3(.07,.08,-.02)-seasonTone.z*vec3(.07,.107,.041);
          float snow=(part>2.5?.7:smoothstep(.22,.91,uvPlant.y)*.65)*snowfall;
          c=mix(c,vec3(.73,.81,.88)*(1.-night*.83),snow);
        }
        float fog=landscapeFog(mist,cloudHaze);
        gl_FragColor=vec4(mix(c*(1.-wetness*.21),airColor,fog),1.);
        #include <colorspace_fragment>
        #include <logdepthbuf_fragment>
      }`,
    side:T.DoubleSide,toneMapped:false,
  })
  m.textures.set(key,shade)
  return shade
}

/** 一个地块只提交一批实体松树。相机离开约 24 米后才重新挑选近景实例。 */
export class PineStand {
  private trees:number[]=[]
  private shape:number[]=[]
  private mesh?:T.Mesh<T.InstancedBufferGeometry>
  private lastX=Infinity
  private lastZ=Infinity
  private built=0
  constructor(private parent:T.Group,private m:Materials,private night:boolean){}
  add(x:number,y:number,z:number,h:number,yaw:number,reach:number,tone:number){
    this.trees.push(x,y,z,h)
    this.shape.push(yaw,reach,tone)
  }
  update(x:number,z:number){
    if(!this.trees.length)return
    if(this.built===this.trees.length && (this.lastX-x)**2+(this.lastZ-z)**2<24**2)return
    this.lastX=x
    this.lastZ=z
    this.built=this.trees.length
    const near:number[]=[]
    for(let i=0;i<this.trees.length;i+=4){
      if((this.trees[i]-x)**2+(this.trees[i+2]-z)**2<248**2)near.push(i/4)
    }
    if(!near.length){
      if(this.mesh)this.mesh.visible=false
      return
    }
    if(!this.mesh || this.mesh.geometry.getAttribute('tree').count<near.length){
      this.mesh?.removeFromParent()
      this.mesh?.geometry.dispose()
      const geo=new T.InstancedBufferGeometry()
      geo.setIndex(pine.faces)
      geo.setAttribute('position',new T.Float32BufferAttribute(pine.nodes,3))
      geo.setAttribute('uv',new T.Float32BufferAttribute(pine.tex,2))
      geo.setAttribute('bough',new T.Float32BufferAttribute(pine.details,3))
      const size=Math.max(128,2**Math.ceil(Math.log2(near.length)))
      geo.setAttribute('tree',new T.InstancedBufferAttribute(new Float32Array(size*4),4).setUsage(T.DynamicDrawUsage))
      geo.setAttribute('variation',new T.InstancedBufferAttribute(new Float32Array(size*3),3).setUsage(T.DynamicDrawUsage))
      this.mesh=new T.Mesh(geo,detailMaterial(this.m,this.night))
      this.mesh.name='近轨松林 · 立体枝干'
      this.mesh.frustumCulled=false
      this.parent.add(this.mesh)
    }
    const geo=this.mesh.geometry
    const tree=geo.getAttribute('tree'),variation=geo.getAttribute('variation')
    for(let k=0;k<near.length;k++){
      const i=near[k]*4,j=near[k]*3
      tree.setXYZW(k,this.trees[i],this.trees[i+1],this.trees[i+2],this.trees[i+3])
      variation.setXYZ(k,this.shape[j],this.shape[j+1],this.shape[j+2])
    }
    tree.needsUpdate=variation.needsUpdate=true
    geo.instanceCount=near.length
    this.mesh.visible=true
  }
}
