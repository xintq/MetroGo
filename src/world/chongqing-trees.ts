import * as T from 'three'
import { PI,randomSeed,type Materials } from './primitives'
import { atmosphere,landscapeHaze } from './weather'

/** 立面横向覆盖范围、正射俯视跨度和冠层高度以树高为单位。
 * 与渲染远景贴图的正交相机共用，避免近远景切换时树冠变宽。 */
export const cityCrowns=[
  {name:'cq-river',width:1.12,crown:1.14,top:.696,radius:.48,cross:true},
  {name:'cq-avenue',width:.811,crown:.853,top:.69,radius:.346,cross:true},
  {name:'cq-hill',width:.985,crown:1.032,top:.622,radius:.423,cross:true},
  {name:'cq-brush',width:1.92,crown:1.97,top:.47,radius:.872,cross:true},
  {name:'cq-young',width:.458,crown:.46,top:.771,radius:.194,cross:true},
  {name:'cq-fork',width:1.19,crown:1.21,top:.616,radius:.535,cross:true},
] as const

// 同一个驾驶或鸟瞰场景中的全部地块（包括已经载入的地块）使用相同的画质和交接距离。
interface TreeView {reduced:{value:number};range:{value:number}}
const views=new WeakMap<Materials,TreeView>()
export function cityTreeView(owner:Materials,low:boolean){
  let view=views.get(owner)
  if(!view){
    view={reduced:{value:Number(low)},range:{value:low?655:1190}}
    views.set(owner,view)
  }
  return view
}

export const cityTransition=`
  float cityFar(float meters,float reduced) {
    return smoothstep(mix(92.,46.,reduced),mix(142.,76.,reduced),meters);
  }
  float cityNoise(vec2 p) { return fract(52.982*fract(dot(p,vec2(.06711056,.00583715)))); }
`

/** 使用同一条线路的地表坐标稳定选取树形，换方向、重进站时不重新抽样。 */
export function cityTreeType(x:number,z:number,y:number,h:number,street:boolean){
  if(h<=3.35)return 3
  const hash=Math.imul(Math.round(x*13),83492791)^Math.imul(Math.round(z*37),29765797)
  const r=(hash>>>0)/4294967296
  if(street)return r<(y<225?.54:.27)?0:1
  const patch=.11*Math.sin(x*.038+z*.016)+.092*Math.cos(z*.051)
  if(r<.155+.54*patch)return 5
  if(r<(y<217?.53:.314)+patch)return 0
  return r>.87+patch*.45?5:2
}

/** 老林地记录把针叶树高放大过，换成宽冠乔木后折回相同的参考高度。 */
export function cityWoodHeight(word:number){
  const meters=(word>>2)*.01
  return (word&3)<2?meters/1.28:meters
}

type Point=[number,number,number]

