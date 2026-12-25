import * as T from 'three'
import {Batch, type Materials, type XYZ} from './primitives'
import type {GeoTile} from './street-projection'

type Berth=NonNullable<GeoTile['berths']>[number]
const concrete=0xa7afb0, steel=0x516575, white=0xe6e9e3
const blue=0x2d617d, yellow=0xf4bc42, rubber=0x28333b

/** 伸缩缝沿长岸桥展开，直接在混凝土顶面着色，避免在路面上另叠小块。 */
function pierFinish(m:Materials) {
  const key='码头分仓混凝土'
  const cached=m.textures.get(key)
  if(cached)return cached
  const surface=new T.MeshLambertMaterial({vertexColors:true,side:T.DoubleSide})
  surface.customProgramCacheKey=()=>key
  surface.onBeforeCompile=shader=>{
    shader.vertexShader='attribute vec3 panel;\nvarying vec3 quayPanel;\n'+shader.vertexShader
      .replace('#include <begin_vertex>','#include <begin_vertex>\nquayPanel=panel;')
    shader.fragmentShader='varying vec3 quayPanel;\n'+shader.fragmentShader
      .replace('#include <color_fragment>',`
        #include <color_fragment>
        if(quayPanel.z>.5){
          vec2 uv=quayPanel.xy;
          vec2 spacing=vec2(4.8,3.6);
          vec2 cell=floor(uv/spacing);
          vec2 edge=(.5-abs(fract(uv/spacing)-.5))*spacing;
          float aa=clamp(length(fwidth(uv))*.43,.005,1.);
          float joint=1.-smoothstep(.021-aa,.021+aa,min(edge.x,edge.y));
          float tone=fract(sin(dot(cell,vec2(14.472,29.073)))*4179.52);
          float clear=1.-smoothstep(.038,.39,aa);
          diffuseColor.rgb*=.884+.081*tone-.35*joint*clear;
        }`)
  }
  m.textures.set(key,surface)
  return surface
}

/** 按真实边界给浮体和高桩承台封顶、封底。坡道靠岸一侧沿用各自岸边的地面高度。 */
function slab(parent:T.Group,m:Materials,berth:Berth){
  const vertices:number[]=[],faces:number[]=[],colors:number[]=[]
  const floating=berth.kind==='pontoon'
  const deck=new T.Color(floating?0xc0c3b9:0xbac0be)
  const fascia=new T.Color(floating?blue:0x84959b)
  const bottom=new T.Color(floating?0x223949:0x556871)
  const depth=floating?2.16:1.55
  const p=berth.points,n=p.length
  const contour=p.map(([x,,z])=>new T.Vector2(x,z))
  for(const [x,y,z] of p){
    vertices.push(x,y,z,x,y-depth,z)
    colors.push(deck.r,deck.g,deck.b,bottom.r,bottom.g,bottom.b)
  }
  for(const [a,b,c] of T.ShapeUtils.triangulateShape(contour,[])){
    faces.push(c*2,b*2,a*2,a*2+1,b*2+1,c*2+1)
  }
  const clockwise=T.ShapeUtils.isClockWise(contour)
  for(let i=0;i<n;i++){
    const [x,y,z]=p[i],[u,h,v]=p[(i+1)%n]
    const first=vertices.length/3
    vertices.push(x,y-depth,z,x,y,z,u,h,v,u,h-depth,v)
    for(const tint of [bottom,fascia,fascia,bottom])colors.push(tint.r,tint.g,tint.b)
    const order=clockwise?[0,2,1,0,3,2]:[0,1,2,0,2,3]
    for(const j of order)faces.push(first+j)
  }
  const geometry=new T.BufferGeometry()
  geometry.setAttribute('position',new T.Float32BufferAttribute(vertices,3))
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  geometry.setIndex(faces)
  geometry.computeVertexNormals()
  if(!floating){
    const [x,,z]=p[2]
    const axis=new T.Vector2(p[3][0]-x,p[3][2]-z).normalize()
    const panels=new Float32Array(vertices.length)
    for(let i=0;i<n;i++){
      const dx=p[i][0]-x,dz=p[i][2]-z
      panels.set([dx*axis.x+dz*axis.y,dz*axis.x-dx*axis.y,1],i*6)
    }
    geometry.setAttribute('panel',new T.BufferAttribute(panels,3))
  }
  let material=floating?m.textures.get('harbour'):pierFinish(m)
  if(!material){
    material=new T.MeshLambertMaterial({vertexColors:true,side:T.DoubleSide})
    m.textures.set('harbour',material)
  }
  const hull=new T.Mesh(geometry,material)
  hull.name=floating?'趸船浮体':'高桩承台'
  hull.receiveShadow=true
  parent.add(hull)
}

