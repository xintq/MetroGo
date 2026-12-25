import {cityCrowns} from '../../../src/world/chongqing-trees'
import {groundAt,type GeoTile} from '../../../src/world/street-projection'
import {gunzipSync} from 'node:zlib'
import {readFileSync} from 'node:fs'

/** 仅在离线阶段使用。每条线和每个车站都在自己的米制坐标系里计算。 */
export class SpatialGrid<T>{
  private cells=new Map<number,T[]>()
  constructor(private span=24){}
  insert(value:T,x:number,z:number,xx:number,zz:number,pad:number){
    const left=Math.floor((Math.min(x,xx)-pad)/this.span)
    const right=Math.floor((Math.max(x,xx)+pad)/this.span)
    const top=Math.floor((Math.min(z,zz)-pad)/this.span)
    const bottom=Math.floor((Math.max(z,zz)+pad)/this.span)
    for(let i=left;i<=right;i++)for(let j=top;j<=bottom;j++){
      const code=i*1_000_000+j
      const cell=this.cells.get(code)
      if(cell)cell.push(value)
      else this.cells.set(code,[value])
    }
  }
  at(x:number,z:number){
    return this.cells.get(Math.floor(x/this.span)*1_000_000+Math.floor(z/this.span))
  }
}

export interface Site {x:number;z:number}
export interface Root extends Site {h:number;type:number;y:number}

interface Strip extends Site{
  dx:number
  dz:number
  width:number
  inverse:number
  floor:number
  kind:'road'|'rail'|'pier'|'exit'|'view'
}

/** 在建筑退距内或轮廓内均返回 true。距离为零时用于判定 OSM 多边形外环和内环。 */
export function withinOutline(x:number,z:number,outline:number[],radius:number){
  let inside=false
  for(let i=0,j=outline.length-2;i<outline.length;j=i,i+=2){
    const a=outline[i],b=outline[i+1],u=outline[j]-a,v=outline[j+1]-b
    if((b>z)!==(outline[j+1]>z) && x<a+(z-b)*u/v)inside=!inside
    const t=Math.max(0,Math.min(1,((x-a)*u+(z-b)*v)/(u*u+v*v || 1)))
    if((x-a-t*u)**2+(z-b-t*v)**2<radius*radius)return true
  }
  return inside
}

// 顶点归一化的实际最大冠幅、随机展宽上限和风摆。另留 16 厘米给树根、边缘和量化误差。
export function crownRadius(type:number,h:number){
  return (cityCrowns[type].radius*1.07+.006)*h+.16
}

/** 桥墩和道路分别避让。仅在桥身下还有充分净空时允许矮灌丛。 */
export class Setbacks {
  private strips=new SpatialGrid<Strip>()
  private walls=new SpatialGrid<number[]>()
  private trees=new SpatialGrid<Root>(10)
  add(kind:Strip['kind'],a:Site,b:Site,width:number,floor=-Infinity){
    const dx=b.x-a.x,dz=b.z-a.z
    const row={x:a.x,z:a.z,dx,dz,width,inverse:1/(dx*dx+dz*dz||1),floor,kind}
    this.strips.insert(row,a.x,a.z,b.x,b.z,width+12)
  }
  wall(outline:number[]){
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity
    for(let i=0;i<outline.length;i+=2){
      left=Math.min(left,outline[i])
      right=Math.max(right,outline[i])
      top=Math.min(top,outline[i+1])
      bottom=Math.max(bottom,outline[i+1])
    }
    this.walls.insert(outline,left,top,right,bottom,12)
  }
  stripConflict(p:Root){
    const {x,z,y,h,type}=p
    const radius=crownRadius(type,h)
    for(const s of this.strips.at(x,z)??[]){
      if(y+h<s.floor)continue
      const t=Math.max(0,Math.min(1,((x-s.x)*s.dx+(z-s.z)*s.dz)*s.inverse))
      if((x-s.x-t*s.dx)**2+(z-s.z-t*s.dz)**2<(s.width+radius)**2)return s.kind
    }
  }
  conflicts(p:Root){
    const conflict=this.stripConflict(p)
    if(conflict)return conflict
    const radius=crownRadius(p.type,p.h)
    for(const house of this.walls.at(p.x,p.z)??[])if(withinOutline(p.x,p.z,house,radius+.31))return 'building'
  }
  keep(p:Root){
    this.trees.insert(p,p.x,p.z,p.x,p.z,9)
  }
  crowded(p:Root){
    const shrub=p.type===3
    for(const q of this.trees.at(p.x,p.z)??[]){
      const both=shrub && q.type===3
      const gap=both?Math.max(.83,(q.h+p.h)*.553)
        :shrub || q.type===3?1.38
        :Math.max(3.83,.695*(crownRadius(q.type,q.h)+crownRadius(p.type,p.h)))
      if((q.x-p.x)**2+(q.z-p.z)**2<gap*gap)return true
    }
    return false
  }
}

