import {BufferGeometry,Color,Float32BufferAttribute,Mesh,ShapeUtils,Vector2,type Group,type Material} from 'three'
import type {Batch} from './primitives'
import type {RoofCourt} from './roof-courts'

// 入口的位置和方向来自原图院墙。沿门内的净空铺出小区便道和通往首层的步道，
// 北院两楼之间较窄，南院绕开中间的树池。横向为沿墙距离，纵向为入园距离。
type PlanPoint=[number,number]
const northWalk:PlanPoint[]=[
  [-3.1,2.4],[-2.65,4.7],[-2.65,5.75],[-3.13,6.25],[-6.22,6.25],[-6.22,8.35],
  [-3.08,8.35],[-2.65,8.83],[-2.65,12.85],[-3.66,14.4],[-3.66,16.3],[-2.9,17.4],
  [2.9,17.4],[3.66,16.3],[3.66,14.4],[2.65,12.85],[2.65,8.83],[3.08,8.35],
  [5.08,8.35],[5.08,6.25],[3.13,6.25],[2.65,5.75],[2.65,4.7],[3.1,2.4],
]
const southWalk:PlanPoint[]=[
  [-3.15,2.4],[-3.15,5.72],[-4.5,6.96],[-8.26,6.96],[-9.65,8.25],[-9.65,10.8],
  [-7.58,10.77],[-7.58,9.72],[-7.08,9.21],[1.35,9.21],[2.21,10.05],[2.21,15.87],
  [3.62,17.26],[6.21,17.26],[6.19,15.18],[4.7,15.18],[4.27,14.76],[4.27,9.37],
  [3.15,7.23],[3.15,2.4],
]

/** 顶面分区一次三角化。没有盖在草地上的第二层路面，也没有门槛横穿车道。 */
export class CourtGates {
  private xyz:number[]=[]
  private colors:number[]=[]
  private indices:number[]=[]

  private surface(polygon:Vector2[],height:number,color:Color){
    const start=this.xyz.length/3
    for(const [a,b,c] of ShapeUtils.triangulateShape(polygon,[])){
      this.indices.push(start+c,start+b,start+a)
    }
    for(const point of polygon){
      this.xyz.push(point.x,height,point.y)
      this.colors.push(color.r,color.g,color.b)
    }
  }

  add(court:RoofCourt,ring:Vector2[],grass:Color,trim:Batch,low:boolean,night:boolean){
    const [x,z]=court.entrances[0]
    const index=ring.findIndex(p=>Math.hypot(p.x-x,p.y-z)<.004)
    if(index<0)throw new Error('庭院入口缺少外墙接点')
    const origin=ring[index]
    const left=ring[(index+ring.length-1)%ring.length],right=ring[(index+1)%ring.length]
    const along=right.clone().sub(left).normalize()
    const inside=ShapeUtils.isClockWise(ring)?-1:1
    const normal=new Vector2(-along.y*inside,along.x*inside)
    const place=([u,v]:PlanPoint)=>origin.clone().addScaledVector(along,u).addScaledVector(normal,v)
    const walk=court.way===1356081791?northWalk:southWalk
    const half=court.gateHalf??3.3
    const drive=[place([-half,0]),...walk.map(place),place([half,0])]
    this.surface([...ring.slice(0,index),...drive,...ring.slice(index+1)],court.top,grass)
    this.surface(drive,court.top,new Color(0xa6a49b))

    // 两边的门扇沿墙收拢。柱内净宽 7.16 米，转进南院的斜截面也能完整通过。
    const yaw=Math.atan2(inside*along.y,-inside*along.x)
    trim.at(x,court.top,z,yaw)
    const bronze=0x605e55
    const lamp=night?trim.m.flat:trim.m.lit
    for(const sign of [-1,1]){
      const u=sign*3.79
      trim.box(0xbeb9ac,u,2.355,-.61,.42,4.71,.56)
      trim.box(bronze,u,.19,-.61,.49,.38,.62)
      trim.box(0xffedc4,u,2.95,-.319,.148,1.63,.036,lamp)
      trim.box(0x465b56,u,1.14,-1.7,.122,1.94,1.58)
      trim.box(0x678682,u,2.15,-1.7,.16,.09,1.68)
      if(!low){
        for(let i=0;i<8;i++){
          trim.box(0x84775f,u,1.17,-1.03-i*.19,.16,1.8,.064)
        }
        trim.box(bronze,sign*3.46,.63,-.87,.22,1.26,.33)
        trim.box(0x66eea2,sign*3.46,1.18,-.694,.15,.057,.024,trim.m.flat)
      }
    }
    trim.box(0x4a615f,0,4.84,-.63,8.29,.35,1.84)
    trim.box(0xd8d1b3,0,5.043,-.63,8.36,.063,1.91)
    trim.box(0xfff0cc,0,4.645,-.36,5.73,.048,.12,lamp)
    trim.at()
  }

  finish(group:Group,material:Material){
    if(!this.indices.length)return
    const geometry=new BufferGeometry()
    geometry.setAttribute('position',new Float32BufferAttribute(this.xyz,3))
    geometry.setAttribute('color',new Float32BufferAttribute(this.colors,3))
    geometry.setIndex(this.indices)
    geometry.computeVertexNormals()
    const surface=new Mesh(geometry,material)
    surface.name='沁园入口与庭院铺面'
    surface.receiveShadow=true
    surface.castShadow=true
    group.add(surface)
  }
}
