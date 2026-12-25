import * as T from 'three'
import {Batch,smooth,type Materials} from './primitives'
import {expandRoadBanks,type PortalGround} from './road-plan'
import {groundAt,type GeoTile} from './street-projection'
import {masonry} from './slope-wall'
import {slopePlants} from './vegetation'
import {softenBanks} from './terrain-grid'

/** 下层是机动车道时，沿承轨板收成封闭的上跨廊道。分块、腰线和伸缩缝
 * 都按轨面标高和实际里程着色，不在车窗外叠放容易闪烁的薄片。 */
function galleryPanels(m:Materials){
  const key='跨路廊道外护板'
  const cached=m.textures.get(key)
  if(cached)return cached
  const material=new T.MeshLambertMaterial({side:T.DoubleSide})
  material.userData.railCover=true
  material.customProgramCacheKey=()=>key
  material.onBeforeCompile=shader=>{
    shader.vertexShader='varying vec2 casingUV;\n'+shader.vertexShader.replace('#include <begin_vertex>',`
      #include <begin_vertex>
      casingUV=uv;`)
    shader.fragmentShader='varying vec2 casingUV;\n'+shader.fragmentShader.replace('#include <color_fragment>',`
      #include <color_fragment>
      float s=casingUV.x,h=casingUV.y;
      vec2 aa=max(vec2(.006),fwidth(casingUV)*.61);
      float strip=abs(fract(s/3.+.5)-.5)*3.;
      float join=1.-smoothstep(.043-aa.x,.043+aa.x,strip);
      float panel=abs(fract(h*.8+.5)-.5)*1.25;
      float seam=1.-smoothstep(.019-aa.y,.019+aa.y,panel);
      // 拱顶的相对高度近乎不变，横缝只画在直立外墙上。沿线路的伸缩缝保留到屋面。
      seam*=1.-smoothstep(3.1,4.35,h);
      float lower=1.-smoothstep(-.05-aa.y,.13+aa.y,h);
      float band=1.-smoothstep(.128-aa.y,.128+aa.y,abs(h-.59));
      float trim=1.-smoothstep(.071-aa.y,.071+aa.y,abs(h-3.23));
      float shadow=1.-smoothstep(.53-aa.y,.53+aa.y,abs(h-2.37));
      float blur=1.-smoothstep(.22,1.,aa.x+aa.y);
      vec3 plate=mix(vec3(.48,.533,.523),vec3(.35,.422,.429),smoothstep(2.85,5.33,h));
      plate=mix(plate,vec3(.206,.258,.267),lower);
      plate=mix(plate,vec3(.077,.204,.241),band);
      plate=mix(plate,vec3(.625,.664,.624),trim);
      plate=mix(plate,vec3(.194,.275,.307),shadow*(1.-smoothstep(1.02,1.19,strip)));
      diffuseColor.rgb*=plate*(1.-blur*(.32*join+.19*seam));`)
  }
  m.textures.set(key,material)
  return material
}

/** 坡脚与下方地形相交时同步过渡光照，避免边缘比相邻草地暗一截。位置和路面净空保持不动。 */
function blendVergeNormals(tile:GeoTile,geometry:T.BufferGeometry,start:number){
  const positions=geometry.getAttribute('position')
  const normals=geometry.getAttribute('normal')
  const hillside=new T.Vector3(),slope=new T.Vector3()
  for(let i=start;i<positions.count;i++){
    const x=positions.getX(i),z=positions.getZ(i)
    const base=groundAt(tile,x,z)
    if(base===undefined)continue
    const height=positions.getY(i)-base
    if(height>=1.15)continue
    const left=groundAt(tile,x-.75,z),right=groundAt(tile,x+.75,z)
    const back=groundAt(tile,x,z-.75),front=groundAt(tile,x,z+.75)
    if(left===undefined || right===undefined || front===undefined || back===undefined)continue
    hillside.set(left-right,1.5,back-front).normalize()
    slope.fromBufferAttribute(normals,i)
    slope.lerp(hillside,1-smooth(height/1.15)).normalize()
    normals.setXYZ(i,slope.x,slope.y,slope.z)
  }
}

/** 隧道两侧的露天道路可能穿过不同标高的山体。坡面复用当前卫星底图和阴影，
 * 挡土墙另按米制坐标着色。两种面共用同一组坐标，不在交界处另加一圈薄片。 */