/** 沿弯曲的树干建锥形截面；外侧枝干、叶簇与树冠顶部各有独立的立体朝向。 */
function treePrototype(type:number){
  const vertices:number[]=[],uv:number[]=[],detail:number[]=[],indices:number[]=[]
  const random=randomSeed(87361+type*9623)
  const tau=PI*2
  function tube(points:Point[],radii:number[],sides:number){
    const first=vertices.length/3
    let along=0
    const base=points.map(p=>new T.Vector3(...p))
    for(const [j,point] of base.entries()){
      const axis=base[Math.min(j+1,base.length-1)].clone().sub(base[Math.max(0,j-1)]).normalize()
      const left=new T.Vector3(0,0,1).cross(axis).normalize()
      const front=axis.clone().cross(left)
      if(j)along+=point.distanceTo(base[j-1])
      for(let i=0;i<sides;i++){
        const angle=i*tau/sides
        const reach=radii[j]*(1+.076*Math.sin(angle*3))
        const stem=point.clone().addScaledVector(left,reach*Math.cos(angle)).addScaledVector(front,reach*Math.sin(angle))
        vertices.push(stem.x,stem.y,stem.z)
        uv.push(i/sides,along)
        detail.push(0,.82+.21*Math.cos(angle+.42),0)
        if(!j)continue
        const a=first+j*sides+i,b=first+j*sides+(i+1)%sides
        indices.push(a-sides,b-sides,a,a,b-sides,b)
      }
    }
  }

  // 把枝叶排成弯曲的冠层片。每片都固定在枝梢上，转动镜头时有真实的前后视差。
  function spray(center:Point,angle:number,width:number,height:number,lean:number,form:number,light:number){
    const start=vertices.length/3
    const dx=Math.cos(angle),dz=Math.sin(angle)
    const tilt=Math.sin(lean),upright=Math.cos(lean)
    const flip=random()<.5
    const arc=.155+random()*.103
    for(let i=0;i<=2;i++)for(let j=0;j<=2;j++){
      const u=i*.5,v=j*.5
      const x=(u-.5)*width
      const up=(v-.5)*height
      const bow=(1.-(2*u-1)**2)*width*arc
      const depth=tilt*up-upright*bow
      const y=upright*up+tilt*bow
      vertices.push(center[0]+x*dx-depth*dz,center[1]+y,center[2]+x*dz+depth*dx)
      uv.push(flip?1-u:u,v)
      detail.push(form,light*(.74+.28*v+.067*(1.-Math.abs(2*u-1))),.39+.61*v)
      if(!i || !j)continue
      const k=start+i*3+j
      indices.push(k-4,k-3,k-1,k-1,k-3,k)
    }
  }

  function cluster(pos:Point,size:number,azimuth:number,light:number){
    const extent=size*(.87+.28*random())
    const h=size*(.71+.20*random())
    spray(pos,azimuth,extent,h,.24+random()*.19,2,light)
    spray(pos,azimuth+1.79,size*.88,h*.94,-.32+random()*.13,2,light*.96)
    spray([pos[0],pos[1]+h*.035,pos[2]],azimuth-.62,extent*.94,h,1.323+random()*.43,2,light*1.08)
  }

  if(type===3){
    for(let i=0;i<5;i++){
      const angle=i*2.39
      const reach=i===0?0:.18+random()*.11
      const h=i===0?1.52:1.03+random()*.37
      const pos:Point=[reach*Math.cos(angle),h*.255,reach*Math.sin(angle)]
      spray(pos,angle+.47,1.246+random()*.22,h,.15+random()*.29,3,.86+random()*.28)
    }
    spray([0,.31,0],.73,1.64,1.51,1.44,3,1.01)
    spray([0,.35,0],2.42,1.54,1.44,1.67,3,1.09)
  }else if(type===4){
    // 双福九江大道的新植行道树。细干高冠，斜支撑在主干靠下的位置收拢。
    tube([[0,-.076,0],[0,.08,0],[-.006,.41,.002],[.006,.655,.008],[.013,.89,.013]],
      [.015,.0105,.0085,.006,.003],7)
    for(let i=0;i<3;i++){
      const a=i*tau/3+.26
      tube([[Math.cos(a)*.139,-.043,Math.sin(a)*.139],[-.007,.337,0]],[.0062,.0054],5)
    }
    tube([[-.006,.316,0],[-.006,.345,0]],[.015,.014],8)
    for(let i=0;i<6;i++){
      const a=2.398*i
      const x=Math.cos(a),z=Math.sin(a)
      const reach=.103-i*.009
      const level=.641+i*.048+random()*.048
      const tip:Point=[reach*x,level,reach*z]
      tube([[.001,.483+i*.05,.004],[x*reach*.66,level-.079,z*reach*.66],tip],[.005,.003,.001],4)
      cluster(tip,.161+.029*random(),a,.84+level*.24)
    }
    cluster([.016,.9,.008],.185,2.38,1.18)
  }else if(type===5){
    // 靠坡一侧几根枝干从近地面分叉，树冠不对称，避免密林中每株树都一样高、一样圆。
    tube([[0,-.076,0],[0,.033,0],[.012,.179,-.026]],[.056,.042,.032],8)
    for(let i=0;i<3;i++){
      const a=i*2.236+.16
      const dx=Math.cos(a),dz=Math.sin(a)
      const length=[.264,.122,.16][i]
      const level=[.646,.814,.497][i]
      const end:Point=[length*dx,level,dz*length]
      const fork:Point=[.021+dx*length*.68,.308+i*.029,-.021+dz*length*.55]
      tube([[.004,.088,-.007],fork,[end[0],level-.099,end[2]],end],[.026,.018,.009,.003],6)
      const count=[5,6,4][i]
      for(let j=0;j<count;j++){
        const yaw=a+j*2.399
        const rise=level-.127+.179*j/count+random()*.085
        const tip:Point=[end[0]+Math.cos(yaw)*.143,rise,end[2]+Math.sin(yaw)*.15]
        tube([fork,[(end[0]+tip[0])*.5,rise-.11,(end[2]+tip[2])*.5],tip],[.012,.005,.0015],4)
        cluster(tip,.289+random()*.086,yaw,.616+.521*rise)
      }
      cluster(end,.385,a+1.57,1.12)
    }
  }else{
    // 李子坝的江侧树低处分叉，金开大道行道树更直，山坡密林枝梢高低错落。
    const river=type===0,avenue=type===1
    const first=avenue?.334:river?.264:.182
    const girth=river?.027:avenue?.018:.0205
    const drift=river?.071:avenue?.013:-.048
    const reach=river?.326:avenue?.192:.262
    const size=river?.343:avenue?.273:.328
    const stemAt=(h:number):Point=>[h*drift+.008*Math.sin(h*13),h,.012*Math.cos(h*7)-.012]
    tube([[-.006,-.075,0],[0,.005,0],stemAt(.072),stemAt(first*.87),stemAt(first+.12),stemAt(.62),stemAt(.836)],
      [girth*1.92,girth*1.61,girth*1.11,girth*.97,girth*.77,girth*.54,.004],8)
    if(!avenue)for(let i=0;i<5;i++){
      const a=i*tau/5
      const x=Math.sin(a)*girth,z=Math.cos(a)*girth
      tube([stemAt(.108),[x*1.35,.021,z*1.35],[x*2.69,-.042,z*2.69]],[.015,.019,.008],5)
    }
    const branches=river?7:6
    for(let i=0;i<branches;i++){
      const u=i/(branches-1)
      const azimuth=i*2.397+(random()-.5)*.37
      const dx=Math.cos(azimuth),dz=Math.sin(azimuth)
      const start=first+u*(.579-first)
      const root=stemAt(start)
      const width=reach*(.87+.17*random())*(1.-.24*u)
      const bend=(random()-.5)*.058
      const level=(avenue?.515:river?.542:.432)+u*(avenue?.246:.267)+random()*.044
      const fork:Point=[root[0]+width*dx*.49-bend*dz,start+(level-start)*.55,root[2]+width*dz*.49+bend*dx]
      const elbow:Point=[root[0]+width*dx*.19,start+.08,root[2]+width*dz*.19]
      tube([root,elbow,fork],[girth*.74,girth*.492,girth*.359],6)
      const branchLight=.76+u*.36
      for(const sign of [-1,1]){
        const endAngle=azimuth+sign*(.42+.32*random())
        const across=Math.cos(endAngle),along=Math.sin(endAngle)
        const tip:Point=[fork[0]+width*across*.47,level+sign*.044,fork[2]+width*along*.47]
        const mid:Point=[fork[0]+width*across*.33,fork[1]+(tip[1]-fork[1])*.36,fork[2]+width*along*.33]
        tube([fork,mid,tip],[girth*.334,girth*.171,.0027],4)
        const r=size*(.856+random()*.185)
        if(sign===1){
          spray([mid[0],mid[1]+r*.30,mid[2]],endAngle-PI*.5,r*1.21,r*1.13,.37,1,branchLight)
        }
        cluster(tip,r,endAngle-PI*.5,branchLight+random()*.11)
      }
    }
    cluster(stemAt(.781),size*1.19,1.938,1.22)
    cluster(stemAt(.85),size*.87,.539,1.25)
    cluster(stemAt(.654),size*1.32,-1.34,.84)
  }
  // 统一主干高度与投影占地上限，使远景轮廓、近景网格和离线道路避让用同一把尺子。
  let high=0,radius=0
  for(let i=0;i<vertices.length;i+=3){
    high=Math.max(high,vertices[i+1])
    radius=Math.max(radius,Math.hypot(vertices[i],vertices[i+2]))
  }
  const span=cityCrowns[type].radius/radius
  for(let i=0;i<vertices.length;i+=3){
    vertices[i]*=span
    vertices[i+1]*=.954/high
    vertices[i+2]*=span
  }
  return {vertices:new Float32Array(vertices),uv:new Float32Array(uv),detail:new Float32Array(detail),indices:new Uint16Array(indices)}
}

