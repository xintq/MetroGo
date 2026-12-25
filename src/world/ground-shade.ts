import * as T from 'three'
import type { Materials } from './primitives'
import type { GeoTile } from './street-projection'
import type { UnderWater } from './river-city'
import { buildingFootprints } from './building-plots'

const wallSize={full:512,low:256}

/** 用地块名校验排列顺序，避免把旧路网的投影贴到另一处。 */
export function wallShadeHeader(keys:string[]){
  return new TextEncoder().encode(['walls-v1',...keys,''].join('\n'))
}

export function attachWallShades(tiles:Record<string,GeoTile>,data:Uint8Array){
  const keys=Object.keys(tiles).sort()
  const header=wallShadeHeader(keys)
  const stride=wallSize.full**2+wallSize.low**2
  if(data.length!==header.length+stride*keys.length || header.some((byte,i)=>data[i]!==byte)){
    throw Error('建筑阴影地块与路网不一致')
  }
  let start=header.length
  for(const key of keys){
    const split=start+wallSize.full**2
    const end=start+stride
    tiles[key].wallShade={full:data.subarray(start,split),low:data.subarray(split,end)}
    start=end
  }
}

interface Shadow {
  u:number
  v:number
  radius:number
  weight:number
  soft:boolean
  grass:boolean
}

// 一趟车与一次站外鸟瞰分别持有自己的地景材质，避免切线、预览时相互污染。
const grids=new WeakMap<Materials,Set<GroundShade>>()

/** 把越界的投影也画到相邻地块。林木可异步载入，地块先后顺序不影响接缝。 */
export class GroundShade {
  readonly texture:T.DataTexture
  readonly span:number
  private channels:number
  private pixels:Uint8Array
  private level:number
  private column:number
  private row:number
  private grid?:Set<GroundShade>
  private neighbors=new Set<GroundShade>()
  private overflow:Shadow[]=[]
  private dirty=true

  constructor(owner:Materials|null,key:string,low:boolean,plantCover=false,walls?:Uint8Array,roadside=false){
    const address=key.split('-').map(Number)
    this.level=address.length===3?address[0]:15
    this.column=address.at(-2)!
    this.row=address.at(-1)!
    // 站区的瓦片边长约为沿途地块的两倍。鸟瞰放大时保留小树和绿篱的接触阴影。
    const size=plantCover?(low?384:this.level===14?1024:768):(low?wallSize.low:wallSize.full)
    this.span=size-1
    // 重庆额外保留一层实际树根附近的草被，和阴影共用坐标、邻块溢出和纹理上传。
    this.channels=plantCover || roadside?2:1
    this.pixels=new Uint8Array(size*size*this.channels)
    if(walls){
      if(this.channels===1)this.pixels.set(walls)
      else for(let i=0;i<walls.length;i++)this.pixels[2*i]=walls[i]
    }
    this.texture=new T.DataTexture(this.pixels,size,size,this.channels===2?T.RGFormat:T.RedFormat)
    this.texture.magFilter=T.LinearFilter
    this.texture.minFilter=T.LinearMipmapLinearFilter
    this.texture.generateMipmaps=true
    if(owner)this.attach(owner)
  }

  /** 预备中的地块不能提前使相邻地面变暗。真正加载时才双向补齐越界投影。 */
  attach(owner:Materials){
    if(this.grid)throw new Error('地面阴影重复加入街区')
    this.grid=grids.get(owner)??new Set()
    grids.set(owner,this.grid)
    for(const other of this.grid){
      if(this.level!==other.level || Math.abs(this.column-other.column)>1 || Math.abs(this.row-other.row)>1)continue
      this.neighbors.add(other)
      other.neighbors.add(this)
      for(const shadow of other.overflow)this.receive(other,shadow)
      for(const shadow of this.overflow)other.receive(this,shadow)
    }
    this.grid.add(this)
  }

