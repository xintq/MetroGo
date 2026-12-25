import * as T from 'three'
import { type Materials, mix, PI, randomSeed, smooth } from './primitives'
import { FLOW_TICKS, laneSettings, vehiclePose, roadVehicles, throughLanes } from './road-flow'
import { trafficInstances, uploadCars, rollWheels, vehicleMetrics, type VehicleKind } from './vehicles'
import { WheelContact } from './road-contact'
import type { Road } from './roads'
import type { GeoTile } from './street-projection'

const tints=[
  0xe9ebed,0xeaf0f3,0xf6f5eb,0xe8ecf1,0x292f39,0x172130,0x637185,0x465269,
  0x929eab,0x9ea5ae,0xc0c7ca,0x1d4e78,0x466a89,0xb02c29,0x28625a,0xd1bb93,
]
const kinds=roadVehicles
const capacities={car:224,suv:132,van:76,truck:54,bus:32,compact:48}
const total=Object.values(capacities).reduce((a,b)=>a+b)
const rotation=new T.Euler(0,0,0,'YXZ')
const matrix=new T.Matrix4(),scale=new T.Vector3(),color=new T.Color()
const flatShadow=new T.Matrix4().makeRotationX(-PI*.5)

interface RoadPart {
  id:number
  road:Road
  from:number
  to:number
  flows:ReturnType<typeof laneSettings>[]
  left:number
  right:number
  bottom:number
  top:number
}

/** 只处理观察者附近的路段。索引跨地形块共享，进入下一块的车辆保持原速度和颜色。 */
function chunks(id:number,road:Road,start:number,end:number) {
  const list:RoadPart[]=[]
  const p=road.points
  const flows=road.departures!.map((_,lane)=>laneSettings(id,road,lane))
  for(let i=start;i<end;i+=29) {
    const stop=Math.min(end,i+29)
    let left=Infinity,right=-Infinity,bottom=-Infinity,top=Infinity
    for(let k=i*5;k<=stop*5;k+=5) {
      left=Math.min(left,p[k])
      right=Math.max(right,p[k])
      top=Math.min(top,p[k+2])
      bottom=Math.max(bottom,p[k+2])
    }
    list.push({id,road,flows,from:i,to:stop,left:left*.01,right:right*.01,bottom:bottom*.01,top:top*.01})
  }
  return list
}

export class Traffic {
  group=new T.Group()
  private models={} as Record<VehicleKind,T.InstancedMesh>
  private shade:T.InstancedMesh
  private lastTrafficTime=0
  private wheelContact=new WheelContact()
  private readonly fade:boolean
  private visible=new Map<string,RoadPart[]>()
  private through:ReturnType<typeof throughLanes>
  constructor(materials:Materials,night:boolean,private roads:Road[],private streetLanes?:Record<number,number[]>) {
    this.through=throughLanes(roads)
    const surveyed=roads.some(road=>!!road.street)
    this.fade=!!streetLanes || surveyed
    for(const kind of kinds) {
      const mesh=trafficInstances(materials,night,capacities[kind],this.fade,kind)
      if(surveyed)mesh.material.userData.surveyedStreet='lane'
      mesh.name='交通 · '+kind
      mesh.frustumCulled=false
      mesh.setColorAt(0,new T.Color(0xffffff))
      mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
      mesh.instanceColor!.setUsage(T.DynamicDrawUsage)
      mesh.count=0
      this.models[kind]=mesh
      this.group.add(mesh)
    }
    this.shade=trafficInstances(materials,night,total,this.fade)
    if(surveyed && !Array.isArray(this.shade.material))this.shade.material.userData.surveyedStreet='lane'
    this.shade.frustumCulled=false
    this.shade.count=0
    this.shade.instanceMatrix.setUsage(T.DynamicDrawUsage)
    this.group.add(this.shade)
  }

  enable(key:string,tile:GeoTile,block?:T.Group) {
    if(block)this.wheelContact.add(key,block)
    const parts:RoadPart[]=[]
    for(const [id,from,to] of tile.ways??[]) {
      const section=this.through.get(id)
      const road=section?.road??this.roads[id]
      if(road.retired || !road.departures?.length)continue
      const shift=section?.shift??0
      parts.push(...chunks(section?.id??id,road,from+shift,to+shift))
    }
    this.visible.set(key,parts)
  }
  disable(key:string) {
    this.wheelContact.remove(key)
    this.visible.delete(key)
  }