interface Parcel {key:string;tile:GeoTile}
const covers=new Map<string,Uint8Array>()

export class Terrain {
  private area=new SpatialGrid<Parcel>(220)
  constructor(tiles:Record<string,GeoTile>){
    for(const [key,tile] of Object.entries(tiles)){
      const c=tile.c
      const xs=[c[0],c[2],c[4],c[6]],zs=[c[1],c[3],c[5],c[7]]
      this.area.insert({key,tile},Math.min(...xs),Math.min(...zs),Math.max(...xs),Math.max(...zs),.001)
    }
  }
  ground(x:number,z:number){
    for(const entry of this.area.at(x,z)??[]){
      const y=groundAt(entry.tile,x,z)
      if(y!==undefined)return {parcel:entry,y}
    }
  }
  slope(x:number,y:number,z:number){
    const east=this.ground(x+4,z)?.y??y
    const west=this.ground(x-4,z)?.y??y
    const south=this.ground(x,z+4)?.y??y
    const north=this.ground(x,z-4)?.y??y
    return Math.hypot(east-west,south-north)/8
  }
  /** 4 米范围的坡度可能平均掉墙顶的折角。再看树根周围 65 厘米的局部落差。 */
  treeSupport(x:number,y:number,z:number){
    const east=this.ground(x+.65,z)?.y??y
    const west=this.ground(x-.65,z)?.y??y
    const south=this.ground(x,z+.65)?.y??y
    const north=this.ground(x,z-.65)?.y??y
    const drop=Math.max(Math.abs(east-y),Math.abs(west-y),Math.abs(south-y),Math.abs(north-y))
    return drop<1.17 && this.slope(x,y,z)<1.95
  }
  // 地类和三维地表共用一张 12 级权重图，R 为树冠，G 为植被，纹素中心约相隔 11 米。
  cover({key,tile}:Parcel,x:number,z:number){
    const [tx,ty]=key.split('-').slice(-2).map(Number)
    const factor=key.startsWith('14-')?4:8
    const parent=`${Math.floor(tx/factor)}-${Math.floor(ty/factor)}`
    let mask=covers.get(parent)
    if(!mask){
      mask=gunzipSync(readFileSync('public/api/cover/'+parent+'.gz'))
      if(mask.length!==768*768*2)throw Error('地类网格长度不符 '+parent)
      if(covers.size>=18)covers.delete(covers.keys().next().value!)
      covers.set(parent,mask)
    }
    const c=tile.c
    const a=c[2]-c[0],b=c[4]-c[0],d=c[3]-c[1],f=c[5]-c[1]
    const det=a*f-b*d
    const u=((x-c[0])*f-(z-c[1])*b)/det
    const v=((z-c[1])*a-(x-c[0])*d)/det
    const i=Math.max(0,Math.min(767,Math.floor((tx%factor+u)*768/factor)))
    const j=Math.max(0,Math.min(767,Math.floor((ty%factor+v)*768/factor)))
    const k=2*(j*768+i)
    return {trees:mask[k]/255,green:mask[k+1]/255}
  }
}
