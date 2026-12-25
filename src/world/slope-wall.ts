import * as T from 'three'
import {Batch,type Materials} from './primitives'
import {groundAt,type GeoTile} from './street-projection'

/** 岩石照片以米为单位沿挡墙展开，石块分缝和排水孔只在近处显现。 */
export function masonry(m:Materials,night:boolean,portal=false){
  const key=(portal?'洞口护面':'坡道毛石护面')+Number(night)
  const cached=m.textures.get(key)
  if(cached)return cached
  const material=new T.MeshLambertMaterial({
    map:m.image('/world/materials/rock.webp',true),side:T.DoubleSide,vertexColors:true,
    emissive:night?0x070806:0x171811,
  })
  material.customProgramCacheKey=()=>key
  if(portal)material.userData.railCover=true
  material.onBeforeCompile=shader=>{
    shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
      vec2 metres=vMapUv;
      vec3 grain=texture2D(map,metres/vec2(4.5,3.8)).rgb;
      vec3 weathering=texture2D(map,vec2(.21,.67)+metres/vec2(17.3,6.1)).rgb;
      float patchiness=dot(weathering,vec3(.27,.58,.15));
      float aa=max(.004,.56*length(fwidth(metres)));
      float row=floor(metres.y/.395);
      float span=.78+.15*sin(row*227.72);
      vec2 tile=vec2((metres.x+row*.43)/span,metres.y/.395);
      vec2 edge=abs(fract(tile+.5)-.5)*vec2(span,.395);
      float joint=1.-smoothstep(.013-aa,.021+aa,min(edge.x,edge.y));
      float tint=fract(sin(dot(floor(tile),vec2(34.56,27.15)))*2397.5);
      vec3 stone=mix(vec3(.20,.175,.146),mix(grain,weathering,.23)*vec3(.94,.82,.72),.69);
      float moss=1.-smoothstep(.39,.91+patchiness*1.35,metres.y);
      stone*=.86+min(.42,patchiness);
      stone=mix(stone,stone*vec3(.60,.83,.50),moss);
      float level=1.-smoothstep(.08,.33,aa);
      stone*=1.+level*(.27*(tint-.5)-.46*joint);
      vec2 drain=(fract((metres+vec2(.3,1.12))/vec2(3.1,1.64))-.5)*vec2(3.1,1.64);
      float hole=1.-smoothstep(.055-aa,.069+aa,length(drain));
      float stain=(1.-smoothstep(.04,.18,abs(drain.x)))*smoothstep(0.,.09,-drain.y)*(1.-smoothstep(.16,.61,-drain.y));
      diffuseColor.rgb*=stone*(1.-level*(.78*hole+.28*stain));
    `)
  }
  m.textures.set(key,material)
  return material
}

export function buildSlopeWalls(group:T.Group,m:Materials,walls:NonNullable<GeoTile['slopeWalls']>,low:boolean,night:boolean,
  hillside?:{tile:GeoTile;layer:T.ShaderMaterial}){
  const xyz:number[]=[],uv:number[]=[],indices:number[]=[],back:number[]=[],colors:number[]=[]
  const texture=new T.Vector2()
  const trim=new Batch(m)
  for(const {rows,rail} of walls){
    for(const [i,row] of rows.entries()){
      const [along,x,y,z,tx,ty,tz,bx,by,bz]=row.map(value=>value*.01)
      const first=xyz.length/3
      // 墙面与压顶共边，内侧延伸到坡面之下。压顶单独使用法线。
      xyz.push(x,y,z,tx,ty,tz,tx,ty,tz,bx,by,bz)
      const h=ty-y
      uv.push(along,0,along,h)
      if(hillside){
        // 从压顶往山坡内的三米是回填土，按原地块投影。毛石材质只留在临路一侧，
        // 避免地面穿过隐藏的后缘时露出一排棕色碎片。
        groundAt(hillside.tile,tx,tz,texture)
        uv.push(texture.x,texture.y)
        groundAt(hillside.tile,bx,bz,texture)
        uv.push(texture.x,texture.y)
      }else uv.push(along,h,along,h+Math.hypot(tx-bx,tz-bz))
      colors.push(.63,.67,.61,1,1,.97,.94,.98,.89,.45,.60,.42)
      if(i){
        indices.push(first-4,first,first-3,first-3,first,first+1)
        back.push(first-2,first+2,first-1,first-1,first+2,first+3)
      }
      if(!rail)continue
      trim.pole(0x677978,tx,ty+.46,tz,.075,1.013,m.metal)
      if(!i)continue
      const previous=rows[i-1]
      const px=previous[4]*.01,py=previous[5]*.01,pz=previous[6]*.01
      trim.beam(0xb3aea2,[px,py,pz],[tx,ty,tz],.196)
      for(const rise of [.38,.94]){
        trim.beam(0x778784,[px,py+rise,pz],[tx,ty+rise,tz],.057,m.metal)
      }
      if(!low)for(let k=1;k<7;k++){
        const t=k/7
        trim.pole(0x617470,px+(tx-px)*t,py+(ty-py)*t+.493,pz+(tz-pz)*t,.033,.877,m.metal)
      }
    }
  }
  trim.finish(group,false,true)
  const shape=new T.BufferGeometry()
  shape.setAttribute('position',new T.Float32BufferAttribute(xyz,3))
  shape.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  shape.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  shape.setIndex(indices.concat(back))
  shape.computeVertexNormals()
  const stone=masonry(m,night)
  if(hillside){
    shape.addGroup(0,indices.length,0)
    shape.addGroup(indices.length,back.length,1)
    const normals=shape.getAttribute('normal')
    for(let i=0;i<normals.count;i++){
      if(i%4<2 || normals.getY(i)>=0)continue
      normals.setXYZ(i,-normals.getX(i),-normals.getY(i),-normals.getZ(i))
    }
  }
  const face=new T.Mesh(shape,hillside?[stone,hillside.layer]:stone)
  face.name='坡脚石砌挡墙'
  face.receiveShadow=true
  face.castShadow=!low
  group.add(face)
}
