import * as T from 'three'
import { mix, type Materials } from './primitives'
import { atmosphere, landscapeHaze } from './weather'
import { inflated } from './street-data'
import { gridElevation } from './terrain-grid'
import type { GeoTile } from './street-projection'
import detailedKeys from './fine-grid.json'
const detailTiles=new Set(detailedKeys)
import type { Options } from '../game/fleet'

type Day = Options['day']
type CloseTiles = Record<string,Pick<GeoTile,'e'|'slopes'>>
interface Sector {
  key:string
  corners:number[]
  tx:number
  ty:number
  x:number
  z:number
  distance:number
  step:number
}
type Mountain = T.Mesh<T.BufferGeometry,T.ShaderMaterial>
const downloads = new Map<string,Promise<Int16Array>>()

/** 每个压缩包是 257 × 257 个高程，父块的边界采样由相邻子块共用。 */
function heights(key:string) {
  const cached=downloads.get(key)
  if (cached) return cached
  if (downloads.size>=40) downloads.delete(downloads.keys().next().value!)
  const pending=inflated('/api/elevation/'+key+'.gz').then(async response=>{
    const samples=new Int16Array(await response.arrayBuffer())
    if (samples.length!==257*257) throw new Error('高程样本数量不符')
    for(let i=0;i<samples.length;i++) if(i%257!==0) samples[i]+=samples[i-1]
    return samples
  })
  downloads.set(key,pending)
  return pending
}


interface GroundCover { users:number; uniform:{value:T.Texture|null} }
const coverage=new Map<string,GroundCover>()

/** 高程、卫星照片和地类记录使用不同缩放层级。同一父网格只上传一次。 */
function coverAt(name:string) {
  const [zoom,x,y]=name.split('-').map(Number)
  const factor=2**(zoom-12)
  const parent=`${Math.floor(x/factor)}-${Math.floor(y/factor)}`
  let entry=coverage.get(parent)
  if(!entry) {
    const data:GroundCover={users:0,uniform:{value:null}}
    coverage.set(parent,data)
    entry=data
    void inflated(`/api/cover/${parent}.gz`).then(res=>res.arrayBuffer()).then(raw=>{
      if(!data.users)return
      if(raw.byteLength!==768*768*2)throw new Error('地类网格长度不符')
      const tex=new T.DataTexture(new Uint8Array(raw),768,768,T.RGFormat)
      tex.magFilter=T.LinearFilter
      tex.minFilter=T.LinearMipmapLinearFilter
      tex.generateMipmaps=true
      tex.needsUpdate=true
      data.uniform.value=tex
    }).catch(error=>console.warn('地类网格加载失败',error))
  }
  entry.users++
  return {
    canopy:entry.uniform,
    areaOffset:{value:new T.Vector4((x%factor)/factor,(y%factor)/factor,1/factor,1/factor)},
    release(){
      if(--entry.users>0)return
      entry.uniform.value?.dispose()
      coverage.delete(parent)
    },
  }
}

interface CoverLayer {
  canopy:{value:T.Texture|null}
  areaOffset:{value:T.Vector4}
  release?:()=>void
}