  private cars(part:RoadPart,x:number,z:number,radius:number,elapsed:number) {
    const {road,id}=part
    const p=road.points
    const start=p[part.from*5+3]*.01
    const end=p[part.to*5+3]*.01
    const length=p[p.length-2]*.01
    for(let lane=0;lane<road.lanes;lane++){
      if(this.streetLanes?.[id]?.includes(lane))continue
      const {forward,offset,speed,reach,clock,from,to}=part.flows[lane]
      const direction=forward?1:-1
      const period=FLOW_TICKS*.1
      const begin=clock?clock.at(start).seconds:start/speed
      const finish=clock?clock.at(end).seconds:end/speed
      const duration=clock?.duration??length/speed
      for(const entry of road.departures![lane]){
        const epoch=(entry>>3)*.1
        const base=(forward?0:duration)+(elapsed-epoch)*direction
        const cycle=Math.ceil((begin-base)/period)
        const at=base+period*cycle
        if(at<begin || at>=finish)continue
        const motion=clock?.motion(at,forward)
        const s=motion?.meters??speed*at
        const type=roadVehicles[entry&7]
        const [wide,long]=vehicleMetrics[type]
        const edge=Math.min(s-from,length-to-s)-long*.5-.24
        if(edge<0)continue
        const local=vehiclePose(road,s,offset,reach,part.from,part.to)
        const cx=local.x,cz=local.z
        const distanceSquared=(cx-x)**2+(cz-z)**2
        if(distanceSquared>radius*radius)continue
        const model=this.models[type]
        if(model.count>=capacities[type])continue
        if(this.fade){
          const presence=smooth((radius-Math.sqrt(distanceSquared))/40)*smooth(edge/13)
          model.geometry.getAttribute('visibility').setX(model.count,presence)
          this.shade.geometry.getAttribute('visibility').setX(this.shade.count,presence)
        }
        const rand=randomSeed(Math.imul(id+17,114673)+Math.imul(cycle,768531)+entry*56891+lane*23872)
        const shade=type==='bus'?[0x38a7b0,0x1472a8,0x68a463,0xfcf5ed][Math.floor(rand()*4)]:
          type==='truck'?[0x227ab7,0xb54635,0xd5dfe6][Math.floor(rand()*3)]:tints[Math.floor(rand()*tints.length)]
        const yaw=Math.atan2(local.dx*direction,local.dz*direction)
        let height=local.y,pitch=direction*local.pitch,roll=0,twist=0,lift=.023
        if(road.street && distanceSquared>175*175){
          // 远处仍以实际铺装为准，防止支路中线与斜交铺装有高差时车身漂浮。
          height=this.wheelContact.height(cx,cz,local.y)??local.y
        }
        if(road.street && distanceSquared<225*225){
          const ground=this.wheelContact.support(local,direction,type,wide,long)
          // 四轮接地与远景中线共用五十米过渡带，镜头跨过精细范围时车身不会跳动。
          const weight=smooth((225-Math.sqrt(distanceSquared))/50)
          height=mix(height,ground.height,weight)
          pitch=mix(pitch,ground.pitch,weight)
          roll=ground.roll*weight
          twist=ground.twist*weight
          lift=mix(lift,.003,weight)
        }
        rotation.set(pitch,yaw,roll,'YXZ')
        matrix.makeRotationFromEuler(rotation).setPosition(cx,height+lift,cz)
        model.setMatrixAt(model.count,matrix)
        model.setColorAt(model.count,color.setHex(shade))
        rollWheels(model,type,s*direction,(motion?.speed??speed)*(elapsed-this.lastTrafficTime),motion?.brake??0,twist)
        model.count++
        matrix.multiply(flatShadow).scale(scale.set(wide*1.49,long*1.17,1)).setPosition(cx,height+.036,cz)
        this.shade.setMatrixAt(this.shade.count++,matrix)
      }
    }
  }

  update(x:number,z:number,low:boolean,elapsed:number) {
    for(const kind of kinds)this.models[kind].count=0
    this.shade.count=0
    const radius=low?172:380
    for(const list of this.visible.values())for(const part of list) {
      if(x+radius<part.left || x-radius>part.right || z+radius<part.top || z-radius>part.bottom)continue
      this.cars(part,x,z,radius,elapsed)
    }
    for(const kind of kinds)uploadCars(this.models[kind])
    uploadCars(this.shade)
    this.lastTrafficTime=elapsed
  }

  dispose() {
    for(const key of this.visible.keys())this.disable(key)
    this.visible.clear()
    this.shade.dispose()
    for(const kind of kinds)this.models[kind].dispose()
    this.group.removeFromParent()
  }
}
