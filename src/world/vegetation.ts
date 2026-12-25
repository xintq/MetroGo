import * as T from 'three'
import { type Materials, randomSeed, PI } from './primitives'
import type { GeoTile } from './street-projection'
import { inflated } from './street-data'
import { GroundShade } from './ground-shade'
import { atmosphere, landscapeHaze } from './weather'
import { PineStand,pineTransition } from './pine-stands'
import { cityCrowns,cityTreeView,cityTransition,cityTreeType,cityWoodHeight,type CityStand } from './chongqing-trees'
import type { UnderWater } from './river-city'
import { terracePlants } from './terrace'

// 烘焙正交相机对准树干中心，树根落在贴图底部以上 2% 处。
const species=[
  {name:'pine',width:.5137,crown:.5264,top:.62},
  {name:'fir',width:.4429,crown:.4495,top:.67},
  {name:'deciduous',width:.8611,crown:1.0847,top:.77},
  {name:'shrub',width:1.1795,crown:1.1739,top:.56},
  {name:'pine-coast',width:.963636,crown:.963636,top:.58597,cross:true},
  {name:'pine-ridge',width:.8,crown:.8,top:.59661,cross:true},
  ...cityCrowns,
]
const firstCity=species.length-cityCrowns.length
type RecordSet={roots:number[];close:Set<number>}[]
const empty=():RecordSet=>species.map(()=>({roots:[],close:new Set()}))
function add(sets:RecordSet,kind:number,x:number,y:number,z:number,h:number,detail=false){
  const block=sets[kind]
  if(detail)block.close.add(block.roots.length/4)
  block.roots.push(x,y,z,h)
}

/** 松树品种按同一片林带的位置选取，正反向、低画质或折返不会重新抽取。 */
export function pineShape(x:number,z:number,altitude:number) {
  const seed=Math.imul(Math.round(x*13),73856093)^Math.imul(Math.round(z*19),19349663)
  const dice=(seed>>>0)/4294967296
  const stand=.095*Math.sin(x*.021-z*.009)
  const coast=altitude<62
  if(dice<(coast?.54:.24)+stand)return 4
  if(dice<(coast?.79:.73))return 5
  return 0
}

