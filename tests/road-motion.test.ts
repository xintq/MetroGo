import {describe,expect,test} from 'bun:test'
import {BufferGeometry,Float32BufferAttribute,Group,Mesh,MeshBasicMaterial} from 'three'
import {RoadClock,roadPose,vehiclePose} from '../src/world/road-flow'
import {WheelContact} from '../src/world/road-contact'
import type {Road} from '../src/world/roads'
import {frontAxle,rearAxle,vehicleMetrics} from '../src/world/vehicles'

describe('弯道通行和车轮支撑',()=>{
  test('速度表在控制点两侧连续，调度时刻和绘制位置互为逆运算',()=>{
    const clock=new RoadClock([0,1400,3000,1400,7700,500,10400,500,16000,1300])
    let previous=-Infinity
    for(let i=0;i<=3200;i++){
      const meters=i*.05
      const {seconds,speed}=clock.at(meters)
      expect(seconds).toBeGreaterThan(previous)
      previous=seconds
      const motion=clock.motion(seconds)
      expect(motion.meters).toBeCloseTo(meters,9)
      expect(motion.speed).toBeCloseTo(speed,9)
    }
    expect(previous).toBeCloseTo(clock.duration,10)
    expect(clock.slowest).toBe(5)
    expect(clock.motion(clock.at(59).seconds).brake).toBe(1)
    expect(clock.motion(clock.at(59).seconds,false).brake).toBe(0)
    expect(clock.motion(clock.at(125).seconds,false).brake).toBe(1)
    expect(()=>new RoadClock([0,200,0,350])).toThrow()
  })

  test('转向弦可以跨越分块边界，车身向弯道内侧过渡，始末端不离开道路',()=>{
    const road:Road={
      name:'弯道',ref:'',rank:2,lanes:1,one:true,bridge:false,dirt:false,speed:30,width:4,
      points:[0,0,0,0,0,1000,90,0,1000,0,1600,180,800,2000,0,1600,270,1800,3000,0],
    }
    const before=vehiclePose(road,9.9999,0,2,0,1)
    const after=vehiclePose(road,10.0001,0,2,1,2)
    expect(Math.hypot(before.x-after.x,before.z-after.z)).toBeLessThan(.0003)
    expect(Math.hypot(before.dx-after.dx,before.dz-after.dz)).toBeLessThan(.0003)
    const corner=vehiclePose(road,10,0,2)
    expect(corner.x).toBeCloseTo(9.6,6)
    expect(corner.z).toBeCloseTo(.8,6)
    for(const meter of [0,30])expect(vehiclePose(road,meter,0,2)).toEqual(roadPose(road,meter,0))
  })

  test('两轴上的相反横坡分别由悬挂吸收，车身中心不会因单角抬高而漂浮',()=>{
    const contact=new WheelContact()
    const vertices=[-4,-1,1,4].flatMap(z=>[-3,3].flatMap(x=>[x,8+x*Math.sign(z)*.042,z]))
    const shape=new BufferGeometry()
    shape.setAttribute('position',new Float32BufferAttribute(vertices,3))
    shape.setIndex([0,2,1,2,3,1,2,4,3,4,5,3,4,6,5,6,7,5])
    const mesh=new Mesh(shape,new MeshBasicMaterial())
    mesh.name='沿线实景路网'
    contact.add('turn',new Group().add(mesh))
    const [width,length]=vehicleMetrics.car
    for(const direction of [1,-1]){
      const chassis=contact.support({x:0,y:8,z:0,pitch:0,dx:0,dz:1},direction,'car',width,length)
      expect(chassis.height).toBeCloseTo(8,5)
      expect(chassis.roll).toBeCloseTo(0,5)
      for(const axle of [frontAxle,rearAxle])for(const side of [-1,1]){
        const x=side*width*.395
        const base=contact.height(direction*x,direction*length*axle,8)
        expect(chassis.height+x*Math.sign(axle)*chassis.twist).toBeCloseTo(base!,5)
      }
    }
    contact.remove('turn')
    shape.dispose()
    mesh.material.dispose()
  })
})