  /** 路缘接触阴影紧贴墙脚，缓坡的植被沿路向外渐淡。只影响土坡，公路本身另有材质。 */
  projectMargins(tile:GeoTile,edges:number[]){
    const {c}=tile
    const dx=c[2]-c[0],dz=c[3]-c[1],bx=c[4]-c[0],bz=c[5]-c[1]
    const factor=this.span/(dx*bz-dz*bx)
    const scale=this.span/Math.hypot(dx,dz)
    const radius=Math.max(1.46,4.3*scale)
    for(let i=0;i<edges.length;i+=4){
      const x=edges[i]-c[0],z=edges[i+1]-c[1]
      const du=edges[i+2]-edges[i],dv=edges[i+3]-edges[i+1]
      const count=Math.max(1,Math.ceil(Math.hypot(du,dv)*scale))
      const u=(x*bz-z*bx)*factor,v=(z*dx-x*dz)*factor
      const stepX=(du*bz-dv*bx)*factor/count,stepY=(dv*dx-du*dz)*factor/count
      for(let j=0;j<count;j++){
        const a=u+stepX*(j+.5),b=v+stepY*(j+.5)
        this.stain(a,b,1.28,110,true)
        this.stain(a,b,radius,142,true,true)
      }
    }
  }

  /** 以墙脚为起点向背光侧投影，烘焙程序和没有预计算数据的街区共用这一步。 */
  projectWalls(tile:GeoTile,underWater?:UnderWater){
    const projection=this.wallBatches(tile,underWater)
    while(!projection.next().done){ /* 首屏或离线建图直接完成。 */ }
  }

  *wallBatches(tile:GeoTile,underWater?:UnderWater){
    const {c}=tile
    const dx=c[2]-c[0],dz=c[3]-c[1],bx=c[4]-c[0],bz=c[5]-c[1]
    const factor=this.span/(dx*bz-dz*bx)
    const scale=this.span/Math.hypot(dx,dz)
    let batch=0
    for(const [index,[,height,...outline]] of buildingFootprints(tile,underWater)){
      if(++batch>3){
        batch=1
        yield
      }
      const hall=tile.crossingStation
      if(hall?.index===index){
        // 架空站厅仅沿实心柱脚投下接触阴影。站厅投影较软，临江一侧保持透空。
        const [x,z,yaw]=hall.axis
        const local=(side:number,at:number,radius:number,opacity:number)=>{
          const a=x+Math.cos(yaw)*side-Math.sin(yaw)*at-c[0]
          const b=z-Math.sin(yaw)*side-Math.cos(yaw)*at-c[1]
          this.stain((a*bz-b*bx)*factor,(b*dx-a*dz)*factor,Math.max(1.7,radius*scale),opacity,true)
        }
        for(const [at] of hall.columns){
          for(const side of [-4.6,8.35])local(side,at,3.8,255)
        }
        for(let at=10;at<=134;at+=3)local(1.42,at,12.6,122)
        continue
      }
      const reach=scale*Math.min(21,height*.59)
      const radius=Math.max(1.38,Math.min(4.5,1.42+height*.09)*scale)
      for(let i=0;i<outline.length;i+=2){
        const j=(i+2)%outline.length
        const x=outline[i]-c[0],z=outline[i+1]-c[1]
        const du=outline[j]-outline[i],dv=outline[j+1]-outline[i+1]
        const u=(x*bz-z*bx)*factor,v=(z*dx-x*dz)*factor
        const len=Math.max(1,Math.ceil(Math.hypot(du,dv)*scale))
        const stepX=(du*bz-dv*bx)*factor/len,stepY=(dv*dx-du*dz)*factor/len
        for(let k=0;k<=len;k++){
          const a=u+stepX*k,b=v+stepY*k
          this.stain(a,b,radius,242,true)
          for(let shift=.5;shift<reach;shift+=1.38){
            this.stain(a+shift*.82,b-shift*.61,1.72+shift*.082,194-55*shift/reach)
          }
        }
      }
    }
    // 台地外缘离原墙脚可有两米多。接触阴影沿实际外沿投下，不能仍留在台地下面。
    const edge=(x:number,z:number,xx:number,zz:number,radius:number,weight:number)=>{
      const count=Math.max(1,Math.ceil(Math.hypot(xx-x,zz-z)*scale*1.35))
      for(let i=0;i<=count;i++){
        const px=x-c[0]+(xx-x)*i/count,pz=z-c[1]+(zz-z)*i/count
        this.stain((px*bz-pz*bx)*factor,(pz*dx-px*dz)*factor,Math.max(1.2,radius*scale),weight,true)
      }
    }
    for(const [index,x,z,turn,half,reach] of tile.aprons??[]){
      if(tile.railBuildings?.includes(index))continue
      const cos=Math.cos(turn*.0001)*.01,sin=Math.sin(turn*.0001)*.01
      const frontX=x*.01+reach*sin,frontZ=z*.01+reach*cos
      const a=frontX-half*cos,b=frontZ+half*sin,u=frontX+half*cos,v=frontZ-half*sin
      edge(a,b,u,v,1.76,226)
      edge(a,b,a-reach*sin,b-reach*cos,1.36,171)
      edge(u,v,u-reach*sin,v-reach*cos,1.36,171)
    }
    for(const {rows} of tile.slopeWalls??[]){
      for(let i=1;i<rows.length;i++){
        const a=rows[i-1],b=rows[i]
        edge(a[1]*.01,a[3]*.01,b[1]*.01,b[3]*.01,1.37,182)
      }
    }
  }

