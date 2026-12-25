import * as T from 'three'
import { type Batch, type Materials, PI } from './primitives'
import { CAR_LENGTH } from './track'
import type { Line } from '../game/network'
import { carLength,floorHeight } from './vehicle-layout'

const end=CAR_LENGTH*.5
const entrance=end-.451
const halfOpening=.835

/** 车端两边立柱、转角包板、照明和脚下防滑条。中间保留贯通开口。 */
export function vestibule(b:Batch,sign:number){
  const m=b.m
  const z=sign*entrance
  const lining=0xe1e7e5
  const darkTrim=0x465964
  b.box(lining,0,3.194,z,2.699,.226,.103)
  b.box(0x9ca9ad,0,3.088,z-sign*.065,1.8,.025,.048,m.metal)
  b.box(0xfaffff,0,3.132,z-sign*.069,.952,.043,.033,m.flat)
  b.box(0x8c999d,0,1.114,z,1.734,.026,.173,m.metal)
  for(const s of [-1,1]){
    b.box(lining,s*1.092,2.112,z,.521,1.982,.105)
    b.box(0x677a80,s*1.095,1.205,z-sign*.049,.514,.186,.021,m.metal)
    b.box(darkTrim,s*.846,2.095,z-sign*.048,.063,1.976,.054,m.metal)
    b.box(0xb7c7cf,s*.837,2.095,z-sign*.076,.021,1.975,.027,m.metal)
    b.box(0xb9c4c7,s*1.338,2.125,z+sign*.17,.068,2.137,.31,m.metal)
    b.pole(0xe4eeee,s*.945,2.095,z-sign*.16,.039,1.65,m.metal)
    for(const k of [-1,1]) {
      b.pole(0x91a5a9,s*.945,2.095+k*.806,z-sign*.111,.05,.135,m.metal,PI/2)
      b.box(0x40525e,s*1.151,2.13+k*.816,z-sign*.058,.135,.023,.024,m.metal)
    }
    b.box(0x576a75,s*1.118,2.1,z-sign*.057,.007,1.549,.012)
    b.box(0x40545b,s*1.163,2.16,z-sign*.064,.019,.112,.014)
  }
  b.box(0xfcda6a,0,1.13,z-sign*.043,1.66,.006,.02,m.flat)
}

/** 用各节车厢的局部坐标计算折棚两端。弯道、坡道上的连接段跟着两个车体弯折。 */
export class Gangway {
  readonly mesh:T.Mesh
  private readonly position:T.BufferAttribute
  private start=new T.Vector3()
  private finish=new T.Vector3()
  private lastDistance=Number.NaN
  private readonly rows=16

  private edge:number
  private bottom:number
  private top:number
  private half:number

  constructor(m:Materials,line:Line) {
    this.edge=line.kind==='tram'?carLength(line)*.5-.374:entrance
    this.bottom=floorHeight(line)
    this.top=line.kind==='tram'?2.754:3.085
    this.half=line.kind==='tram'?1.136:halfOpening
    const geometry=new T.BufferGeometry()
    const vertices=(this.rows+1)*4
    this.position=new T.BufferAttribute(new Float32Array(vertices*3),3).setUsage(T.DynamicDrawUsage)
    const colors=new T.BufferAttribute(new Float32Array(vertices*3),3)
    const indices:number[]=[]
    for(let i=0;i<=this.rows;i++) {
      const ridge=i%2===0
      const color=new T.Color(ridge?0x9daeb4:0x667882)
      for(let j=0;j<4;j++) {
        const a=i*4+j
        colors.setXYZ(a,color.r,color.g,color.b)
        if(i===this.rows || j===3)continue
        indices.push(a,a+1,a+4,a+4,a+1,a+5)
      }
    }
    geometry.setAttribute('position',this.position)
    geometry.setAttribute('color',colors)
    geometry.setIndex(indices)
    const treads=new T.BufferGeometry()
    const corners=new T.BufferAttribute(new Float32Array(12),3).setUsage(T.DynamicDrawUsage)
    treads.setAttribute('position',corners)
    treads.setIndex([0,2,1,1,2,3])
    if(!m.textures.has('bellows')){
      m.textures.set('bellows',new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide}))
      m.textures.set('walkway',new T.MeshBasicMaterial({color:0x566e78,side:T.DoubleSide}))
    }
    m.extra.push(geometry,treads)
    this.mesh=new T.Mesh(geometry,m.textures.get('bellows'))
    const deck=new T.Mesh(treads,m.textures.get('walkway'))
    this.mesh.name='车厢折棚'
    deck.name='铰接踏板'
    this.mesh.add(deck)
    this.mesh.frustumCulled=deck.frustumCulled=false
  }

  update(first:T.Group,next:T.Group,distance:number) {
    if(distance===this.lastDistance)return
    this.lastDistance=distance
    first.updateMatrix()
    next.updateMatrix()
    const deck=this.mesh.children[0] as T.Mesh
    const points=deck.geometry.getAttribute('position') as T.BufferAttribute
    const from=this.start,to=this.finish
    for(let i=0;i<=this.rows;i++) {
      const u=i/this.rows
      const extension=i%2===0?0:.026
      for(let j=0;j<4;j++) {
        const bottom=j===0||j===3
        const x=(j<2?-1:1)*(this.half+extension)
        const y=bottom?this.bottom-.014:this.top+extension
        const reach=this.edge-.009
        from.set(x,y,reach).applyMatrix4(first.matrix)
        to.set(x,y,-reach).applyMatrix4(next.matrix)
        if(i===0 && bottom){
          const side=j===0?0:1
          points.setXYZ(side,from.x,from.y+.019,from.z)
          points.setXYZ(side+2,to.x,to.y+.019,to.z)
        }
        from.lerp(to,u)
        this.position.setXYZ(i*4+j,from.x,from.y,from.z)
      }
    }
    this.position.needsUpdate=points.needsUpdate=true
  }
}