/** 卫星影像保留地标轮廓，林地权重决定树冠明暗，细节贴图以米为单位。 */
export function groundMaterial(map:T.Texture,day:Day,materials:Materials,region:string,pineBelt=false,chongqing=false,
  shared?:CoverLayer,streetTile=false) {
  const night=day==='night'
  const dusk=day==='dusk'
  const {canopy,areaOffset,release}:CoverLayer=shared??coverAt(region)
  const material=new T.ShaderMaterial({
    defines:streetTile?{STREET_ORTHO:1}:{},
    uniforms:{
      earth:{value:map},earthRegion:{value:new T.Vector4(0,0,1,1)},canopy,areaOffset,...atmosphere,
      ...(streetTile?{
        westPhoto:{value:map},eastPhoto:{value:map},northPhoto:{value:map},southPhoto:{value:map},
        sharedEdges:{value:new T.Vector4(0,0,0,0)},
      }:{}),
      evergreen:{value:pineBelt?.78:chongqing?.64:0},
      broadleaf:{value:Number(chongqing)},
      groundShade:{value:null as T.Texture|null},
      districtMask:{value:new Float32Array(16)},sectorUV:{value:new T.Vector3()},
      underbrush:{value:materials.image('/world/materials/forest.webp',true)},
      hillside:{value:materials.image('/world/materials/slope.webp',true)},
      outcrop:{value:materials.image('/world/materials/rock.webp',true)},
      tint:{value:new T.Color(night?0x576b8c:dusk?0xffd5ab:0xfff9ed)},
      water:{value:new T.Color(night?0x173550:dusk?0x588895:0x267d91)},
      sunlight:{value:new T.Vector3(-.72,dusk?.38:.93,.64).normalize()},
    },
    vertexShader:`
      #include <common>
      #include <logdepthbuf_pars_vertex>

      varying vec2 vUV;
      varying vec3 vNormal,positionWorld;
      #ifdef ROAD_GARDEN
        attribute vec2 bankGrowth;
        varying vec2 vBank;
      #endif
      void main(){
        vUV=uv;
        #ifdef ROAD_GARDEN
          vBank=bankGrowth;
        #endif
        vNormal=mat3(modelMatrix)*normal;
        positionWorld=(modelMatrix*vec4(position,1.0)).xyz;
        gl_Position=projectionMatrix*viewMatrix*vec4(positionWorld,1.0);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      #include <common>
      ${landscapeHaze}
      #include <logdepthbuf_pars_fragment>

      uniform sampler2D earth,canopy,underbrush,hillside,outcrop,groundShade;
      #ifdef STREET_ORTHO
        uniform sampler2D westPhoto,eastPhoto,northPhoto,southPhoto;
        uniform vec4 sharedEdges;
      #endif
      uniform vec3 tint,water,sunlight,airColor,seasonTone,sectorUV;
      uniform vec4 earthRegion,areaOffset;
      uniform float districtMask[16];
      uniform float cloudHaze,sunStrength,wetness,snowfall,evergreen,broadleaf;
      varying vec2 vUV;
      varying vec3 vNormal,positionWorld;
      #ifdef ROAD_GARDEN
        varying vec2 vBank;
      #endif
      float hash(vec2 p) {
        vec3 p3=fract(vec3(p.xyx)*.1031);
        p3+=dot(p3,p3.yzx+33.33);
        return fract((p3.x+p3.y)*p3.z);
      }
      float woodland(vec2 p) {
        vec2 i=floor(p);
        vec2 f=fract(p);
        f=f*f*(3.-2.*f);
        return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),
                   mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);
      }
      void main(){
        // 一个 13 级山体块覆盖 4×4 个近景块。近景到位后切去下面的整片粗网格，
        // 避免低精度大三角形在曲线坡面穿透马路、站房或绿地。
        if(sectorUV.z>.5) {
          vec2 coords=vec2(vUV.x,1.-vUV.y)*sectorUV.z-sectorUV.xy;
          ivec2 cell=ivec2(floor(clamp(coords*4.,vec2(0.),vec2(3.9999))));
          if(districtMask[cell.x+cell.y*4]>.5)discard;
        }
        vec3 ray=positionWorld-cameraPosition;
        float range=length(ray);
        vec3 n=normalize(vNormal);
        #ifdef RIVER_ROCK
          bool riverBank=vBank.y>1.5;
          float exposed=clamp(vBank.y-2.,0.,1.);
          if(riverBank)n=normalize(mix(vec3(0.,1.,0.),n,exposed));
        #endif
        float diffuse=max(0.0,dot(n,sunlight));
        float steepness=1.0-clamp(n.y,0.0,1.0);
        vec3 c=texture2D(earth,earthRegion.xy+vUV*earthRegion.zw).rgb;
        #ifdef STREET_ORTHO
          // 只在街区共享边两侧约四米内混合真实航片，四边以外不增加采样。
          vec4 edge=vec4(vUV.x,1.-vUV.x,1.-vUV.y,vUV.y);
          vec4 weight=.5*sharedEdges*(1.-smoothstep(vec4(0.),vec4(.0045),edge));
          vec2 uvDx=dFdx(vUV),uvDy=dFdy(vUV);
          if(weight.x>0.)c=mix(c,textureGrad(westPhoto,vec2(1.,vUV.y),uvDx,uvDy).rgb,weight.x);
          if(weight.y>0.)c=mix(c,textureGrad(eastPhoto,vec2(0.,vUV.y),uvDx,uvDy).rgb,weight.y);
          if(weight.z>0.)c=mix(c,textureGrad(northPhoto,vec2(vUV.x,0.),uvDx,uvDy).rgb,weight.z);
          if(weight.w>0.)c=mix(c,textureGrad(southPhoto,vec2(vUV.x,1.),uvDx,uvDy).rgb,weight.w);
        #endif
        vec2 p=positionWorld.xz;
        vec2 cover=texture2D(canopy,areaOffset.xy+vec2(vUV.x,1.-vUV.y)*areaOffset.zw).rg;
        // 对齐地表投影纹素中心。绿色通道记录树下草被和路缘，不影响房屋和铺装材质。
        vec2 shadeSize=max(vec2(1.),vec2(textureSize(groundShade,0)));
        vec2 shadeUV=(vec2(vUV.x,1.-vUV.y)*(shadeSize-1.)+.5)/shadeSize;
        vec2 footprint=texture2D(groundShade,shadeUV).rg;
        float grass=smoothstep(.04,.77,footprint.g);
        float forest=cover.r;
        float meadow=cover.g*(1.-forest);
        float light=dot(c,vec3(.22,.69,.09));
        // 近景陡坡要保留高度方向的纹理尺度。平滑法线用于光照，实际坡面方向用于投影；
        // 岩石和草丛都随真实高度变化，避免在高路堑上把俯视图的一行拉成数十米。
        vec3 face=cross(dFdx(positionWorld),dFdy(positionWorld));
        face*=inversesqrt(max(dot(face,face),1.e-18));
        float rockFace=smoothstep(.22,.70,max(steepness,(1.-abs(face.y))*.86));
        vec2 reliefUV=p+vec2(.582,.813)*positionWorld.y;
        float flecks=mix(woodland(p*.205),woodland(reliefUV*.205),rockFace);
        float brush=mix(woodland(p*.048+vec2(17.,8.)),woodland(reliefUV*.048+vec2(17.,8.)),rockFace);
        #ifdef ROAD_GARDEN
          // 同样的坡度在路堤上是土坡，在陡山上才更多露出岩层。草丛沿地表纹理成片变化。
          #ifdef RIVER_ROCK
          if(!riverBank){
          #endif
            float fill=vBank.y*(.57+.27*brush+.15*flecks);
            rockFace*=1.-.86*fill;
            steepness*=1.-.64*fill;
            grass=max(grass,vBank.x*(.61+.39*flecks));
            meadow=max(meadow,vBank.x*(.67+.27*brush));
          #ifdef RIVER_ROCK
          }else{
            rockFace*=exposed;
          }
          #endif
        #endif
        float detail=1.-smoothstep(1650.,4500.,range);
        float shade=mix(.88,1.13,brush)+detail*(flecks-.5)*.49;
        vec3 leaves=mix(vec3(.032,.086,.041),vec3(.087,.171,.051),brush);
        // 仅在 12 号线的林地上调整远山常绿树冠，保留裸岩、田地与城镇的原始轮廓。
        float stand=woodland(p*.011+.16*brush);
        vec3 needles=mix(vec3(.012,.049,.032),vec3(.081,.172,.074),.56*brush+.44*stand);
        needles*=.72+.57*woodland(p*.029+17.5);
        leaves=mix(leaves,needles*(.77+.47*flecks),evergreen*(1.-broadleaf));
        // 重庆远坡是成团的常绿阔叶冠层。只在土地覆盖图标出的树林内响应坡向和背光。
        if(broadleaf>.5){
          float bunch=woodland(p*.081+vec2(.17*brush,.25*stand));
          float edge=woodland(p*.081+vec2(.17*brush,.25*stand)+sunlight.xz*.28);
          float lobes=smoothstep(.22,.74,bunch);
          leaves=mix(vec3(.021,.071,.037),vec3(.118,.213,.066),.42*stand+.25*brush+.33*lobes);
          leaves*=.93+.49*(bunch-edge)+.18*flecks;
          shade*=.90+.22*lobes;
        }
        // 实际树冠分布同时影响山脊与林下颜色，避免将城区的绿色屋顶误判为森林。
        c=mix(c,mix(c*vec3(.62,1.,.72),leaves*(.63+light*4.4),.69)*shade,forest);
        c=mix(c,c*vec3(.89,1.09,.79)+vec3(.027,.047,.009),meadow*.66);
        float close=1.-smoothstep(165.,770.,range);
        vec2 slopeUV=vec2(p.x+positionWorld.y*.5,p.y+positionWorld.y*.89);
        if(close>.002) {
          vec3 slope=texture2D(hillside,slopeUV/15.).rgb;
          vec3 ground=texture2D(underbrush,p/3.15).rgb;
          vec3 stone=texture2D(outcrop,slopeUV/20.).rgb;
          float cliff=smoothstep(.072,.30,steepness)*(1.-forest*.67);
          // 陡坡接近竖直时，卫星图同一行像素会被拉成长条。按坡面朝向混合
          // 另外两个投影，纹理的竖向尺寸固定为世界高度。缓坡仍保留原始航片细节。
          float bank=max(rockFace,smoothstep(.145,.435,steepness));
          if(bank>.001) {
            vec2 weights=mix(n.xz*n.xz,face.xz*face.xz,.67*rockFace);
            float across=weights.x/max(.0001,weights.x+weights.y);
            vec2 east=vec2(-p.y,positionWorld.y);
            vec2 north=positionWorld.xy;
            vec3 cut=mix(texture2D(outcrop,north/13.5).rgb,texture2D(outcrop,east/13.5).rgb,across);
            vec3 growth=mix(texture2D(hillside,north/9.7).rgb,texture2D(hillside,east/9.7).rgb,across);
            stone=mix(stone,cut,bank);
            slope=mix(slope,growth,bank);
            vec3 moss=mix(vec3(.067,.119,.039),vec3(.162,.221,.095),brush)*(.57+1.4*growth.g);
            ground=mix(ground,moss,bank);
            c=mix(c,mix(cut,moss,clamp(forest*.8+meadow*.44,0.,.9)),bank*close*.88);
          }
          vec3 openGrass=mix(vec3(.114,.205,.048),vec3(.254,.276,.084),brush)*(.69+1.23*slope.g);
          vec3 soil=mix(mix(slope*vec3(.91,1.06,.73),openGrass,.52),ground*vec3(.57,.84,.59),forest);
          vec3 dirt=mix(soil,stone,cliff);
          c=mix(c,dirt,close*clamp(max(cliff,max(meadow*.64,forest*.66)),0.,.77));
          float muted=1.-smoothstep(.049,.18,max(c.r,max(c.g,c.b))-min(c.r,min(c.g,c.b)));
          float vacant=(1.-max(forest,meadow))*muted*smoothstep(.021,.12,light)*(1.-smoothstep(.35,.68,light));
          vec3 uncut=mix(vec3(.089,.144,.048),vec3(.246,.309,.114),.47*brush+.53*stand);
          c=mix(c,uncut*(.54+1.23*slope.g),vacant*close*(.41+.36*flecks));
          c*=1.+close*.21*(flecks-.5);
          if(grass>.001){
            // 低矮地被沿树丛聚集，越过稀疏枝叶还能看见岩石或底土。
            vec3 moss=mix(vec3(.045,.088,.027),vec3(.148,.235,.072),.31*brush+.69*flecks);
            moss*=.58+1.39*ground.g;
            float verge=mix(.37,1.,smoothstep(.002,.092,steepness));
            float matted=grass*close*(.68+.26*brush)*max(verge,broadleaf*.93)*(1.-.75*rockFace);
            c=mix(c,moss,matted);
          }
          if(broadleaf>.5){
            // 站外旧卫星图的浅色空地保留原本用途，揉入细节，减轻高光过曝。
            float pale=smoothstep(.28,.64,light)*(1.-max(meadow,forest))*close;
            c=mix(c,c*vec3(.66,.673,.697)*(.92+.45*slope.g),pale*.87);
          }
          c=mix(c,stone*vec3(.89,.94,.86)*(.82+.34*flecks),rockFace*close*(.48+.38*brush));
        }
        float natural=max(grass,max(forest,meadow));
        c=mix(c,vec3(.133,.182,.067)*(.77+.49*brush),meadow*close*.27);
        float luminance=dot(c,vec3(.22,.69,.09));
        c*=mix(vec3(1.),vec3(1.13,1.19,.94),seasonTone.x*natural);
        float seasonalCover=max(forest*(1.-evergreen),meadow);
        c=mix(c,vec3(1.62,.83,.29)*luminance,seasonTone.y*seasonalCover*(.32+.51*brush));
        c=mix(c,vec3(1.,.86,.7)*luminance,seasonTone.z*seasonalCover*.76);
        #ifdef RIVER_ROCK
          if(riverBank){
            // 石滩在接岸一侧渐入原始地表，避免一条固定宽度的深色边带。
            vec3 gravel=texture2D(outcrop,p/vec2(2.2,1.9)).rgb;
            vec2 fine=mat2(.8,.6,-.6,.8)*p;
            vec3 chips=mix(gravel,texture2D(outcrop,fine/vec2(.77,1.23)).rgb,.31);
            float sunlit=dot(chips,vec3(.30,.59,.11));
            float dry=smoothstep(.03,.31,vBank.x+.055*(flecks-.5));
            vec3 gravelTint=mix(vec3(.59,.62,.65),vec3(1.09,1.,.88),dry);
            float shore=smoothstep(.04,.91,exposed+.29*(flecks-.5));
            c=mix(c,mix(chips,gravelTint*sunlit,.73),shore);
          }
        #endif
        float lighting=.63+(.39+.61*sunStrength)*(.15+diffuse*1.03);
        float snow=clamp(snowfall*(1.-steepness)*(1.-.56*forest)*(.76+.24*brush),0.,1.);
        c=mix(c*(1.-wetness*.21),vec3(.74,.82,.91),snow*.82);
        float shadows=footprint.r;
        c=(c+.004)*tint*lighting*(1.-shadows*(.345+.365*sunStrength));
        float sea=1.-smoothstep(.02,.71,positionWorld.y);
        float glint=sin(dot(p,vec2(.093,.27))+1.1*sin(p.x*.13+p.y*.23));
        float fresnel=pow(1.-clamp(abs(normalize(ray).y),0.,1.),5.);
        vec3 ocean=mix(water,airColor,.29*fresnel)*(1.+.055*glint+.048*flecks);
        c=mix(c,ocean,sea*.91);
        float fog=landscapeFog(range,cloudHaze);
        fog=mix(fog,1.,smoothstep(8300.,14200.,range));
        gl_FragColor=vec4(mix(c,airColor,fog),1.);
        #include <colorspace_fragment>
        #include <logdepthbuf_fragment>
      }`,
    side:T.DoubleSide,
    toneMapped:false,
  })
  if(release)material.addEventListener('dispose',release)
  return material
}