function treeMaterial(m:Materials,kind:number,night:boolean,low:boolean) {
  const size=species[kind]
  const city=kind>=firstCity
  const key='grove-'+size.name+(low && !city?'-low':'')
  const existing=m.textures.get(key)
  if(existing)return existing
  const shader=new T.ShaderMaterial({
    defines:city?{CQ_BROADLEAF:1}:{},
    uniforms:{
      sideView:{value:m.image(`/world/foliage/${size.name}.webp`)},
      topView:{value:m.image(`/world/foliage/${size.name}-top.webp`)},
      crossView:{value:size.cross?m.image(`/world/foliage/${size.name}-cross.webp`):null},
      canopy:{value:new T.Vector3(size.width,size.crown,size.top)},
      night:{value:night?1:0},...atmosphere,
      ...(city?cityTreeView(m,low):{range:{value:low?655:1190},reduced:{value:Number(low)}}),
    },
    vertexShader:`
      #include <common>
      #include <logdepthbuf_pars_vertex>

      attribute vec4 tree;
      attribute vec4 variation;
      uniform vec3 canopy;
      uniform float night,range,sunStrength,reduced;
      varying vec2 uvPlant;
      varying float mist,part,flatWeight;
      varying vec3 tint;
      ${city?cityTransition:pineTransition}
      void main(){
        part=position.z;
        uvPlant=position.xy;
        float height=tree.w;
        vec3 ray=cameraPosition-tree.xyz;
        float distanceFromEye=length(ray);
        #ifdef CQ_BROADLEAF
          flatWeight=cityFar(distanceFromEye,reduced);
        #else
          flatWeight=variation.w>.5?flatPine(distanceFromEye):1.;
        #endif
        float elevation=abs(ray.y)/max(1.,distanceFromEye);
        float radius=height*variation.y;
        #ifndef CQ_BROADLEAF
          if(height<1.75)radius*=2.1;
        #endif
        vec3 delta=vec3(0.);
        float lod=1.-smoothstep(range*.71,range,distanceFromEye);
        // 远处只绘制一个面向观察者的树冠。近处保留三片相交立面和俯视层。
        float limit=mix(238.,115.,reduced)+height*2.;
        if(flatWeight<=0. || distanceFromEye>range || (part>0.5 && part<2.5 && distanceFromEye>limit)
              || (part>2.5 && (elevation<.15 || distanceFromEye>480.))) {
          gl_Position=vec4(0.,0.,2.,1.);
          return;
        }
        float turn=variation.x+part*${size.cross?'(-1.57079633)':'1.04719755'};
        if(part>2.5) {
          float angle=variation.x;
          vec2 offset=(position.xy-.5)*canopy.y*radius;
          ${size.cross?'offset.y=-offset.y;':''}
          delta.xz=mat2(cos(angle),sin(angle),-sin(angle),cos(angle))*offset;
          delta.y=height*(canopy.z-.065*abs(2.*position.x-1.));
        } else {
          vec2 axis=vec2(cos(turn),sin(turn));
          if(part<.5) {
            vec2 viewAxis=vec2(ray.z,-ray.x)/max(.001,length(ray.xz));
            if(dot(axis,viewAxis)<0.)viewAxis=-viewAxis;
            axis=normalize(mix(axis,viewAxis,smoothstep(limit*${city?'.56':'.27'},limit*.82,distanceFromEye)));
          }
          delta.xz=axis*(position.x-.5)*canopy.x*radius;
          delta.y=height*(position.y-.034);
        }
        vec3 p=tree.xyz+delta*vec3(1.,.51+lod*.49,1.);
        float openLight=part>2.5?1.:.63+.43*position.y;
        float warmth=variation.z;
        float lighting=(.73+.37*sunStrength)*mix(1.,.143,night);
        #ifdef CQ_BROADLEAF
          // 远景已包含真实分枝的明暗。只加与植株相关的色偏，避免换景时树冠变黑。
          tint=vec3(.794+.397*warmth,.837+.334*warmth,1.09-.186*warmth)*lighting;
        #else
          tint=vec3(.86+.27*warmth,.99+.10*warmth,.85+.14*(1.-warmth))*openLight*lighting*(.84+.27*variation.y);
        #endif
        mist=distanceFromEye;
        gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      #include <common>
      ${landscapeHaze}
      #include <logdepthbuf_pars_fragment>

      uniform sampler2D sideView,topView,crossView;
      uniform vec3 airColor,seasonTone;
      uniform float cloudHaze,wetness,snowfall,night,range;
      varying vec2 uvPlant;
      varying float mist,part,flatWeight;
      varying vec3 tint;
      ${city?cityTransition:pineTransition}
      void main(){
        if(flatWeight<1. && ${city?'cityNoise':'pixelNoise'}(gl_FragCoord.xy)>=flatWeight)discard;
        vec4 plant=part>2.5?texture2D(topView,uvPlant):
          ${size.cross?'part>.5?texture2D(crossView,uvPlant):':''}texture2D(sideView,uvPlant);
        float farLeaf=smoothstep(86.,450.,mist);
        if(plant.a<mix(.32,.19,farLeaf))discard;
        // 在半透明叶片边缘使用本地树叶颜色。与地表使用相同的雾密度，不把远树漂成白点。
        vec3 c=plant.rgb*tint*(1.-.19*wetness);
        #ifdef CQ_BROADLEAF
        float luma=dot(c,vec3(.21,.72,.07));
        c*=mix(vec3(1.),vec3(1.14,1.11,.88),seasonTone.x);
        c=mix(c,luma*vec3(1.39,.87,.41),(.31*seasonTone.y+.25*seasonTone.z)*.74);
        float snow=part>2.5?.6:smoothstep(.57,1.04,uvPlant.y);
        c=mix(c,vec3(.686,.771,.846)*(1.-night*.855),snowfall*snow*.47);
        #else
        if(${kind===3?'true':'false'})c=mix(c,vec3(.12,.197,.058)*(1.-night*.8),.19);
        float luma=dot(c,vec3(.2126,.7152,.0722));
        c=mix(c,vec3(.034,.091,.031)*(1.-night*.88),.12+.32*farLeaf);
        const float deciduous=${kind===2 || kind===3?'1.':'.12'};
        ${size.cross?'c=c*vec3(1.035,1.08,1.085)+vec3(.004,.012,.008)*(1.-night*.88);':''}
        c*=mix(vec3(1.),vec3(1.13,1.19,.94),seasonTone.x*deciduous);
        float leaf=deciduous*smoothstep(.02,.135,luma);
        c=mix(c,vec3(1.73,.84,.21)*luma,leaf*seasonTone.y*.88);
        c=mix(c,vec3(.94,.82,.67)*luma,seasonTone.z*(.38+.56*deciduous));
        float snow=part>2.5?.71:smoothstep(.047,.29,luma)*smoothstep(.15,.83,uvPlant.y);
        c=mix(c,vec3(.69,.78,.85)*(1.-night*.83),snowfall*snow);
        #endif
        float fog=landscapeFog(mist,cloudHaze);
        vec3 distant=vec3(.053,.108,.043)*(1.-night*.83);
        c=mix(c,distant,smoothstep(.82*range,range,mist)*.69);
        gl_FragColor=vec4(mix(c,airColor,fog),1.);
        #include <colorspace_fragment>
        #include <logdepthbuf_fragment>
      }`,
    side:T.DoubleSide,toneMapped:false,
  })
  m.textures.set(key,shader)
  return shader
}