/** 浮桥逐折接岸，水上部分由浮箱托住，坡道和栏杆沿同一组点起伏。 */
function gangway(batch:Batch,{points,level}:Berth,low:boolean){
  for(let i=1;i<points.length;i++){
    const [x,y,z]=points[i-1],[u,h,v]=points[i]
    const run=Math.hypot(u-x,v-z)
    const length=Math.hypot(run,h-y)
    const yaw=Math.atan2(u-x,v-z)
    batch.at((x+u)/2,(y+h)/2,(z+v)/2,yaw,1,-Math.atan2(h-y,run))
    batch.box(0xb7b9ac,0,-.17,0,2.52,.34,length+.16)
    for(const side of [-1,1]){
      batch.box(blue,side*1.22,-.23,0,.18,.51,length+.15)
      batch.box(white,side*1.18,1.08,0,.105,.1,length+.19)
      if(!low)batch.box(steel,side*1.18,.56,0,.072,.062,length+.13)
      const bays=Math.ceil(run/(low?6:3))
      for(let j=0;j<=bays;j++)batch.box(steel,side*1.18,.52,length*(j/bays-.5),.09,1.12,.09)
    }
    const spans=Math.ceil(run/12)
    for(let j=0;j<spans;j++){
      const t=(j+.5)/spans
      const top=y+(h-y)*t-.29
      if(top>level+1.65)continue
      const base=level-.6
      batch.at(x+(u-x)*t,top,z+(v-z)*t,yaw)
      batch.box(steel,0,-.18,0,2.78,.41,.76)
      batch.box(blue,0,(base-top-.25)*.5,0,2.64,top-base-.25,Math.min(3.2,run/spans*.6))
    }
  }
}

function pontoon(batch:Batch,{points}:Berth,low:boolean,night:boolean){
  // 长边方向由轮廓决定。中部候船棚两侧给上下船留出通道，边缘布置防撞轮胎。
  const edges=points.map(([x,,z],i)=>{
    const [u,,v]=points[(i+1)%points.length]
    return {length:Math.hypot(u-x,v-z),yaw:Math.atan2(z-v,u-x)}
  })
  const {yaw}=edges.reduce((a,b)=>a.length>b.length?a:b)
  const cos=Math.cos(yaw),sin=Math.sin(yaw)
  const along=points.map(([x,,z])=>x*cos-z*sin)
  const across=points.map(([x,,z])=>x*sin+z*cos)
  const mid=(values:number[])=>(Math.min(...values)+Math.max(...values))*.5
  const length=Math.max(...along)-Math.min(...along)
  const half=(Math.max(...across)-Math.min(...across))*.5
  const x=mid(along)*cos+mid(across)*sin,z=mid(across)*cos-mid(along)*sin
  batch.at(x,points[0][1],z,yaw)
  const canopy=Math.min(16,length*.38)
  batch.box(blue,0,3.32,0,canopy+.54,.31,4.52)
  batch.box(white,0,3.07,0,canopy+.46,.21,4.43)
  batch.box(night?0xf9dfac:0x7d9cae,0,1.45,0,canopy-.63,2.9,3.4,night?batch.m.flat:batch.m.lit)
  batch.box(white,0,.48,0,canopy-.53,.96,3.55)
  for(const side of [-1,1]){
    for(let j=0;j<=6;j++)batch.box(white,canopy*(j/6-.5),1.52,side*1.74,.17,3.09,.21)
    batch.box(blue,0,-.58,side*half,length+.12,.64,.19)
    batch.box(white,0,-.16,side*half,length+.18,.15,.22)
    const count=Math.floor(length/5.6)
    for(let j=0;j<count;j++){
      const at=length*((j+.5)/count-.5)
      batch.pole(rubber,at,-.72,side*(half+.13),1.02,.37,batch.m.lit,Math.PI/2)
      if(!low)batch.pole(steel,at,-.72,side*(half+.331),.46,.045,batch.m.lit,Math.PI/2)
    }
    for(const end of [-1,1]){
      const at=end*(length*.5-1.25)
      batch.pole(steel,at,.28,side*(half-.78),.36,.62)
      batch.pole(yellow,at,.59,side*(half-.78),.56,.14)
      batch.box(white,at-end*2.6,.98,side*(half-.32),5.4,.11,.08)
      for(let i=0;i<4;i++)batch.box(steel,at-end*i*1.77,.5,side*(half-.32),.085,1,.085)
    }
  }
}

