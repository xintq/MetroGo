import * as T from 'three'
import {Batch, type Materials, smooth} from './primitives'
import {groundAt,terrainHeight,type GeoTile} from './street-projection'
import {RoadSpace} from './viaduct'

export interface StationMouth {
  x:number
  y:number
  z:number
  yaw:number
  extend:number
  gap:number
  back:boolean
  offset:number
  direction:number
  mono:boolean
  trim?:number
}

type Ground=Record<string,GeoTile>

/** 把楼房的整个轮廓投影到洞口坐标。d 为向洞内的距离，u 为洞口横向位置。 */
export function buildingsNearMouth(tiles:Ground,x:number,z:number,yaw:number,reach:number,radius:number){
  const sin=Math.sin(yaw),cos=Math.cos(yaw)
  const corners=[]
  for(const tile of Object.values(tiles))for(const house of tile.b){
    let left=Infinity,right=-Infinity,near=Infinity,far=-Infinity
    for(let i=2;i<house.length;i+=2){
      const dx=house[i]-x,dz=house[i+1]-z
      const u=dx*cos-dz*sin,d=-dx*sin-dz*cos
      left=Math.min(left,u)
      right=Math.max(right,u)
      near=Math.min(near,d)
      far=Math.max(far,d)
    }
    if(far>=0 && near<=reach+3 && left<=radius && right>=-radius)corners.push({left,right,near,far})
  }
  return corners
}

/** 鸟瞰专用。洞口以外仍由站外地形控制，行车隧道沿用原路线与净空。 */
export function stationPortals(m:Materials,tiles:Ground,parent:T.Object3D,
  plans:StationMouth[],lift:number,streets?:RoadSpace,layers?:Map<GeoTile,T.ShaderMaterial>){
  if(!plans.length)return
  const road=streets??RoadSpace.forStation(tiles)
  const batch=new Batch(m)
  const group=new T.Group()
  group.name='站区隧道口'
  group.userData.mouths=plans.length
  group.userData.slopes=plans.map(plan=>portal(batch,tiles,road,plan,lift,layers))
  batch.finish(group,false,true)
  parent.add(group)
}