function draw(group:T.Group,m:Materials,records:RecordSet,low:boolean,night:boolean,random:()=>number,pines?:PineStand,cityStand?:CityStand) {
  for(const [kind,{roots:plants,close}] of records.entries()) {
    const n=plants.length/4
    if(!n)continue
    const positions:number[]=[],triangles:number[]=[]
    for(const plane of low || species[kind].cross?[0,1,3]:[0,1,2,3]) {
      const i=positions.length/3
      positions.push(0,0,plane,1,0,plane,0,1,plane,1,1,plane)
      triangles.push(i,i+1,i+2,i+2,i+1,i+3)
    }
    const geometry=new T.InstancedBufferGeometry()
    geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3))
    geometry.setIndex(triangles)
    const variation=new Float32Array(n*4)
    const roots=new Float32Array(plants)
    const bounds=new T.Box3()
    const base=new T.Vector3()
    for(let i=0;i<n;i++) {
      base.fromArray(roots,i*4)
      bounds.expandByPoint(base)
      const k=i*4
      if(cityStand && kind>=firstCity){
        // 哈希仅依赖落点，与异步林木载入顺序及低画质抽样无关。
        const seed=Math.imul(Math.round(base.x*17),73856093)^Math.imul(Math.round(base.z*31),19349663)
        const appearance=randomSeed(seed)
        variation[k]=appearance()*PI*2
        variation[k+1]=.773+appearance()*.297
        variation[k+2]=appearance()
        cityStand.add(kind-firstCity,base.x,base.y,base.z,roots[k+3],variation[k],variation[k+1],variation[k+2])
        continue
      }
      variation[k]=random()*PI*2
      variation[k+1]=species[kind].cross?.73+random()*.32:.9+random()*.42
      variation[k+2]=random()
      if(pines && close.has(i)){
        variation[k+3]=1
        const reach=variation[k+1]*(kind===4?1.32:kind===5?1.08:.82)
        pines.add(base.x,base.y,base.z,roots[k+3],variation[k],reach,variation[k+2])
      }
    }
    geometry.instanceCount=n
    geometry.boundingSphere=bounds.expandByScalar(22).getBoundingSphere(new T.Sphere())
    geometry.setAttribute('tree',new T.InstancedBufferAttribute(roots,4))
    geometry.setAttribute('variation',new T.InstancedBufferAttribute(variation,4))
    const plant=new T.Mesh(geometry,treeMaterial(m,kind,night,low))
    plant.name='地表植被 '+species[kind].name
    group.add(plant)
  }
}


/** 小范围补建的洞顶和护坡没有地块纹理，树根直接取细分坡面上的顶点。 */
export function slopePlants(group:T.Group,m:Materials,points:T.Vector3[],night:boolean,seed:number,pineBelt=false){
  const rng=randomSeed(seed)
  const plants=empty()
  for(const p of points){
    const tree=rng()>(pineBelt?.38:.78)
    const height=tree?3.7+2.5*rng():1.12+1.57*rng()
    const species=tree?(pineBelt?0:2):3
    add(plants,species,p.x,p.y-.16,p.z,height)
  }
  draw(group,m,plants,false,night,rng)
}

