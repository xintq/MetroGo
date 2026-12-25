import * as T from 'three'
import type { Track } from './track'
import { atmosphere, landscapeHaze } from './weather'
import {cityAvenue,detachedRails} from './tram-avenue'
import {tramEnds} from './tram-terminals'

const SIZE=1024
const STEP=1.5
const WIDTH=STEP*SIZE
const CEILING=6.17
// 洞外可见距离为 260 米。离线按两股轨道分别检查前 282 米，额外覆盖采样步长和格网半径。
const PORTAL_RANGE=268
// 标高先加 512。连续深埋区再偏移一个独立的值域，仍只需原来的单通道纹理。
const BURIED=2048
// 洞口纵坡上，一个栅格可能来自前后约四米的断面。预留坡差，确保单轨槽底上不露出草地。
const MONORAIL_TUNNEL_FLOOR=-2.02

/**
 * 同一块山体上可以有一条地表道路和一条地下轨道。
 * 沿双线中心以 1 米间隔写入轨面高度，只剔除衬砌里面的地表片元，山顶仍然完整。
 */
export class TrackClearance {
  private center=Infinity
  private samples:Float32Array
  private field:T.DataTexture
  private channels:number
  private origin=new T.Vector2()
  private pixelSize=new T.Vector2()
  private materials=new WeakSet<T.Material>()
  private objects=new WeakSet<T.Object3D>()

  private floor:number

  constructor(private track:Track) {
    // 202 路有独立的桥下道路。高架和街面分别占用一个高度通道，不能互相覆盖。
    this.channels=track.line.id==='dl202'?2:1
    this.samples=new Float32Array(SIZE*SIZE*this.channels)
    this.field=new T.DataTexture(this.samples,SIZE,SIZE,this.channels===2?T.RGFormat:T.RedFormat,T.FloatType)
    this.floor=track.line.kind==='monorail'?-1.65:-.48
    this.field.minFilter=this.field.magFilter=T.NearestFilter
    this.field.generateMipmaps=false
  }

  private mark(x:number,z:number,y:number,radius:number,channel=0,negative=false,nearest?:Map<number,number>) {
    const u=(x-this.origin.x)/STEP-.5,v=(z-this.origin.y)/STEP-.5
    const r=radius/STEP
    const left=Math.max(0,Math.ceil(u-r))
    const right=Math.min(SIZE-1,Math.floor(u+r))
    const bottom=Math.min(SIZE-1,Math.floor(v+r))
    for(let row=Math.max(0,Math.ceil(v-r));row<=bottom;row++) {
      const remaining=r*r-(row-v)**2
      for(let col=left;col<=right;col++){
        const dx2=(col-u)**2
        if(dx2>remaining)continue
        const index=(row*SIZE+col)*this.channels+channel
        if(nearest){
          const gap=dx2+(row-v)**2
          if(gap>=(nearest.get(index)??Infinity))continue
          nearest.set(index,gap)
        }
        this.samples[index]=(y+512)*(negative?-1:1)
      }
    }
  }

