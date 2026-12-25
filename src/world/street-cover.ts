import * as T from 'three'
import {randomSeed,smooth,type Batch,type Materials} from './primitives'
import {slopePlants} from './vegetation'
import type {Pavement} from './roads'
import {groundAt,terrainHeight,type GeoTile,type StationPassage} from './street-projection'

type Gallery=NonNullable<StationPassage['gallery']>

/** 洞内车道已和外侧车道一同铺设。衬砌沿路面起伏，在两洞口之间留出贯通空间。 */
export function galleryLining(surface:Pavement,lights:Batch,{first,last,rows}:Gallery){
  const {kerb,shade,walls}=surface
  const begin=kerb.length/3
  // 每个断面从左墙脚到右墙脚，共四点。与门楣相接处从外侧包住门边，避免同面闪烁。
  for(let n=first-1;n<=last+1;n++){
    const i=n*9
    const x=rows[i]*.001,z=rows[i+1]*.001
    const u=rows[i+2]*.001,v=rows[i+3]*.001
    const foot=rows[i+4]*.001,roof=rows[i+5]*.001
    const start=kerb.length/3
    kerb.push(x-u,foot,z-v,x-u,roof,z-v,x+u,roof,z+v,x+u,foot,z+v)
    const daylight=1-smooth(Math.min(n-first,last-n)/14)
    const glow=.082+.115*daylight+.016*Math.cos((n-first)*Math.PI*.5)
    for(const weight of [.95,.77,.77,.95])shade.push(weight*glow,weight*glow*1.05,weight*glow*1.09)
    if(start===begin)continue
    for(let k=start;k<start+3;k++)walls.push(k-4,k-3,k,k,k-3,k+1)
    if(n>first+1 && n<last-1 && (n-first)%4===0){
      lights.at(x,roof-.11,z,Math.atan2(-v,u))
      for(const sign of [-1,1])lights.box(0xffefd0,sign*3.1,0,0,.16,.055,.94,lights.m.flat)
      lights.at()
    }
  }
}

function galleryBank(tiles:Record<string,GeoTile>,tile:GeoTile,rows:number[],seed:number){
  const xyz:number[]=[],indices:number[]=[],uv:number[]=[]
  const plants:T.Vector3[]=[],growth:number[]=[]
  const random=randomSeed(seed)
  const texture=new T.Vector2()
  const halfColumns=14,columns=halfColumns*2+1
  for(let i=0;i<rows.length;i+=9){
    const x=rows[i]*.001,z=rows[i+1]*.001
    const u=rows[i+2]*.001,v=rows[i+3]*.001
    const half=Math.hypot(u,v)
    const roof=rows[i+5]*.001
    const crown=rows[i+8]*.001
    // 路堑底部已经向下开挖，土坡要接回两侧原有山地，不能沿路堑再凹陷一次。
    const toe=(sign:number)=>{
      const spread=rows[i+(sign<0?6:7)]*.001
      const offset=sign*(1+spread/half)
      return terrainHeight(tiles,x+u*offset,z+v*offset)-.37
    }
    const left=toe(-1),right=toe(1)
    const n=i/9
    const toMouth=Math.min(n,rows.length/9-1-n)
    for(let j=-halfColumns;j<=halfColumns;j++){
      const shoulder=Math.max(0,(Math.abs(j)-4)/(halfColumns-4))
      const width=rows[i+(j<0?6:7)]*.001
      const across=Math.sign(j)*(Math.min(1,Math.abs(j)/4)+width*shoulder/half)
      const px=x+u*across,pz=z+v*across
      const ridge=.47*Math.sin(n*.083)+.16*Math.sin(n*.22)
      const rolling=.22*Math.cos(n*.29+j*.41)+.14*Math.sin(n*.16-j*.66)
      const relief=.88+.48*Math.exp(-.29*(across-ridge)**2)+rolling
      const above=roof+.54+crown*relief
      const base=terrainHeight(tiles,px,pz)
      const slope=above+((j<0?left:right)-above)*smooth(shoulder)
      // 临近坡脚时逐点贴回原地形，树丛、草色和土坡的过渡不共用一条直边。
      const merge=smooth((shoulder-.47+.058*rolling)/.53)
      const elevation=slope+(base-.15-slope)*merge
      groundAt(tile,px,pz,texture)
      const k=xyz.length/3
      xyz.push(px,elevation,pz)
      uv.push(texture.x,texture.y)
      const border=(1-shoulder)*width
      const soil=smooth((elevation-base)/1.65)
      const wing=smooth(toMouth/2)*smooth(border/2)*(1-smooth(toMouth/10))
      growth.push(soil*Math.max(.69*wing,smooth(border/10))*(.83+.41*rolling))
      // 根直接取细分坡面顶点。入口、护墙及坡外的道路都留出完整的树冠宽度。
      const chance=.074+.059*Math.sin(n*.24+j*.42)+.047*Math.cos(n*.54-j*.26)
      if(toMouth>=9 && border>4.75 && random()<chance*smooth(border/9) && elevation>base+.26){
        plants.push(new T.Vector3(px,elevation,pz))
      }
      if(i && j>-halfColumns)indices.push(k-columns-1,k-columns,k-1,k-1,k-columns,k)
    }
  }
  return {xyz,indices,uv,plants,growth}
}