function portal(b:Batch,tiles:Ground,road:RoadSpace,plan:StationMouth,lift:number,layers?:Map<GeoTile,T.ShaderMaterial>){
  const {x,z,yaw,extend,gap,mono}=plan
  const y=plan.y+lift
  const width=gap*.5+3.46-(plan.trim??0)
  const base=mono?-1.57:-.63
  const outer=width+.47
  const sin=Math.sin(yaw),cos=Math.cos(yaw)
  const local=(u:number,d:number)=>({x:x+u*cos-(d+extend)*sin,z:z-u*sin-(d+extend)*cos})
  const ground=(u:number,d:number)=>{
    const point=local(u,d)
    return terrainHeight(tiles,point.x,point.z)-y
  }
  const occupied=(u:number,d:number,r:number)=>{
    const point=local(u,d)
    return road.occupied(point.x,point.z,y,r)
  }

  // 护墙沿路缘退让。下方有公路时只保留梁板，柱脚落在车行道以外。
  let length=9.6
  let elevated=false
  for(let d=0;d<=length;d++){
    for(let u=-outer;u<=outer;u+=.93){
      if(!occupied(u,d,.78))continue
      elevated=true
      if(ground(u,d)>base-5.3)length=Math.min(length,Math.max(3.2,d-.85))
    }
  }
  const origin=local(0,0)
  b.at(origin.x,y,origin.z,yaw)
  const center=-(length-extend)*.5
  const total=length+extend
  b.box(0x9ca6a2,0,base-.29,center,outer*2,.58,total+.09)
  for(const lane of gap?[gap*.5,-gap*.5]:[0]){
    if(mono){
      b.box(0xb7b9b0,lane,-.75,center,.84,1.52,total+.15)
    }else{
      b.box(0x767572,lane,-.36,center,3.54,.56,total+.13)
      for(const sign of [-1,1])b.box(0xbfcbca,lane+.718*sign,.025,center,.117,.13,total+.13)
    }
  }

  if(!elevated){
    let bottom=base-.56
    for(const u of [-outer,0,outer])for(const d of [0,length*.5,length]){
      bottom=Math.min(bottom,ground(u,d)-.6)
    }
    b.box(0x8c9491,0,(bottom+base)*.5,-length*.5,outer*2,base-bottom,length)
  }else{
    // 能由前一跨悬挑时不在道口中央另立桥柱。
    for(const u of [0,-width+.85,width-.85]){
      const near=Math.min(length*.5,3.5)
      if(occupied(u,near,1.54))continue
      const foot=Math.min(ground(u-.78,near),ground(u+.78,near),ground(u,near))-.6
      const height=base-.35-foot
      if(height>1)b.box(0x9ba5a3,u,foot+height*.5,-near,1.51,height,1.48)
    }
  }

  const spring=6.08
  for(const side of [-1,1]){
    const post=side*width
    b.box(0x717c7c,post,(base+spring)*.5,-length*.5,.92,spring-base,length)
    b.box(0xb4bcb8,post,(base+spring)*.5,.05,1.04,spring-base,1.64)
    b.box(0xdce1db,post,2.77,.91,1.09,6.41,.2)
    b.box(0x858f8c,post-side*.8,5.62,-.13,1.6,.6,1.62,b.m.lit,0,0,side*Math.PI*.22)
    for(let i=0;i<5;i++){
      b.box(i%2?0x343d3d:0xf6c750,post-side*.27,.3+.36*i,1.024,.46,.34,.06,b.m.flat)
    }
    b.box(0x516063,post-side*.51,3.38,-length*.5,.09,.21,length)
    b.box(0xe4f6db,post-side*.55,3.45,-length*.49,.14,.12,length*.59,b.m.flat)
  }
  if(gap){
    const column=Math.max(.31,gap-5.78)
    b.box(0x8b9392,0,(base+spring)*.5,-length*.5,column,spring-base,length+.09)
    b.box(0xbac2be,0,2.84,.46,column+.064,6.52,.88)
  }
  b.box(0xa6b2ac,0,spring+.43,-length*.5,outer*2+.15,.89,length+.1)
  b.box(0xbec5bd,0,6.56,.04,outer*2+.37,1.06,2.09)
  b.box(0xe0e1d7,0,7.13,.14,outer*2+.66,.19,2.35)
  b.box(0x687775,0,spring-.03,1.08,outer*2,.135,.14)
  // 退进洞内的暗部使远景能看清洞门，轨面从洞门底部连续伸入。
  b.box(0x1d2b30,0,(spring+base)*.5,-length+.08,width*2,spring-base,.13,b.m.flat)

  // 侧后方的房屋不影响洞顶。将每栋楼的整个轮廓投影到洞口坐标，坡脚在最近的楼前收住。
  const extra=gap?Math.min(25,Math.max(0,-ground(0,12)-7)*2):0
  let end=elevated?0:length+29+extra
  const cover=outer+1.25
  const corners=elevated?[]:buildingsNearMouth(tiles,origin.x,origin.z,yaw,end,outer+24)
  if(!elevated){
    for(const {left,right,near} of corners){
      if(left>cover+1 || right< -cover-1)continue
      end=Math.min(end,near-1.2)
    }
    // 道路可能从洞顶两侧经过。逐排检查整个坡脚，包含路肩和两排之间的空隙。
    const across=Math.ceil(cover)
    for(let d=1;d<=end+1;d++){
      for(let j=-across;j<=across;j++){
        if(occupied(cover*j/across,d,.91)){
          end=d-1.1
          break
        }
      }
    }
  }
  const reach=end-length>3.5?end-length:0
  const centerline=local(0,length)
  const patch=Object.values(tiles).find(tile=>groundAt(tile,centerline.x,centerline.z)!==undefined)
  if(reach && patch)backfill(b,ground,local,patch,layers?.get(patch)??b.m.lit,y,outer,length,reach,(side,d)=>{
    const height=7.2-ground(side*outer,d)
    let limit=gap?Math.min(20,Math.max(13,height*1.25)):5
    for(const {left,right,near,far} of corners){
      if(d<near-2.5 || d>far+2.5)continue
      const gap=(side<0?-right:left)-outer
      if(gap>0)limit=Math.min(limit,gap-1.25)
    }
    for(let u=1.25;u<=limit+1;u++){
      if(occupied(side*(outer+u),d,1.3))return Math.max(1.25,u-1.45)
    }
    return Math.max(1.25,limit)
  })
  b.at()
  return reach
}