  align(distance:number) {
    if(Math.abs(this.center-distance)<132)return
    this.center=distance
    const frame=this.track.frame(distance)
    const street=this.track.line.kind==='tram'
    const ends=street?tramEnds(this.track):undefined
    this.origin.set(Math.floor(frame.x/STEP)*STEP-WIDTH*.5,Math.floor(frame.z/STEP)*STEP-WIDTH*.5)
    this.samples.fill(0)
    // d 单调递增。两孔洞门可能错开，用两个滑动窗口，各自只查看一次每个 4 米断面。
    const scanned=[-Infinity,-Infinity]
    const lastOpen=[-Infinity,-Infinity]
    const tunnelOffset=(d:number,opposite:boolean)=>{
      const side=Number(opposite)
      const first=Math.max(scanned[side]+4,Math.ceil((d-PORTAL_RANGE)/4)*4)
      for(let at=first;at<=d+PORTAL_RANGE;at+=4){
        if(this.track.environment(at,opposite)!=='tunnel')lastOpen[side]=at
        scanned[side]=at
      }
      return d-lastOpen[side]<=PORTAL_RANGE?0:BURIED
    }
    for(let d=Math.floor(distance)-770;d<=distance+770;d++) {
      if(d<this.track.railStart || d>this.track.railEnd)continue
      if(ends && (d<ends.first.distance || d>ends.last.distance))continue
      const here=this.track.frame(d)
      const gap=this.track.gap(d)
      const tunnel=this.track.environment(d)==='tunnel'
      const platform=this.track.platform(d,6)
      if(this.track.divided(d)){
        // 两孔独立的山岭隧道只裁掉各自内壁，保留两线间的山脊、道路和树木。
        for(const opposite of [false,true]){
          const f=opposite?this.track.frame(d,true):here
          const inside=this.track.environment(d,opposite)==='tunnel'
          const level=inside?f.y+tunnelOffset(d,opposite):f.y
          this.mark(f.x,f.z,level,inside?4.48:3.58,0,inside)
          if(!platform)continue
          for(let offset=4;offset<=13;offset+=3){
            const p=f.local(opposite?offset:-offset,0)
            this.mark(p.x,p.z,level,3.54,0,inside)
          }
        }
        continue
      }
      const recessed=tunnel && !street
      // 共用的高度格同时覆盖两股轨道。错开的洞门按较深的一孔决定是否需要裁切。
      const level=recessed?here.y+Math.max(tunnelOffset(d,false),tunnelOffset(d,true)):here.y
      const avenue=this.channels===2?cityAvenue(this.track,d):undefined
      if(avenue){
        // 沿道路横断面分小圆写入，坡道上不能用十几米外的下一段标高覆盖车轮所在处。
        const x=Math.cos(avenue.yaw),z=-Math.sin(avenue.yaw)
        const half=10.05-avenue.shrink
        for(let i=-4;i<=4;i++)this.mark(avenue.x+x*half*i/4,avenue.z+z*half*i/4,avenue.y,2.52,1)
      }
      const dedicated=avenue && detachedRails(this.track.chainage(d))
      // 向家岗两洞之间的土坡高于轨面。按洞内宽度裁到挡墙背后，
      // 留出 1.5 米栅格的半条对角线，避免墙内侧出现地表碎片。
      const recessedCut=this.track.line.id==='cq6' && this.track.cutting(d)
      const radius=dedicated?(platform?6.2:3.15):street?10.24:platform?.right?10.24:
        tunnel || recessedCut?4.48:3.58
      const dx=-Math.cos(here.yaw),dz=Math.sin(here.yaw)
      const steps=Math.ceil(gap/2.06)
      for(let n=0;n<=steps;n++){
        const side=gap*n/steps
        this.mark(here.x+side*dx,here.z+side*dz,level,radius,0,recessed)
      }
    }
    // 离开电车轨道后分别沿两股汽车道留空，不能在旧轨道切线方向挖掉整片地面。
    // 负号在电车线只代表站外车道。普通地铁使用自己的高度场，负号表示隧道。
    if(ends)for(const end of [ends.first,ends.last]){
      if(Math.abs(distance-end.distance)>WIDTH*.72+350)continue
      // 华乐街坡道上相邻几个断面可相差半米。每格采用最近的一条车轴线，不能由上坡端覆盖下坡端。
      const nearest=new Map<number,number>()
      for(const lane of end.model.lanes){
        for(let i=0;i<lane.length;i+=4){
          this.mark(lane[i]*.001,lane[i+2]*.001,lane[i+1]*.001,3.35,0,true,nearest)
        }
      }
    }
    this.field.needsUpdate=true
  }

  /** 使用相同网格做离线净空回归检查。提供眼高时检查已验收车行面，否则检查普通地景。 */
  excludes(x:number,y:number,z:number,roadEye?:number) {
    const u=Math.floor((x-this.origin.x)/STEP)
    const v=Math.floor((z-this.origin.y)/STEP)
    if(u<0 || v<0 || u>=SIZE || v>=SIZE)return false
    const first=(v*SIZE+u)*this.channels
    for(let i=0;i<this.channels;i++){
      const value=this.samples[first+i]
      const deep=value < -BURIED
      const level=Math.abs(value)-512-(deep?BURIED:0)
      if(roadEye!==undefined){
        if(this.track.line.kind==='tram'?value<=0:!deep || roadEye>=level+CEILING)continue
      }
      const height=y-level
      const bottom=value<0 && this.track.line.kind==='monorail'?MONORAIL_TUNNEL_FLOOR:this.floor
      if(value!==0 && height>=bottom && height<=CEILING)return true
    }
    return false
  }