function sectors(parents:Record<string,number[]>):Sector[] {
  const result:Sector[]=[]
  for(const [key,grid] of Object.entries(parents)){
    const [x,y]=key.split('-').map(Number)
    for (let j=0;j<2;j++) for(let i=0;i<2;i++) {
      const first=6*j+2*i
      const corners=[...grid.slice(first,first+4),...grid.slice(first+6,first+10)]
      result.push({
        key,tx:x*2+i,ty:y*2+j,corners,step:1,distance:Infinity,
        x:(corners[0]+corners[6])*.5,z:(corners[1]+corners[7])*.5,
      })
    }
  }
  return result
}

function geometry(sector:Sector,elevations:Int16Array,near:CloseTiles) {
  const {tx,ty,step,corners:c}=sector
  const side=128/step
  const stride=side+1
  const position:number[]=[],uv:number[]=[],indices:number[]=[]
  const rowOffset=128*(ty%2)
  const colOffset=128*(tx%2)
  const nearby:({e:number[]}|undefined)[]=[]
  for(let j=0;j<4;j++) for(let i=0;i<4;i++) nearby.push(near[`${tx*4+i}-${ty*4+j}`])
  for(let j=0;j<=side;j++){
    const v=j/side,row=j*step
    const base=257*(row+rowOffset)+colOffset
    for(let i=0;i<=side;i++){
      const u=i/side,col=i*step
      let level=elevations[base+col]*.2
      const sx=Math.min(3,Math.floor(col/32)),sy=Math.min(3,Math.floor(row/32))
      const inner=nearby[sx+sy*4]
      if(inner) {
        const sample=gridElevation(inner,(col-sx*32)/32,(row-sy*32)/32)
        // 同坐标的近景使用 15 级纹理和净空处理后的地形。低分辨率面埋入地基。
        level=Math.min(level,sample)-.62
      }
      position.push(mix(mix(c[0],c[2],u),mix(c[4],c[6],u),v),level,
        mix(mix(c[1],c[3],u),mix(c[5],c[7],u),v))
      uv.push(u,1-v)
      const k=j*stride+i
      if(i<side && j<side) indices.push(k,k+stride,k+1,k+1,k+stride,k+stride+1)
    }
  }

  // 用连续的同色边缘遮挡不同采样步长交界处不足一个网格的缝。
  const edge:number[]=[]
  for(let i=0;i<side;i++) edge.push(i)
  for(let i=0;i<side;i++) edge.push(i*stride+side)
  for(let i=side;i>0;i--) edge.push(side*stride+i)
  for(let i=side;i>0;i--) edge.push(i*stride)
  const lower=position.length/3
  edge.forEach((v,i)=>{
    const j=(i+1)%edge.length
    position.push(position[v*3],position[v*3+1]-65,position[v*3+2])
    uv.push(uv[v*2],uv[v*2+1])
    indices.push(v,edge[j],lower+i,lower+i,edge[j],lower+j)
  })
  const geo=new T.BufferGeometry()
  geo.setAttribute('position',new T.Float32BufferAttribute(position,3))
  geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

export class Relief {
  group=new T.Group()
  private regions:Sector[]
  private active=new Map<Sector,Mountain>()
  private present=new Set<Sector>()
  private busy=new Set<Sector>()
  private ready=new Map<Sector,Int16Array>()
  private last=new T.Vector2(Infinity,Infinity)
  private disposed=false
  private quality=false
  private districts=new Set<string>()

  private syncDistricts(s:Sector,mat:T.ShaderMaterial){
    const mask=mat.uniforms.districtMask.value as Float32Array
    for(let j=0;j<4;j++)for(let i=0;i<4;i++){
      mask[j*4+i]=Number(this.districts.has(`${s.tx*4+i}-${s.ty*4+j}`))
    }
    mat.uniformsNeedUpdate=true
  }

  setDistrict(key:string,visible:boolean) {
    if(visible)this.districts.add(key)
    else this.districts.delete(key)
    const [x,y]=key.split('-').map(Number)
    for(const [s,tile] of this.active)if(s.tx===(x>>2) && s.ty===(y>>2)) {
      this.syncDistricts(s,tile.material)
    }
  }

  constructor(keys:Record<string,number[]>,private near:CloseTiles,private day:Day,private detailed:boolean,private materials:Materials,private chongqing=false) {
    this.regions=sectors(keys)
  }

  private load(s:Sector) {
    if(this.busy.has(s)) return
    this.busy.add(s)
    void heights(s.key).then(data=>{
      if(!this.disposed && this.present.has(s)) this.ready.set(s,data)
    }).catch(err=>console.warn('远山地形未能载入',err)).finally(()=>this.busy.delete(s))
  }

  update(x:number,z:number,low:boolean) {
    if(this.quality!==low || this.last.distanceToSquared(_point.set(x,z))>315**2) {
      this.last.set(x,z)
      this.quality=low
      this.present.clear()
      for(const s of this.regions) s.distance=Math.hypot(s.x-x,s.z-z)
      this.regions.sort((a,b)=>a.distance-b.distance)
      for(const s of this.regions) {
        if(s.distance>(low?7900:this.detailed?14500:11100)) break
        const step=s.distance<(low?0:5100) ? 1 : s.distance<(low?4900:7800) ? 2 : 4
        this.present.add(s)
        if(!this.active.has(s) || step!==s.step) this.load(s)
        s.step=step
      }
      for(const [s,tile] of this.active) if(!this.present.has(s)) {
        this.drop(tile)
        this.active.delete(s)
      }
    }
    const entry=this.ready.entries().next().value
    if(!entry) return
    const [s,data]=entry
    this.ready.delete(s)
    if(!this.present.has(s))return
    const geom=geometry(s,data,this.near)
    const fine=this.detailed && detailTiles.has(`${s.tx}-${s.ty}`)
    if(!fine) {
      const coord=geom.getAttribute('uv')
      for(let i=0;i<coord.count;i++) {
        coord.setXY(i,(s.tx%2+coord.getX(i))*.5,(1-s.ty%2+coord.getY(i))*.5)
      }
    }
    const existing=this.active.get(s)
    if(existing) {
      existing.geometry.dispose()
      existing.geometry=geom
      return
    }
    const url=fine ? `13-${s.tx}-${s.ty}` : '12-'+s.key
    const map=new T.TextureLoader().load(`/world/mountains/${url}.jpg`)
    map.colorSpace=T.SRGBColorSpace
    map.anisotropy=2
    const tile=new T.Mesh(geom,groundMaterial(map,this.day,this.materials,url,this.detailed,this.chongqing))
    tile.material.uniforms.sectorUV.value.set(fine?0:s.tx%2,fine?0:s.ty%2,fine?1:2)
    this.syncDistricts(s,tile.material)
    tile.name='实测地形 '+url
    this.group.add(tile)
    this.active.set(s,tile)
  }

  private drop(tile:Mountain) {
    tile.geometry.dispose()
    tile.material.uniforms.earth.value.dispose()
    tile.material.dispose()
    tile.removeFromParent()
  }

  dispose() {
    this.disposed=true
    for(const tile of this.active.values())this.drop(tile)
    this.ready.clear()
    this.group.removeFromParent()
  }
}
const _point=new T.Vector2()