/** 只沿两条临空长边设栏杆。不同引桥宽度和两侧纵坡不同，两端都留出横向通道。 */
function rampRail(batch:Batch,a:number[],b:number[],c:number[],d:number[],low:boolean) {
  const inset=(p:number[],q:number[]):XYZ=>{
    const t=.28/Math.hypot(p[0]-q[0],p[2]-q[2])
    return p.map((v,i)=>v+(q[i]-v)*t) as XYZ
  }
  const start=inset(a,b),end=inset(c,d)
  const dx=end[0]-start[0],dz=end[2]-start[2],dy=end[1]-start[1]
  const length=Math.hypot(dx,dz)
  const turn=Math.atan2(dx,dz)
  const pitch=-Math.atan2(dy,length)
  const middle=start.map((v,k)=>(v+end[k])*.5)
  batch.at(middle[0],middle[1],middle[2],turn,1,pitch)
  const run=Math.hypot(length,dy)-1.2
  batch.box(0x909b98,0,.056,0,.36,.176,run+.22)
  batch.box(white,0,1.017,0,.082,.084,run+.1)
  if(!low)batch.box(steel,0,.551,0,.057,.061,run+.1)
  const bays=Math.ceil(run/(low?6:3.2))
  for(let i=0;i<=bays;i++){
    batch.box(i===0||i===bays?yellow:steel,0,.55,(i/bays-.5)*run,.092,.965,.092)
  }
}

/** OSM 880880828 的长岸桥。外缘沿 2 至 3 号端点，八处引桥分别接到各自的岸坡。 */
function pier(batch:Batch,{points,level}:Berth,low:boolean){
  const [x,y,z]=points[2],[u,,v]=points[3]
  const length=Math.hypot(u-x,v-z)
  const yaw=Math.atan2(z-v,u-x)
  const count=Math.ceil(length/24)
  const base=level-2.2
  batch.at(x,y,z,yaw)
  for(let i=0;i<count;i++){
    const at=(i+.5)*length/count
    batch.box(concrete,at,-1.96,-14.5,2.4,1.53,27.7)
    for(const offset of [-3.3,-24.4]){
      batch.pole(0x829499,at,(base-y-2.3)*.5,offset,1.94,y-base-2.3)
      batch.box(0x839399,at,-2.61,offset,2.9,1.72,3.8)
    }
    batch.box(rubber,at,-1.33,.16,3.2,2.82,.49)
    batch.pole(steel,at,.42,-1.58,.69,.84)
    batch.pole(yellow,at,.86,-1.58,1.04,.23)
    if(!low){
      for(const sign of [-1,1])batch.box(white,at+sign*5,.078,-.54,8.52,.16,.41)
      batch.box(yellow,at,.116,-.53,1.06,.22,.46)
      // 伸缩缝略高于承台，连续的服务路从上方通过。
      batch.box(0x89928d,at,.009,-15.08,.105,.018,28.32)
    }
  }
  batch.box(steel,length/2,-1.14,.033,length,.48,.11)
  const midpoint=(a:number,b:number):XYZ=>points[a].map((value,k)=>(value+points[b][k])*.5) as XYZ
  for(const [a,b,c,d] of [[0,50,1,49],[6,7,5,8],[12,13,11,14],[18,19,17,20],
    [24,25,23,26],[30,31,29,32],[36,38,35,39],[43,44,42,45]]){
    rampRail(batch,points[a],points[b],points[c],points[d],low)
    rampRail(batch,points[b],points[a],points[d],points[c],low)
    const from=midpoint(a,b),to=midpoint(c,d)
    const turn=Math.atan2(to[0]-from[0],to[2]-from[2])
    for(const t of [.34,.73]){
      const [x,y,z]=from.map((value,k)=>value+(to[k]-value)*t)
      batch.at(x,y,z,turn)
      batch.box(concrete,0,-1.8,0,9.43,1.82,2.37)
      for(const side of [-1,1])batch.pole(0x829499,side*3.1,(base-y-2.3)*.5,0,1.85,y-base-2.3)
    }
  }
}

export function buildBerths(parent:T.Group,m:Materials,entries:Berth[],low:boolean,night:boolean){
  const group=new T.Group()
  group.name='沿江码头'
  group.userData.ways=entries.map(item=>item.way)
  const batch=new Batch(m)
  for(const entry of entries){
    if(entry.kind==='walk'){
      gangway(batch,entry,low)
      continue
    }
    slab(group,m,entry)
    if(entry.kind==='pontoon')pontoon(batch,entry,low,night)
    else pier(batch,entry,low)
  }
  batch.finish(group,false,true)
  parent.add(group)
}