export function tunnelBank(group:T.Group,m:Materials,tile:GeoTile,layer:T.ShaderMaterial,packed:PortalGround,
  night:boolean,pineBelt:boolean,low:boolean){
  const {xyz,soil,walls,casing,plants,riprap}=expandRoadBanks(packed)
  const n=xyz.length/6
  const positions=new Float32Array(3*n)
  const texture=new Float32Array(2*n)
  const meters=new Float32Array(2*n)
  const panel=new Float32Array(2*n)
  const growth=new Float32Array(2*n)
  const colors=new Float32Array(3*n)
  const uv=new T.Vector2()
  const fillStart=packed.soilStart??packed.xyz.length/6
  const river=riprap?new Uint8Array(n):undefined
  if(riprap && river){
    const [first,count]=riprap
    const end=first+count
    if(first<0 || count<=0 || first%3 || count%3 || end>walls.length)throw new Error('江滩石坡范围无效')
    for(let i=first;i<end;i++)river[walls[i]]=1
  }
  for(let i=0;i<n;i++){
    const x=xyz[6*i]*.001,y=xyz[6*i+1]*.001,z=xyz[6*i+2]*.001
    positions[3*i]=x
    positions[3*i+1]=y
    positions[3*i+2]=z
    const base=groundAt(tile,x,z,uv)
    texture[i*2]=uv.x
    texture[i*2+1]=uv.y
    meters[i*2]=xyz[6*i+3]*.01
    meters[i*2+1]=y
    panel[i*2]=meters[i*2]
    panel[i*2+1]=xyz[6*i+5]*.01
    growth[2*i]=xyz[6*i+4]*.01
    // 洞口原坡和外侧填土共用一个渲染批次。填土表面不按裸露岩壁处理。
    growth[2*i+1]=i>=fillStart?1:0
    if(river?.[i]){
      // 石滩与相邻地形使用同一幅航片。第二个分量 2 至 3 表示从坡脚到露石的过渡。
      // 第一个分量是相对水位，低处留有湿痕。水域裁切外的断面只显示块石。
      growth[2*i+1]=base===undefined?3:2+smooth((y-base)/1.52)
      meters[i*2]=uv.x
      meters[i*2+1]=uv.y
    }
    const light=.76+.21*growth[2*i]
    colors[3*i]=light
    colors[3*i+1]=light
    colors[3*i+2]=light*.96
  }
  const position=new T.BufferAttribute(positions,3)
  const material=soil.length || riprap?new T.ShaderMaterial({
    uniforms:layer.uniforms,vertexShader:layer.vertexShader,fragmentShader:layer.fragmentShader,
    defines:{...layer.defines,ROAD_GARDEN:1,...(riprap?{RIVER_ROCK:1}:{})},
    side:T.DoubleSide,toneMapped:layer.toneMapped,
  }):undefined
  if(material)material.userData.railCover=true
  const cover=new T.BufferAttribute(growth,2)
  if(packed.supports?.length){
    const concrete=m.textures.get('洞口跨路支座')??new T.MeshLambertMaterial()
    concrete.userData.railCover=true
    m.textures.set('洞口跨路支座',concrete)
    const batch=new Batch(m)
    const paints=[0x9b9e99,0xb7b9b3,0x737e7f]
    for(const [x,y,z,angle,width,height,depth,style] of packed.supports){
      batch.at(x*.001,y*.001,z*.001,angle*.000001)
      batch.box(paints[style],0,0,0,width*.001,height*.001,depth*.001,concrete)
    }
    batch.finish(group,!low,true)
  }
  if(casing.length){
    const geometry=new T.BufferGeometry()
    geometry.setAttribute('position',position)
    geometry.setAttribute('uv',new T.BufferAttribute(panel,2))
    geometry.setIndex(casing)
    geometry.computeVertexNormals()
    const frame=new T.Mesh(geometry,galleryPanels(m))
    frame.name='公路上方封闭廊道'
    frame.receiveShadow=true
    frame.castShadow=!low
    group.add(frame)
  }
  if(walls.length){
    const geometry=new T.BufferGeometry()
    const stone=masonry(m,night,true)
    if(riprap && material){
      const [first,count]=riprap
      const end=first+count
      if(first)geometry.addGroup(0,first,0)
      geometry.addGroup(first,count,1)
      if(end<walls.length)geometry.addGroup(end,walls.length-end,0)
      geometry.setAttribute('bankGrowth',cover)
    }
    geometry.setAttribute('position',position)
    geometry.setAttribute('color',new T.BufferAttribute(colors,3))
    geometry.setAttribute('uv',new T.BufferAttribute(meters,2))
    geometry.setIndex(walls)
    geometry.computeVertexNormals()
    const frame=new T.Mesh(geometry,riprap && material?[stone,material]:stone)
    frame.name='洞口翼墙和跨路外墙'
    frame.receiveShadow=true
    frame.castShadow=!low
    group.add(frame)
  }
  if(!soil.length || !material)return material
  const geometry=new T.BufferGeometry()
  geometry.setAttribute('position',position)
  geometry.setAttribute('uv',new T.BufferAttribute(texture,2))
  geometry.setAttribute('bankGrowth',cover)
  geometry.setIndex(soil)
  geometry.computeVertexNormals()
  softenBanks(geometry.getAttribute('normal').array as Float32Array,soil)
  if(fillStart<position.count)blendVergeNormals(tile,geometry,fillStart)
  const hill=new T.Mesh(geometry,material)
  hill.name='洞口沿街覆土'
  hill.receiveShadow=true
  hill.castShadow=!low
  group.add(hill)
  if(plants.length){
    const roots=plants.map(i=>new T.Vector3().fromBufferAttribute(position,i))
    slopePlants(group,m,roots,night,xyz[0],pineBelt)
  }
  return material
}
