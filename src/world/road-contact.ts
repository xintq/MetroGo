import type {Group,Mesh} from 'three'
import {frontAxle,rearAxle,type VehicleKind} from './vehicles'

interface LaneLayer {
  vertices:ArrayLike<number>
  faces:ArrayLike<number>
  triangles:number[]
}

const cell=(x:number,z:number)=>Math.floor(x/12)*1_000_000+Math.floor(z/12)

/** 使用已上传给显卡的铺装面。按街区同时装卸，同一平面位置可命中高架和桥下两幅道路。 */
export class WheelContact {
  private bins=new Map<number,Set<LaneLayer>>()
  private active=new Map<string,Map<number,LaneLayer>[]>()

  add(key:string,group:Group){
    this.remove(key)
    const tables:Map<number,LaneLayer>[]=[]
    for(const child of group.children){
      if(child.name!=='沿线实景路网')continue
      const geometry=(child as Mesh).geometry
      const vertices=geometry.getAttribute('position').array
      const faces=geometry.index?.array
      if(!faces)continue
      const table=new Map<number,LaneLayer>()
      tables.push(table)
      for(let j=0;j<faces.length;j+=3){
        const a=3*faces[j],b=3*faces[j+1],c=3*faces[j+2]
        const lowX=Math.floor(Math.min(vertices[a],vertices[b],vertices[c])/12)
        const highX=Math.floor(Math.max(vertices[a],vertices[b],vertices[c])/12)
        const lowZ=Math.floor(Math.min(vertices[a+2],vertices[b+2],vertices[c+2])/12)
        const highZ=Math.floor(Math.max(vertices[a+2],vertices[b+2],vertices[c+2])/12)
        for(let x=lowX;x<=highX;x++)for(let z=lowZ;z<=highZ;z++){
          const index=x*1_000_000+z
          let entry=table.get(index)
          if(!entry){
            entry={vertices,faces,triangles:[]}
            table.set(index,entry)
            if(!this.bins.has(index))this.bins.set(index,new Set())
            this.bins.get(index)!.add(entry)
          }
          entry.triangles.push(j)
        }
      }
    }
    this.active.set(key,tables)
  }

  remove(key:string){
    for(const table of this.active.get(key)??[]){
      for(const [index,entry] of table){
        const bin=this.bins.get(index)!
        bin.delete(entry)
        if(!bin.size)this.bins.delete(index)
      }
    }
    this.active.delete(key)
  }

  height(x:number,z:number,reference:number){
    const layers=this.bins.get(cell(x,z))
    if(!layers)return undefined
    let best=2.4,result:number|undefined
    for(const {vertices:v,faces,triangles} of layers){
      for(const i of triangles){
        const a=3*faces[i],b=3*faces[i+1],c=3*faces[i+2]
        const x1=v[b]-v[a],x2=v[c]-v[a],z1=v[b+2]-v[a+2],z2=v[c+2]-v[a+2]
        const dx=x-v[a],dz=z-v[a+2]
        const area=x1*z2-x2*z1
        if(Math.abs(area)<1.e-7)continue
        const u=(dx*z2-dz*x2)/area
        if(u<-.00001 || u>1.00001)continue
        const w=(dz*x1-dx*z1)/area
        if(w<-.00001 || u+w>1.00001)continue
        const level=v[a+1]+(v[b+1]-v[a+1])*u+(v[c+1]-v[a+1])*w
        const gap=Math.abs(level-reference)
        if(gap<best){
          result=level
          best=gap
        }
      }
    }
    return result
  }

  /** 用前后轴四个接地点拟合车身姿态。斜交时允许车身随横坡转动，轮轴不会跨层吸附。 */
  support(pose:{x:number;y:number;z:number;pitch:number;dx:number;dz:number},
          direction:number,kind:VehicleKind,width:number,length:number){
    const dx=pose.dx*direction,dz=pose.dz*direction
    const front=kind==='bus'?3.23:kind==='truck'?2.924:frontAxle*length
    const rear=kind==='bus'?-3.38:kind==='truck'?-2.832:rearAxle*length
    const track=width*.79
    const rise=-Math.tan(pose.pitch)*direction
    const half=track*.5
    const at=(along:number,right:number)=>{
      const x=pose.x+dx*along+dz*right,z=pose.z+dz*along-dx*right
      const expected=pose.y+rise*along
      return this.height(x,z,expected)??expected
    }
    const a=at(front,-half),b=at(front,half),c=at(rear,-half),d=at(rear,half)
    const nose=(a+b)*.5,tail=(c+d)*.5
    const pitch=-Math.atan2(nose-tail,front-rear)
    const frontSlope=(b-a)/track,rearSlope=(d-c)/track
    const roll=Math.atan((frontSlope+rearSlope)*.5)
    const twist=(frontSlope-rearSlope)*.5
    const height=tail+(nose-tail)*(-rear)/(front-rear)
    // 跟电车街相同，以前后两轴的横坡差调节左右悬挂，避免抬高整车让另两轮悬空。
    return {height,pitch,roll,twist}
  }
}
