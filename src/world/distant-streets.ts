import * as T from 'three'
import {Batch,release,type Materials,type XYZ} from './primitives'
import {at as pointAt,bankGuardEnds,streetSection,streetSupports,streetWallDepth,type Road,type Edge} from './roads'
import {REPLACED,ON_BRIDGE,NO_LEFT,NO_RIGHT,LEFT_BANK,RIGHT_BANK,STREET_GRID,STREET_DECK_DEPTH} from './road-plan'
import {RAISED_DECK,NO_ROADSIDE_FENCE} from './viaduct'
import {buildStreetMouth} from './street-junctions'
import {roadBoxGirder} from './road-overpasses'
import {riverHighway} from './river-highways'
import {atmosphere,landscapeHaze} from './weather'
import type {GeoTile} from './street-projection'
import {WHOLE_STREET_BLOCK} from './street-stream'

/** 与已经载入的地块共边处保留完整路面。向外才渐变到航片，四个角也按实际距离计算。
 * 以米为单位，只有最外一圈使用过渡，不改变近景路网、车流和车辆限界。 */
function edgeMaterial(c:number[],night:boolean,m:Materials){
  const u=new T.Vector2(c[2]-c[0],c[3]-c[1])
  const v=new T.Vector2(c[4]-c[0],c[5]-c[1])
  const size=new T.Vector2(u.length(),v.length())
  u.normalize()
  v.normalize()
  const layer=new T.ShaderMaterial({
    lights:true,vertexColors:true,
    uniforms:{
      ...T.UniformsUtils.clone(T.UniformsLib.lights),
      ...atmosphere,night:{value:Number(night)},origin:{value:new T.Vector2(c[0],c[1])},
      asphaltMap:{value:m.image('/world/materials/road.webp',true)},
      wallMap:{value:m.image('/world/materials/rock.webp',true)},
      axes:{value:new T.Vector4(u.x,u.y,v.x,v.y)},span:{value:size},
      sides:{value:new T.Vector4()},corners:{value:new T.Vector4()},whole:{value:0},
    },
    vertexShader:`
      #include <common>
      #include <logdepthbuf_pars_vertex>
      uniform vec2 origin,span;
      uniform vec4 axes,sides,corners;
      uniform float whole;
      #ifndef USE_INSTANCING
        attribute vec2 finish;
      #endif
      varying vec4 tint;
      varying vec3 toEye;
      varying float asphalt;
      varying float stone;
      void main(){
        vec3 p=position;
        float coverage=1.;
        asphalt=0.;
        stone=0.;
        vec3 albedo;
        #ifdef USE_INSTANCING
          p=(instanceMatrix*vec4(p,1.)).xyz;
          stone=2.;
          albedo=vec3(.29);
          #ifdef USE_INSTANCING_COLOR
            albedo=instanceColor;
          #endif
          #ifdef USE_COLOR_ALPHA
            coverage=color.a;
          #endif
        #else
          float surface=finish.x;
          asphalt=1.-step(.4,surface);
          stone=step(.8,surface);
          albedo=vec3(.264,.22,.163);
          if(asphalt>0.)albedo=vec3(1.-surface*2.7);
          // 与 Pavement.skirt 的墙脚、墙顶同色。侧墙相接时保留下沿的阴影。
          if(stone>0.){
            float code=surface*255.;
            if(code<208.){
              stone=3.;
              albedo=mix(vec3(.20,.211,.214),vec3(.346,.352,.354),step(205.5,code));
            }else{
              albedo=vec3(1.,1.04,1.06)*mix(.228,.354,clamp((code-210.)/45.,0.,1.));
            }
          }
          coverage=smoothstep(0.,1.,finish.y);
        #endif
        vec2 delta=p.xz-origin;
        vec2 local=vec2(dot(delta,axes.xy),dot(delta,axes.zw));
        vec4 d=max(vec4(local.x,span.x-local.x,local.y,span.y-local.y),vec4(0.));
        vec4 side=d+sides;
        vec4 corner=sqrt(d.xyxy*d.xyxy+d.zzww*d.zzww)+corners;
        vec4 nearEdge=min(side,corner);
        float distanceToStreet=min(min(nearEdge.x,nearEdge.y),min(nearEdge.z,nearEdge.w));
        float visible=max(whole,1.-smoothstep(102.,456.,distanceToStreet));
        tint=vec4(albedo,coverage*visible);
        toEye=p-cameraPosition;
        gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      #include <common>
      #include <lights_pars_begin>
      #include <logdepthbuf_pars_fragment>
      uniform vec3 airColor;
      uniform float cloudHaze,night,sunStrength,wetness,snowfall;
      uniform sampler2D asphaltMap,wallMap;
      varying vec4 tint;
      varying vec3 toEye;
      varying float asphalt;
      varying float stone;
      ${landscapeHaze}
      void main(){
        if(tint.a<.004)discard;
        vec3 base=tint.rgb;
        if(stone>0.){
          // 和近景混凝土一样使用同一帧的天空光、地面反射和太阳方向。
          // 仅用太阳强度会让背光桥侧在远近地块交界处突然变亮。
          vec3 n=cross(dFdx(toEye),dFdy(toEye));
          n*=inversesqrt(max(dot(n,n),1.e-18));
          if(stone<1.5 && n.y<-.8)base=vec3(.175,.191,.2);
          vec3 viewNormal=mat3(viewMatrix)*n;
          vec3 light=ambientLightColor;
          #if NUM_HEMI_LIGHTS > 0
            light+=getHemisphereLightIrradiance(hemisphereLights[0],viewNormal);
          #endif
          #if NUM_DIR_LIGHTS > 0
            light+=directionalLights[0].color*max(0.,dot(viewNormal,directionalLights[0].direction));
          #endif
          vec3 diffuse=light*RECIPROCAL_PI;
          if(stone>2.5){
            // 路堤砌石沿高度展开，石缝随屏幕像素变小时淡出，背光处保留环境反射。
            vec3 world=toEye+cameraPosition;
            vec2 wall=vec2(abs(n.z)>abs(n.x)?world.x:world.z,world.y);
            float grain=texture2D(wallMap,wall/vec2(4.5,3.8)).g;
            float blur=fwidth(wall.y);
            float course=abs(fract(wall.y/.58+.5)-.5)*.58;
            float joint=(1.-smoothstep(.0,.034+blur*.25,course))*(1.-smoothstep(.07,.38,blur));
            base=mix(base,vec3(.409,.386,.333),.34)*(.86+.39*grain-.19*joint);
            diffuse+=mix(.157,.038,night);
          }
          base*=diffuse;
        }
        if(asphalt>0.){
          vec2 uv=toEye.xz+cameraPosition.xz;
          vec2 rot=mat2(.83147,-.55557,.55557,.83147)*uv;
          float variation=texture2D(asphaltMap,rot.yx/22.91).g;
          vec3 grain=mix(texture2D(asphaltMap,uv/4.83).rgb,texture2D(asphaltMap,rot/7.37).rgb,clamp(.24+variation,.3,.68));
          grain*=vec3(.85,.91,1.)*(.92+variation)*.946;
          grain=mix(grain,vec3(.72,.79,.84),.21*snowfall);
          base=mix(base,grain*base,asphalt);
        }
        if(stone<.5)base*=(.88+.27*sunStrength)*(1.-night*.78);
        base=mix(base,mix(base*.58,airColor*.6,.68),wetness*asphalt);
        gl_FragColor=vec4(mix(base,airColor,landscapeFog(length(toEye),cloudHaze)),tint.a);
        #include <logdepthbuf_fragment>
        #include <colorspace_fragment>
      }`,
    transparent:true,forceSinglePass:true,side:T.DoubleSide,toneMapped:false,
    polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-2,
  })
  layer.userData.surveyedStreet='lane'
  return layer
}