function entranceBank(tiles:Record<string,GeoTile>,tile:GeoTile,portal:StationPassage,bank:number[]){
  const {floor,inner}=portal
  const [start,end,reach,half,left,right,crown]=bank.map(value=>value*.001)
  const k=floor.length-6
  const ox=floor[k]*.001,oy=floor[k+1]*.001,oz=floor[k+2]*.001
  const length=Math.hypot(inner[0]*.001-ox,inner[2]*.001-oz)
  const grade=(inner[1]*.001-oy)/length
  const dx=(inner[0]*.001-ox)/length,dz=(inner[2]*.001-oz)/length
  const roof=(portal.height*.001+.44)*Math.hypot(1,grade)
  const positions:number[]=[],indices:number[]=[],uv:number[]=[]
  const texture=new T.Vector2()
  const frontRows=Math.max(2,Math.ceil((end-start)/1.2))
  const backRows=portal.through?0:Math.max(3,Math.ceil(reach/1.26))
  const columns=17
  for(let i=0;i<=frontRows+backRows;i++){
    const d=portal.through?start+(length-start)*i/frontRows
      :i<=frontRows?start+(end-start)*i/frontRows:end+reach*(i-frontRows)/backRows
    const front=smooth((d-start)/Math.min(3.9,end-start))
    const rear=portal.through?0:smooth((d-end)/reach)
    const center=oy+roof+grade*Math.min(d,length)+.088
    for(let j=0;j<columns;j++){
      const sign=j<8?-1:1
      const x=Math.abs(j-8)
      const shoulder=Math.max(0,(x-3)/5)
      const spread=(sign<0?left:right)*(.035+.965*front)
      const across=sign*(half*Math.min(1,x/3)+spread*shoulder)
      const px=ox+dx*d-dz*across,pz=oz+dz*d+dx*across
      const under=terrainHeight(tiles,px,pz)-.37
      const relief=portal.through?.902+.077*Math.cos(across*.5):.89+.081*Math.sin(across*.53+d*.33)+.069*Math.cos(d*.59)
      const top=center+crown*front*relief
      const weight=(1-rear)*(1-smooth(shoulder))
      const py=under+Math.max(0,top-under)*weight
      groundAt(tile,px,pz,texture)
      const index=positions.length/3
      positions.push(px,py,pz)
      uv.push(texture.x,texture.y)
      if(!i || !j)continue
      indices.push(index-columns-1,index-columns,index-1,index-1,index-columns,index)
    }
  }
  return {xyz:positions,indices,uv,plants:undefined,growth:undefined}
}

/** 洞顶和坡脚与原地形共用航片、坡向、植被与季节颜色。两侧分别向可用空间放坡。 */
export function streetCover(materials:Materials,tiles:Record<string,GeoTile>,portal:StationPassage,
  night:boolean,layers?:Map<GeoTile,T.ShaderMaterial>){
  const {floor,inner,bank,gallery}=portal
  if(!bank)return
  const k=floor.length-6
  const vx=inner[0]-floor[k],vz=inner[2]-floor[k+2]
  const scale=bank[1]/Math.hypot(vx,vz)
  const x=(floor[k]+vx*scale)*.001,z=(floor[k+2]+vz*scale)*.001
  const tile=Object.values(tiles).find(t=>groundAt(t,x,z)!==undefined)
  if(!tile)return
  const mesh=gallery?galleryBank(tiles,tile,gallery.rows,portal.way):entranceBank(tiles,tile,portal,bank)
  const geo=new T.BufferGeometry()
  geo.setAttribute('position',new T.Float32BufferAttribute(mesh.xyz,3))
  geo.setAttribute('uv',new T.Float32BufferAttribute(mesh.uv,2))
  geo.setIndex(mesh.indices)
  geo.computeVertexNormals()
  const layer=layers?.get(tile)
  const cover=new T.Mesh<T.BufferGeometry,T.Material>(geo,layer??materials.lit)
  cover.name='站区公路边坡'
  if(mesh.growth && mesh.plants){
    geo.name='公路通道覆土'
    geo.setAttribute('bankGrowth',new T.Float32BufferAttribute(mesh.growth.flatMap(cover=>[cover,0]),2))
    if(layer){
      // 同一地块共享原航片、阴影、季节和大气参数，只有实际覆土才混入草被。
      const material=new T.ShaderMaterial({
        uniforms:layer.uniforms,vertexShader:layer.vertexShader,fragmentShader:layer.fragmentShader,
        defines:{...layer.defines,ROAD_GARDEN:1},side:layer.side,toneMapped:layer.toneMapped,
      })
      materials.textures.set('洞顶植被-'+portal.way,material)
      cover.material=material
      const stand=new T.Group()
      slopePlants(stand,materials,mesh.plants,night,portal.way)
      cover.add(stand)
    }
  }
  return cover
}