/** 将树冠的遮蔽权重写入与三角网相同的坐标系，坡地也能贴合树根。 */
function treeShade(owner:Materials,key:string,tile:GeoTile,material:T.ShaderMaterial,low:boolean,underWater?:UnderWater,city=false,margins?:number[],prepared?:GroundShade) {
  const walls=low?tile.wallShade?.low:tile.wallShade?.full
  const shade=prepared??new GroundShade(owner,key,low,city,walls,!!margins)
  if(!prepared && !walls)shade.projectWalls(tile,underWater)
  if(margins)shade.projectMargins(tile,margins)
  material.uniforms.groundShade.value=shade.texture
  const {c}=tile
  const dx=c[2]-c[0],dz=c[3]-c[1],bx=c[4]-c[0],bz=c[5]-c[1]
  const factor=shade.span/(dx*bz-dz*bx)
  const scale=shade.span/Math.hypot(dx,dz)
  function shadows(sets:RecordSet) {
    for(const [kind,{roots}] of sets.entries())for(let i=0;i<roots.length;i+=4){
      const x=roots[i]-c[0],z=roots[i+2]-c[1],h=roots[i+3]
      const u=(x*bz-z*bx)*factor,v=(z*dx-x*dz)*factor
      const reach=h*scale
      if(city){
        const type=kind-firstCity
        const brush=type===3
        const grass=brush?Math.max(1.63,h*2.52):Math.max(3.35,h*.78)
        const canopy=reach*cityCrowns[type].radius
        // 小于一格的植株按覆盖面积减淡。低矮绿篱和幼树不会投下与大树同宽的黑斑。
        const coverage=Math.min(1,canopy*canopy/.82)
        const radius=Math.max(.78,canopy)
        shade.stain(u,v,Math.max(.78,scale*grass),brush?164+coverage*65:182,false,true)
        shade.stain(u,v,Math.max(.76,radius*.85),83+coverage*(brush?100:158),true)
        if(brush){
          shade.stain(u+.23*reach,v-.166*reach,radius,49+coverage*103,true)
        }else{
          shade.stain(u+.16*reach,v-.12*reach,radius*.83,62+coverage*134,true)
          shade.stain(u+.38*reach,v-.29*reach,radius*1.04,56+coverage*153)
          if(!low)shade.stain(u+.56*reach,v-.41*reach,radius*.85,39+coverage*96,true)
        }
        continue
      }
      const radius=Math.max(1.35,reach*species[kind].crown*.55)
      shade.stain(u,v,Math.max(1.43,radius*.85),248,true)
      shade.stain(u+.31*reach,v-.245*reach,radius,188)
      if(kind!==3 && !low)shade.stain(u+.56*reach,v-.41*reach,radius*.8,142,true)
    }
    shade.update()
  }
  return {shadows,dispose:()=>shade.dispose()}
}