/** 按原来的路面三角形铺设，远处省去标线、灯柱、门牌及栏杆立柱。顶面不简化，
 * 否则斜向汇入的两幅路和半径很小的弯道会裂开。 */
export function distantGeometry(tile:GeoTile,roads:Road[],posts:Batch,bridges:Batch){
  const points:number[]=[],surface:number[]=[],sides:number[]=[],finish:number[]=[]
  const vertex=(p:XYZ,material:number,alpha:number)=>{
    const i=points.length/3
    points.push(...p)
    finish.push(material,Math.round(alpha*255))
    return i
  }
  // 同一位置的顶面与墙面分开存材质。沿用顶面的沥青权重会在一整面挡墙上插值出三角形斑块。
  // 第一字节 0..72 表示沥青洞口的遮光，150 是砂石，205、206 是砌石墙脚和墙顶，210..255 是混凝土。
  function wallVertex(id:number,depth:number,shade:number){
    const vertexId=points.length/3
    points.push(points[3*id],points[3*id+1]-depth,points[3*id+2])
    finish.push(shade,finish[2*id+1])
    return vertexId
  }
  const sheet=tile.junctions
  if(sheet){
    const p=sheet.points
    for(let i=0;i<p.length;i+=7){
      const type=((p[i+6]>>6)&7)-1
      points.push(p[i]/STREET_GRID,p[i+1]*.001,p[i+2]/STREET_GRID)
      const shade=(p[i+6]>>23)&31
      finish.push(type<0?150:Math.round(72*shade/31),255-((p[i+6]>>9)&255))
    }
    for(const id of sheet.faces)surface.push(id)
    const bottom=new Map<number,number>()
    function underside(id:number){
      let index=bottom.get(id)
      if(index===undefined){
        index=wallVertex(id,STREET_DECK_DEPTH,210)
        bottom.set(id,index)
      }
      return index
    }
    // 路口的底板和上层墙脚共用顶点，接岸的地面墙才向坡脚延伸。
    for(const face of sheet.soffit){
      for(let j=0;j<3;j++)sides.push(underside(sheet.faces[3*face+j]))
    }
    const crest=new Map<number,number>()
    function rim(id:number,raised:boolean){
      const code=raised?255:206
      const key=id*2+Number(raised)
      let index=crest.get(key)
      if(index===undefined){
        index=wallVertex(id,0,code)
        crest.set(key,index)
      }
      return index
    }
    for(let i=0;i<sheet.sides.length;i+=5){
      const a=sheet.sides[i],b=sheet.sides[i+1]
      const upper=!!(sheet.sides[i+4]&1)
      const depthA=sheet.sides[i+2]*.01,depthB=sheet.sides[i+3]*.01
      if(!upper && !depthA && !depthB)continue
      const first=upper?underside(a):wallVertex(a,depthA,205)
      const second=upper?underside(b):wallVertex(b,depthB,205)
      const left=rim(a,upper),right=rim(b,upper)
      sides.push(left,right,first,first,right,second)
    }
  }
  for(const [id,from,to] of tile.ways??[]){
    const road=roads[id]
    if(road.retired || !road.street)continue
    for(const mouth of road.street.mouths??[]){
      if(mouth.side<0?from===0:to===road.points.length/5-1)buildStreetMouth(bridges,road,mouth,true)
    }
    function edge(point:Edge){
      const pavement=road.dirt?150:Math.round(72*(point.portalShade??0))
      const first=vertex(pointAt(point,-point.half),pavement,point.coverage??1)
      vertex(pointAt(point,point.half),pavement,point.coverage??1)
      return first
    }
    let prior=streetSection(road,from)
    let top=-1,bottom=-1,crest=-1
    let lastLeft=0,lastRight=0
    for(let i=from+1;i<=to;i++){
      const end=streetSection(road,i)
      const flags=road.street.flags[i-1]
      const span=road.waterBridge
      if(span && end.distance>span.from && prior.distance<span.to)riverHighway(bridges,road,span,prior,end)
      const deck=road.overpass
      if(deck && end.distance>deck.from && prior.distance<deck.to)roadBoxGirder(bridges,road,deck,prior,end,true,flags)
      streetSupports(posts,posts.m.lit,road.street,i,flags,end.coverage)
      if(flags&REPLACED){
        top=bottom=crest=-1
        prior=end
        continue
      }
      if(top===-1)top=edge(prior)
      const next=edge(end)
      surface.push(top,top+1,next,next,top+1,next+1)
      const onQuay=road.street.quayStart!==undefined && i>road.street.quayStart
      const raised=!onQuay && (road.bridge || !!(flags&ON_BRIDGE) || !!((road.points[i*5+4]|road.points[i*5-1])&RAISED_DECK))
      const bank=flags&(LEFT_BANK|RIGHT_BANK)
      // 未标为高路堤的支路也可能高出坡面一米多。直段、岔口和桥头都要封边。
      // 同一断面的两侧深度相同时复用上一段的墙脚，深度变化时分别下探。
      const startDepth=onQuay && i>1 && road.street.quayStart===i-1?1.65:0
      const uniformDepth=onQuay?.49:raised?STREET_DECK_DEPTH:0
      const left=startDepth||uniformDepth||streetWallDepth(tile,road,i,prior,-1)
      const right=startDepth||uniformDepth||streetWallDepth(tile,road,i,prior,1)
      const nextLeft=uniformDepth||streetWallDepth(tile,road,i,end,-1)
      const nextRight=uniformDepth||streetWallDepth(tile,road,i,end,1)
      const masonry=!raised && !onQuay
      const shade=masonry?205:210
      const highlight=masonry?206:255
      if(crest===-1 || finish[crest*2]!==highlight){
        crest=wallVertex(top,0,highlight)
        wallVertex(top+1,0,highlight)
      }
      const nextCrest=wallVertex(next,0,highlight)
      wallVertex(next+1,0,highlight)
      if(bottom===-1 || lastLeft!==left || lastRight!==right || finish[bottom*2]!==shade){
        bottom=wallVertex(top,left,shade)
        wallVertex(top+1,right,shade)
      }
      const nextBottom=wallVertex(next,nextLeft,shade)
      wallVertex(next+1,nextRight,shade)
      sides.push(crest,nextCrest,bottom,bottom,nextCrest,nextBottom,
        crest+1,nextCrest+1,bottom+1,bottom+1,nextCrest+1,nextBottom+1)
      if(raised)sides.push(bottom,bottom+1,nextBottom,nextBottom,bottom+1,nextBottom+1)
      bottom=nextBottom
      crest=nextCrest
      lastLeft=nextLeft
      lastRight=nextRight
      if((raised||bank) && !onQuay && !road.gates && !(road.points[i*5+4]&NO_ROADSIDE_FENCE)){
        for(const sign of [-1,1]){
          if(flags&(sign<0?NO_LEFT:NO_RIGHT))continue
          if(!raised && !(bank&(sign<0?LEFT_BANK:RIGHT_BANK)))continue
          const a=sign*(prior.half+.136),b=sign*(end.half+.136)
          const guard=raised?0:bankGuardEnds(road,i,sign)
          const tip=road.rank>=1 && !road.dirt?.316:.201
          const j=vertex(pointAt(prior,a,guard===1?tip:.695),255,prior.coverage??1)
          vertex(pointAt(end,b,guard===2?tip:.695),255,end.coverage??1)
          vertex(pointAt(prior,a,0),255,prior.coverage??1)
          vertex(pointAt(end,b,0),255,end.coverage??1)
          sides.push(j,j+1,j+2,j+2,j+1,j+3)
        }
      }
      top=next
      prior=end
    }
  }
  const geometry=new T.BufferGeometry()
  geometry.setAttribute('position',new T.Float32BufferAttribute(points,3))
  geometry.setAttribute('finish',new T.Uint8BufferAttribute(finish,2,true))
  geometry.userData.surfaceIndices=surface.length
  for(const index of sides)surface.push(index)
  geometry.setIndex(surface)
  if(points.length)geometry.computeBoundingSphere()
  return geometry
}