  camera(camera:T.PerspectiveCamera,canvas:{width:number;height:number}) {
    camera.updateMatrixWorld()
    this.pixelSize.set(2/canvas.width,2/canvas.height)
  }

  // 只绑定地表专用材质。轨道、站台和车厢使用独立材质，不能一同剔除。
  private protect(mat:T.Material) {
    // 道岔尖轨必须伸入正线。它们与路面使用不同的专用材质，不能被地表避让区截断。
    if(mat.userData.railTurnout || mat.userData.railCover)return
    if(this.materials.has(mat))return
    this.materials.add(mat)
    const key=mat.customProgramCacheKey()
    const compile=mat.onBeforeCompile
    // 路面和地形共用随车移动的高度场，靠近桥孔才采样柔和的遮蔽。上跨公路不受下层轨道影响。
    const surface=mat instanceof T.ShaderMaterial && !!(mat.uniforms.tar || mat.uniforms.earth)
    // 电车街的基础地形已在离线阶段逐面压到路面和轨床下方。
    // 站台边缘仍需完整的地面铺底。只从楼体、旧路网和植被上扣掉行车空间。
    const streetcar=this.track.line.kind==='tram'
    const soil=mat instanceof T.ShaderMaterial && !!mat.uniforms.earth
    const continuousSoil=streetcar && soil
    const approvedStreet=!!mat.userData.surveyedStreet
    const checked=mat.userData.surveyedStreet==='lane' || mat.userData.surveyedStreet==='support'
    const monorail=this.track.line.kind==='monorail'
    mat.customProgramCacheKey=()=>key+'-rail-clearance-v11'+(monorail?'-monorail':'')+
      (surface?'-ground':'')+(continuousSoil?'-continuous':soil?'-terrain':'')+
      (approvedStreet?(streetcar?'-tram-street':checked?'-lane':'-street'):'')
    mat.onBeforeCompile=(shader,renderer)=>{
      compile.call(mat,shader,renderer)
      shader.uniforms.railField={value:this.field}
      shader.uniforms.railOrigin={value:this.origin}
      shader.uniforms.railPixelSize={value:this.pixelSize}
      // gl_FragCoord.w 是观察空间深度的倒数，不受透视远平面量化影响。
      // 只缓存目标尺寸。取本次绘制的真实投影和视图矩阵，避免转动镜头或切换反射相机时
      // 用上一个方向的射线裁掉别处的路面。相机的正交旋转用行向量右乘即可还原。
      const prefix=`
        uniform sampler2D railField;
        uniform vec2 railOrigin;
        uniform vec2 railPixelSize;
        uniform mat4 projectionMatrix;
        float railDatum(float layer) {
          return layer < -${BURIED.toFixed(1)} ? layer+${BURIED.toFixed(1)} : layer;
        }
        vec3 landscapeRay() {
          vec2 scale=vec2(projectionMatrix[0].x,projectionMatrix[1].y);
          vec2 ray=(gl_FragCoord.xy*railPixelSize-1.+projectionMatrix[2].xy)/scale;
          return vec3(ray,-1.)/gl_FragCoord.w;
        }
        ${surface?`
        float bridgeShade=0.;
        float occlusion(vec2 cell,float groundY) {
          float gap=abs(railDatum(texture2D(railField,cell).r))-512.-groundY;
          return smoothstep(1.75,4.35,gap)*(1.-smoothstep(15.,32.,gap));
        }
        float underSpan(vec2 cell,float groundY) {
          vec2 offset=cell*${SIZE.toFixed(1)}-.5;
          vec2 base=(floor(offset)+.5)/${SIZE.toFixed(1)};
          vec2 t=fract(offset);
          vec2 stepCell=vec2(1./${SIZE.toFixed(1)},0.);
          float a=mix(occlusion(base,groundY),occlusion(base+stepCell,groundY),t.x);
          float b=mix(occlusion(base+stepCell.yx,groundY),occlusion(base+stepCell.xx,groundY),t.x);
          return mix(a,b,t.y);
        }` : ''}
        void honorClearance() {
          vec3 point=cameraPosition+landscapeRay()*mat3(viewMatrix);
          vec2 cell=(point.xz-railOrigin)/${WIDTH.toFixed(1)};
          if(cell.x<0. || cell.y<0. || cell.x>=1. || cell.y>=1.)return;
          vec2 layers=texture2D(railField,cell).rg;
          bool buried=layers.r < -${BURIED.toFixed(1)};
          layers.r=railDatum(layers.r);
          vec2 above=point.y-(abs(layers)-512.);
          ${continuousSoil?'':approvedStreet && !streetcar?`
          // 车行面、车辆及公路支座在洞口附近按实际拱形逐面验算。挡墙的下部可能伸入山体，
          // 仍须全程避让衬砌。在连续深埋区，所有路网材质都要避让。
          float bottom=${monorail?MONORAIL_TUNNEL_FLOOR:this.floor};
          if(${checked?'buried':'layers.r<0.'} && above.r>=bottom && above.r<=${CEILING}
              && cameraPosition.y<abs(layers.r)-512.+${CEILING})discard;` : approvedStreet?`
          if(layers.r>0. && above.r>=${this.floor} && above.r<=${CEILING})discard;
          if(layers.g>0. && above.g>=${this.floor} && above.g<=${CEILING})discard;`:`
          float bottom=${monorail?`layers.r<0. ? ${MONORAIL_TUNNEL_FLOOR} : ${this.floor}`:this.floor};
          // 俯视时保留盖在隧道顶上的原地面。进洞后仍需清掉侵入衬砌的土层。
          if(layers.r!=0. && above.r>=bottom && above.r<=${CEILING}
            ${soil?`&& (layers.r>0. || cameraPosition.y<abs(layers.r)-512.+${CEILING})`:''})discard;
          if(layers.g>0. && above.g>=${this.floor} && above.g<=${CEILING})discard;`}
          ${surface?`
          float range=length(landscapeRay());
          if(range<175.)bridgeShade=underSpan(cell,point.y)*(1.-smoothstep(106.,175.,range));` : ''}
        }
      `
      if(surface){
        shader.fragmentShader=shader.fragmentShader.replace('#include <colorspace_fragment>',`
          gl_FragColor.rgb*=1.-bridgeShade*(.26+.32*sunStrength);
          #include <colorspace_fragment>`)
      }
      // 标准材质的线性雾会在约一公里处把楼体完全染成天空色，山坡却仍然可见。
      // 只调整地景材质，保持隧道、轨道、站台和列车的近景雾效。
      if(shader.fragmentShader.includes('#include <fog_fragment>')){
        shader.uniforms.landscapeAir=atmosphere.airColor
        shader.uniforms.landscapeCloud=atmosphere.cloudHaze
        shader.fragmentShader=shader.fragmentShader
          .replace('#include <fog_pars_fragment>',`
            uniform vec3 landscapeAir;
            uniform float landscapeCloud;
            ${landscapeHaze}
          `)
          .replace('#include <fog_fragment>','')
          .replace('#include <colorspace_fragment>',`
            float mistAmount=landscapeFog(length(landscapeRay()),landscapeCloud);
            gl_FragColor.rgb=mix(gl_FragColor.rgb,landscapeAir,mistAmount);
            #include <colorspace_fragment>
          `)
      }
      shader.fragmentShader=prefix+shader.fragmentShader.replace(/void\s+main\s*\(\s*(?:void)?\s*\)\s*\{/,s=>s+'\n honorClearance();\n')
    }
    mat.needsUpdate=true
  }

  watch(object:T.Object3D) {
    if(this.objects.has(object))return
    this.objects.add(object)
    if(object instanceof T.Mesh){
      for(const mat of Array.isArray(object.material)?object.material:[object.material])this.protect(mat)
    }
    // 山体和树冠是异步添加的，需要与地表网格遵守同一条净空边界。
    if(object instanceof T.Group) object.addEventListener('childadded',event=>this.watch(event.child))
    for(const child of object.children)this.watch(child)
  }

  dispose() {
    this.field.dispose()
  }
}