/** 树干和树冠的朝向、树高来自固定空间种子，切换视角时不会整片重排。 */
export function vegetation(group:T.Group,m:Materials,key:string,tile:GeoTile,low:boolean,night:boolean,ground:T.ShaderMaterial,pineBelt=false,pines?:PineStand,underWater?:UnderWater,cityStand?:CityStand,margins?:number[],prepared?:GroundShade) {
  // 空地也可以接收从相邻街区投来的树影和楼影。
  const shade=treeShade(m,key,tile,ground,low,underWater,!!cityStand,margins,prepared)
  const rng=randomSeed(Math.floor(tile.c[0]*73+tile.c[1]*624))
  const plants=empty()
  const street=new Set(tile.pineDetails?.street)
  // 重庆的补植包和青岛西海岸补齐的临街建筑都按原树号退让，低画质也要跳过。
  const excluded=tile.cnExclude
  const hiddenStreet=new Set(excluded?.street)
  const hiddenGrove=new Set(excluded?.grove)
  const roads=tile.streetSites?.trees
  for(const i of roads?.street??[])hiddenStreet.add(i)
  for(const i of roads?.grove??[])hiddenGrove.add(i)
  const railway=tile.railExclude
  if(railway){
    for(const i of railway.street)hiddenStreet.add(i)
    for(const i of railway.grove)hiddenGrove.add(i)
  }
  for(const [index,[x,y,z,h,recorded]] of tile.t.entries()){
    if(hiddenStreet.has(index))continue
    if(underWater?.(x,y,z))continue
    if(cityStand){
      add(plants,firstCity+cityTreeType(x,z,y,h,true),x,y,z,h)
    }else if(pineBelt && h>3.35){
      const kind=recorded??(rng()<.79?0:2)
      add(plants,kind===0?pineShape(x,z,y):kind,x,y,z,h,street.has(index))
    }else{
      const type=h<=3.35?3:rng()<.77?2:rng()<.5?0:1
      add(plants,type,x,y,z,h)
    }
  }
  const sparse=tile.grove??[]
  for(let i=0;i<sparse.length;i+=4) {
    if(hiddenGrove.has(i/4))continue
    const height=sparse[i+3]*.1
    const x=sparse[i]*.1,y=sparse[i+1]*.1,z=sparse[i+2]*.1
    if(underWater?.(x,y,z))continue
    if(cityStand){
      add(plants,firstCity+cityTreeType(x,z,y,height,false),x,y,z,height)
      continue
    }
    const type=height<4.4?3:pineBelt?(rng()<.82?pineShape(x,z,y):2):rng()<.65?2:rng()<.54?0:1
    add(plants,type,x,y,z,height)
  }
  if(cityStand && tile.cnPlants){
    const omitted=new Set(railway?.planted)
    for(const i of roads?.planted??[])omitted.add(i)
    for(const [i,[qx,qy,qz,qh,type]] of tile.cnPlants.entries()){
      if(omitted.has(i))continue
      const x=qx*.1,y=qy*.01,z=qz*.1
      if(!underWater?.(x,y,z))add(plants,firstCity+type,x,y,z,qh*.01)
    }
  }
  for(const [i,[x,y,z,height,kind]] of tile.verge?.plants.entries()??[]){
    if(!roads?.verge?.includes(i))add(plants,kind,x,y,z,height)
  }
  shade.shadows(plants)
  // 高处花台不在正下方的路面或草坡上涂植被与接触阴影。
  if(cityStand)for(const bed of tile.cnBeds??[]){
    for(const {x,y,z,h} of terracePlants(bed))add(plants,firstCity+3,x,y,z,h)
  }
  draw(group,m,plants,low,night,rng,pines,cityStand)
  let live=true
  if(tile.forest) {
    void inflated(`/api/woodland/${tile.forest}.gz`).then(response=>response.arrayBuffer()).then(raw=>{
      if(!live)return
      const data=new Uint16Array(raw)
      const records=empty(),c=tile.c
      const detailed=new Set(tile.pineDetails?.forest)
      const hidden=new Set(excluded?.forest)
      for(const i of roads?.forest??[])hidden.add(i)
      if(railway)for(const i of railway.forest)hidden.add(i)
      for(let i=0;i<data.length;i+=4){
        // 重庆按当前画质动态切换投影，切到高画质时需要原本的全部落点。
        if(!cityStand && low && (data[i]+data[i+1])%3===0)continue
        if(hidden.has(i/4))continue
        const u=data[i]/65535,v=data[i+1]/65535
        const x=c[0]+(c[2]-c[0])*u+(c[4]-c[0])*v
        const z=c[1]+(c[3]-c[1])*u+(c[5]-c[1])*v
        const kind=data[i+3]&3
        const y=data[i+2]*.1
        if(underWater?.(x,y,z))continue
        if(cityStand){
          const h=cityWoodHeight(data[i+3])
          const type=kind===3?3:cityTreeType(x,z,y,h,false)
          add(records,firstCity+type,x,y,z,h)
          continue
        }
        const shape=kind===0 && pineBelt?pineShape(x,z,y):kind
        add(records,shape,x,y,z,(data[i+3]>>2)*.01,detailed.has(i/4))
      }
      draw(group,m,records,low,night,rng,pines,cityStand)
      shade.shadows(records)
    }).catch(err=>console.warn('林木分块载入失败',err))
  }
  return ()=>{live=false;shade.dispose()}
}