class RoadBlock {
  readonly group=new T.Group()
  private geometry:T.BufferGeometry
  private layer:T.ShaderMaterial
  constructor(key:string,tile:GeoTile,roads:Road[],m:Materials,night:boolean){
    const supports=new Batch(m),bridges=new Batch(m)
    this.geometry=distantGeometry(tile,roads,supports,bridges)
    this.layer=edgeMaterial(tile.c,night,m)
    const deck=new T.Mesh(this.geometry,this.layer)
    deck.name='远景接续道路'
    deck.userData.tile=key
    this.group.add(deck)
    supports.finish(this.group,false,false)
    bridges.finish(this.group,false,false)
    for(const object of this.group.children){
      if(!(object instanceof T.InstancedMesh))continue
      // 远处洞内退景保留原位置与开口，按洞内照度着色。不要把透明材质的白色底板直接画出来。
      if(object.geometry===m.plane){
        const tint=object.material===m.textures.get('street-approach')?0x616469:0x1d252b
        const color=new T.Color(tint)
        for(let i=0;i<object.count;i++)object.setColorAt(i,color)
      }
      object.material=this.layer
    }
  }
  setEdges(mask:number){
    const {sides,corners,whole}=this.layer.uniforms
    whole.value=Number(mask===WHOLE_STREET_BLOCK)
    for(let i=0;i<4;i++){
      sides.value.setComponent(i,mask&(1<<i)?0:2000)
      corners.value.setComponent(i,mask&(16<<i)?0:2000)
    }
  }
  dispose(){
    release(this.group)
    this.geometry.dispose()
    this.layer.dispose()
  }
}

/** 同一份路面先作远景预备，近景入场的这一帧才撤下，不重复绘制。 */
export class DistantStreets {
  private active=new Map<string,RoadBlock>()
  constructor(private parent:T.Group,private m:Materials,private tiles:Record<string,GeoTile>,
    private roads:Road[],private night:boolean){}

  sync(background:ReadonlyMap<string,number>){
    for(const [key,block] of this.active){
      if(background.has(key))continue
      block.dispose()
      this.active.delete(key)
    }
    for(const [key,mask] of background){
      let block=this.active.get(key)
      if(!block){
        block=new RoadBlock(key,this.tiles[key],this.roads,this.m,this.night)
        this.active.set(key,block)
        this.parent.add(block.group)
      }
      block.group.visible=mask!==0
      if(mask)block.setEdges(mask)
    }
  }

  dispose(){
    for(const block of this.active.values())block.dispose()
    this.active.clear()
  }
}