/** 横断面沿洞门后方逐渐展开。每一侧分别向现有路缘和墙脚收坡。 */
export function backfill(b:Batch,ground:(u:number,d:number)=>number,local:(u:number,d:number)=>{x:number;z:number},
  patch:GeoTile,material:T.Material,altitude:number,outer:number,depth:number,reach:number,
  margin:(side:number,d:number)=>number,road=false){
  const vertices:number[]=[],indices:number[]=[],uv:number[]=[]
  const projected=new T.Vector2()
  const rows=Math.ceil((reach+depth)/1.35)
  const start=1.03,step=(depth+reach-start)/rows
  const spread=(side:number)=>{
    const width=[]
    for(let i=0;i<=rows;i++)width.push(margin(side,start+step*i))
    // 给墙角和街道的折线留出连续的斜坡，避免某一排突然向外凸出。
    for(let i=rows-1;i>=0;i--)width[i]=Math.min(width[i],width[i+1]+step*.83)
    for(let i=1;i<=rows;i++)width[i]=Math.min(width[i],width[i-1]+step*.83)
    return width
  }
  const left=spread(-1),right=spread(1)
  for(let i=0;i<=rows;i++){
    const d=start+step*i
    const front=smooth((d-start)/(road?5.8:9.6))
    const rear=smooth((d-depth)/reach)
    const riseAcross=ground(outer+right[i],d)-ground(-outer-left[i],d)
    // 硬质衬砌完整留在洞顶以下。洞外边坡从两边向现有地面过渡。
    for(let j=0;j<=20;j++){
      const side=j<10?-1:1
      const lateral=Math.abs(j-10)
      const shoulder=Math.max(0,(lateral-4)/6)
      const flare=(side<0?left:right)[i]*front
      const u=side*(outer*Math.min(1,lateral/4)+shoulder*flare)
      const level=ground(u,d)-.49
      const crown=(road?6.49:7.24)+.19*Math.cos(Math.min(1,Math.abs(u)/outer)*1.48)
      const rise=front*((road?2.36:.38)+.14*Math.sin(u*.31+d*.25))
      const uphill=smooth(side*riseAcross/6)
      const across=smooth(shoulder**(1+.45*uphill))
      const weight=(1-rear)*(1-across)
      const y=level+Math.max(0,crown+rise-level)*weight
      // 直接使用站区世界坐标和相同的影像、地类、坡向及天气着色。
      const point=local(u,d)
      groundAt(patch,point.x,point.z,projected)
      vertices.push(point.x,altitude+y,point.z)
      uv.push(projected.x,projected.y)
      if(!i || !j)continue
      const k=i*21+j
      indices.push(k-22,k-21,k-1,k-1,k-21,k)
    }
  }
  const geo=new T.BufferGeometry()
  geo.name=road?'公路隧道护坡':'站区洞顶护坡'
  geo.setAttribute('position',new T.Float32BufferAttribute(vertices,3))
  geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  b.m.extra.push(geo)
  b.at()
  b.shape(geo,material,0xffffff,0,0,0,1,1,1)
}