// 大连等城市无需为重庆树木构造顶点缓冲。
const prototypes:Array<ReturnType<typeof treePrototype>|undefined>=[]

export function cityTreeGeometry(type:number,capacity:number){
  const data=prototypes[type]??=treePrototype(type)
  const geo=new T.InstancedBufferGeometry()
  geo.setAttribute('position',new T.BufferAttribute(data.vertices,3))
  geo.setAttribute('uv',new T.BufferAttribute(data.uv,2))
  geo.setAttribute('botany',new T.BufferAttribute(data.detail,3))
  geo.setIndex(new T.BufferAttribute(data.indices,1))
  geo.setAttribute('tree',new T.InstancedBufferAttribute(new Float32Array(capacity*4),4).setUsage(T.DynamicDrawUsage))
  geo.setAttribute('variation',new T.InstancedBufferAttribute(new Float32Array(capacity*4),4).setUsage(T.DynamicDrawUsage))
  geo.instanceCount=0
  return geo
}

export function cityTreeMaterial(m:Materials,night:boolean,low:boolean,baking=false){
  const key='mountain-city-trees'+Number(night)+Number(baking)
  const existing=m.textures.get(key)
  if(existing)return existing as T.ShaderMaterial
  const mat=new T.ShaderMaterial({
    uniforms:{
      bough:{value:m.image('/world/foliage/cq-bough.webp')},
      crown:{value:m.image('/world/foliage/cq-crown.webp')},
      brush:{value:m.image('/world/foliage/cq-understory.webp')},
      reduced:cityTreeView(m,low).reduced,night:{value:Number(night)},time:{value:0},...atmosphere,
    },
    defines:baking?{BAKE_TREE:1}:{},
    vertexShader:`
      #include <common>
      #include <logdepthbuf_pars_vertex>
      attribute vec4 tree;
      attribute vec4 variation;
      attribute vec3 botany;
      uniform float reduced,time;
      varying vec2 uvLeaf;
      varying vec4 plant;
      varying vec4 light;
      ${cityTransition}
      void main(){
        vec3 ray=cameraPosition-tree.xyz;
        float range=length(ray);
        float nearAmount=1.-cityFar(range,reduced);
        #ifdef BAKE_TREE
          nearAmount=1.;
        #endif
        if(nearAmount<=0.){
          gl_Position=vec4(0.,0.,2.,1.);
          return;
        }
        float turn=variation.x;
        vec3 p=position*tree.w;
        #ifndef BAKE_TREE
          // 枝条局部弯曲仍以树干为中心，任何方向都不超过离线避让所用的最大半径。
          float shift=sin(position.y*6.4+variation.z*6.283)*.073;
          float curl=.135*(variation.z-.5)*position.y;
          p.xz=mat2(cos(curl),sin(curl),-sin(curl),cos(curl))*p.xz;
          p.xz*=vec2(.938+shift*.82,.938-shift*.82);
          p.y+=tree.w*position.x*shift*.55;
        #endif
        p.xz=mat2(cos(turn),sin(turn),-sin(turn),cos(turn))*p.xz*variation.y;
        #ifndef BAKE_TREE
          float phase=tree.x*.18+tree.z*.091+time*1.17;
          p.xz+=botany.z*min(tree.w,10.)*.0038*vec2(sin(phase+p.y*.47),cos(phase*.74+p.x*.47));
        #endif
        gl_Position=projectionMatrix*viewMatrix*vec4(tree.xyz+p,1.);
        uvLeaf=uv;
        plant=vec4(botany.x,nearAmount,length(ray),p.y);
        light=vec4(botany.y,variation.z,variation.w,position.y);
        #ifndef BAKE_TREE
          float face=dot(p.xz,vec2(-.73,.68))/max(tree.w*.48,.18);
          light.x*=1.+face*.21;
        #endif
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform sampler2D bough,crown,brush;
      uniform vec3 airColor,seasonTone;
      uniform float sunStrength,night,cloudHaze,wetness,snowfall;
      varying vec2 uvLeaf;
      varying vec4 plant;
      varying vec4 light;
      ${cityTransition}
      ${landscapeHaze}
      void main(){
        if(plant.y<1. && cityNoise(gl_FragCoord.xy)<1.-plant.y)discard;
        vec3 c;
        if(plant.x<.5){
          float grain=sin(uvLeaf.x*77.+sin(plant.w*4.)*.52)+.62*cos(uvLeaf.x*171.+plant.w*.66);
          c=vec3(.113,.091,.065)*(.91+.102*grain)*mix(.66,1.,smoothstep(0.,.86,plant.w));
          // 行道树下方的刷白线随树干高度略有差异。
          if(light.z>.5 && plant.w<.93+.26*light.y+.018*grain)c=vec3(.565,.551,.507)*(.91+.044*grain);
        }else{
          vec4 leaf=plant.x<1.5?texture2D(bough,uvLeaf):plant.x<2.5?texture2D(crown,uvLeaf):texture2D(brush,uvLeaf);
          if(leaf.a<.32)discard;
          c=leaf.rgb*vec3(.94,.995,.91);
          c*=vec3(.811+.399*light.y,.827+.332*light.y,.901+.186*(1.-light.y));
          c*=.93+.20*clamp(light.w,0.,1.);
        }
        c*=light.x;
        #ifndef BAKE_TREE
          if(plant.x>.5){
            float luminance=dot(c,vec3(.21,.72,.07));
            c*=mix(vec3(1.),vec3(1.14,1.11,.88),seasonTone.x);
            c=mix(c,luminance*vec3(1.39,.87,.41),(.31*seasonTone.y+.25*seasonTone.z)*(.53+.41*light.y));
            c=mix(c,vec3(.686,.771,.846),snowfall*smoothstep(.57,1.04,light.w)*.47);
          }
          c*=(.73+.37*sunStrength)*(1.-wetness*.21)*(1.-night*.855);
          c=mix(c,airColor,landscapeFog(plant.z,cloudHaze));
        #endif
        gl_FragColor=vec4(c,1.);
        #include <colorspace_fragment>
        #include <logdepthbuf_fragment>
      }`,
    side:T.DoubleSide,toneMapped:false,
  })
  m.textures.set(key,mat)
  return mat
}