  private paint(u:number,v:number,radius:number,weight:number,soft:boolean,grass:boolean){
    if(grass && this.channels<2)return
    const edge=this.span
    if(u+radius<0 || v+radius<0 || u-radius>edge || v-radius>edge)return
    const limit=radius*radius
    const top=Math.max(0,Math.ceil(v-radius)),bottom=Math.min(edge,Math.floor(v+radius))
    const left=Math.max(0,Math.ceil(u-radius)),right=Math.min(edge,Math.floor(u+radius))
    for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++){
      const d=((x-u)**2+(y-v)**2)/limit
      if(d>1)continue
      const k=(y*(edge+1)+x)*this.channels+Number(grass)
      const penumbra=soft?(1-d)**2:1-d*d
      const value=Math.round(weight*penumbra)
      if(value<=this.pixels[k])continue
      this.pixels[k]=value
      this.dirty=true
    }
  }

  private receive(source:GroundShade,shadow:Shadow){
    const scale=this.span/source.span
    const u=(shadow.u+(source.column-this.column)*source.span)*scale
    const v=(shadow.v+(source.row-this.row)*source.span)*scale
    this.paint(u,v,shadow.radius*scale,shadow.weight,shadow.soft,shadow.grass)
  }

  stain(u:number,v:number,radius:number,weight:number,soft=false,grass=false){
    this.paint(u,v,radius,weight,soft,grass)
    if(u>=radius && v>=radius && u+radius<=this.span && v+radius<=this.span)return
    const shadow={u,v,radius,weight,soft,grass}
    this.overflow.push(shadow)
    for(const other of this.neighbors)other.receive(this,shadow)
  }

  update(){
    // 一次建筑或植被批次只通知实际有变化的贴图，避免逐棵树上传。
    if(!this.grid)return
    for(const tile of this.grid){
      if(!tile.dirty)continue
      tile.texture.needsUpdate=true
      tile.dirty=false
    }
  }

  dispose(){
    this.grid?.delete(this)
    for(const other of this.neighbors)other.neighbors.delete(this)
    this.neighbors.clear()
    this.overflow.length=0
    this.texture.dispose()
  }
}

/** 把即将进入近景的楼影分帧准备。尚未完成就到达该街区时，从上次停下的楼栋继续。 */
export class WallShadeQueue {
  private jobs=new Map<string,{shade:GroundShade;work:Generator<void>;ready:boolean}>()
  private order?:readonly string[]
  private low=false
  private next=0

  constructor(private tiles:Record<string,GeoTile>,private city:boolean,private water?:UnderWater){}

  advance(keys:readonly string[],low:boolean,budget=1.6){
    const finish=performance.now()+budget
    if(this.order!==keys || this.low!==low){
      for(const [key,job] of this.jobs){
        if(this.low===low && keys.includes(key))continue
        job.shade.dispose()
        this.jobs.delete(key)
      }
      this.low=low
      this.order=keys
      this.next=0
    }
    while(this.next<keys.length && performance.now()<finish){
      const key=keys[this.next]
      let job=this.jobs.get(key)
      if(!job){
        const tile=this.tiles[key]
        const water=this.water
        const ground:UnderWater|undefined=tile.shore && water?(x,_y,z)=>water(x,-Infinity,z):water
        const shade=new GroundShade(null,key,low,this.city,undefined,true)
        job={shade,work:shade.wallBatches(tile,ground),ready:false}
        this.jobs.set(key,job)
      }
      if(!job.ready)job.ready=!!job.work.next().done
      if(job.ready)this.next++
    }
  }

  take(owner:Materials,key:string,low:boolean){
    const job=this.jobs.get(key)
    if(!job || this.low!==low)return
    this.jobs.delete(key)
    while(!job.ready)job.ready=!!job.work.next().done
    job.shade.attach(owner)
    return job.shade
  }

  dispose(){
    for(const {shade} of this.jobs.values())shade.dispose()
    this.jobs.clear()
  }
}