interface Cluster {
  records:number[]
  mesh?:T.Mesh<T.InstancedBufferGeometry,T.ShaderMaterial>
}

/** 每个近景地块按树形合批。只在距上次位置约 16 米或出现新地块数据时更新实例。 */
export class CityStand {
  private clusters:Cluster[]=cityCrowns.map(()=>({records:[]}))
  private lastEye=new T.Vector3(Infinity,Infinity,Infinity)
  private pending=false
  private bounds=new T.Box3()
  private point=new T.Vector3()
  constructor(private parent:T.Group,private m:Materials,private night:boolean,private low:boolean){}

  add(kind:number,x:number,y:number,z:number,h:number,yaw:number,reach:number,tone:number){
    this.bounds.expandByPoint(this.point.set(x,y,z))
    this.clusters[kind].records.push(x,y,z,h,yaw,reach,tone,Number(kind===1))
    this.pending=true
  }

  update(eye:T.Vector3,elapsed:number,low=this.low){
    if(low!==this.low){
      const view=cityTreeView(this.m,low)
      view.reduced.value=Number(low)
      view.range.value=low?655:1190
      this.low=low
      this.pending=true
    }
    const changed=this.pending || eye.distanceToSquared(this.lastEye)>16**2
    const distance=this.low?96:162
    if(changed && this.bounds.distanceToPoint(eye)>distance){
      for(const {mesh} of this.clusters)if(mesh)mesh.visible=false
      this.lastEye.copy(eye)
      this.pending=false
      return
    }
    for(const [type,cluster] of this.clusters.entries()){
      if(cluster.mesh)cluster.mesh.material.uniforms.time.value=elapsed%1024
      if(!changed || !cluster.records.length)continue
      const {records}=cluster
      const near:number[]=[]
      for(let i=0;i<records.length;i+=8){
        if((records[i]-eye.x)**2+(records[i+1]-eye.y)**2+(records[i+2]-eye.z)**2<distance*distance)near.push(i)
      }
      if(!near.length){
        if(cluster.mesh)cluster.mesh.visible=false
        continue
      }
      if(!cluster.mesh || cluster.mesh.geometry.getAttribute('tree').count<near.length){
        cluster.mesh?.geometry.dispose()
        cluster.mesh?.removeFromParent()
        const capacity=Math.max(32,2**Math.ceil(Math.log2(near.length)))
        cluster.mesh=new T.Mesh(cityTreeGeometry(type,capacity),cityTreeMaterial(this.m,this.night,this.low))
        cluster.mesh.name='重庆近景树木 '+cityCrowns[type].name
        cluster.mesh.frustumCulled=false
        this.parent.add(cluster.mesh)
      }
      cluster.mesh.material.uniforms.time.value=elapsed%1024
      const geometry=cluster.mesh.geometry
      const trees=geometry.getAttribute('tree'),variation=geometry.getAttribute('variation')
      for(const [slot,i] of near.entries()){
        trees.setXYZW(slot,records[i],records[i+1],records[i+2],records[i+3])
        variation.setXYZW(slot,records[i+4],records[i+5],records[i+6],records[i+7])
      }
      geometry.instanceCount=near.length
      for(const attribute of [trees,variation]){
        if(attribute instanceof T.InstancedBufferAttribute){
          attribute.clearUpdateRanges()
          attribute.addUpdateRange(0,near.length*4)
        }
        attribute.needsUpdate=true
      }
      cluster.mesh.visible=true
    }
    if(changed)this.lastEye.copy(eye)
    this.pending=false
  }
}
