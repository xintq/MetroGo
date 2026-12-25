import {strict as assert} from 'node:assert'
import {Euler,Matrix4,Vector3} from 'three'
import {fullTrip} from '../../src/game/network'
import {Train} from '../../src/game/train'
import {Track} from '../../src/world/track'
import {Materials} from '../../src/world/primitives'
import {laneSettings,roadPose} from '../../src/world/road-flow'
import {vehicleShape} from '../../src/world/vehicles'
import {dalianCrossings,shortBridgeView} from '../../src/world/short-bridges'
import type {Road} from '../../src/world/roads'

/** 把最高的公交车放在每条车道上，测试车顶、墙式墩和道路旁的跟车镜头。 */
export function measureHeadroom(roads:Road[]){
  const materials=new Materials()
  const bus=vehicleShape('bus',materials)
  bus.computeBoundingBox()
  const {min,max}=bus.boundingBox!
  const track=new Track(new Train('T01',fullTrip('dl13')))
  const result=[]
  const matrix=new Matrix4()
  const inverse=new Matrix4()
  const rotation=new Euler()
  const point=new Vector3()
  for(const span of dalianCrossings){
    const d=track.distanceAt(span.at)
    const axis=track.frame(d)
    const camera=shortBridgeView(track,d)!
    let minimum=Infinity
    let roadIndex=-1,center=0
    for(const [index,road] of roads.entries()){
      if(road.name!==span.road)continue
      const p=road.points
      for(let j=0;j<p.length;j+=5){
        const delta=Math.hypot(p[j]*.01-axis.x,p[j+2]*.01-axis.z)
        if(delta>=minimum)continue
        minimum=delta
        roadIndex=index
        center=p[j+3]*.01
      }
    }
    assert(minimum<4,span.road+' 没有与桥孔对齐')
    const road=roads[roadIndex]
    let samples=0
    let clearance=Infinity,wall=Infinity,cameraMargin=Infinity
    for(let i=0;i<road.lanes;i++){
      const {forward,offset}=laneSettings(roadIndex,road,i)
      const sign=forward?1:-1
      for(let delta=-45;delta<=45;delta+=.2){
        const pose=roadPose(road,center+delta,offset)
        const yaw=Math.atan2(pose.dx*sign,pose.dz*sign)
        rotation.set(sign*pose.pitch,yaw,0,'YXZ')
        matrix.makeRotationFromEuler(rotation).setPosition(pose.x,pose.y+.023,pose.z)
        // 车辆在坡道上有俯仰，直接把机位变换到车身局部坐标，求到包围盒的最近距离。
        point.copy(camera.position).applyMatrix4(inverse.copy(matrix).invert())
        cameraMargin=Math.min(cameraMargin,bus.boundingBox!.distanceToPoint(point))
        for(const x of [min.x,0,max.x]){
          for(let index=0;index<=22;index++){
            const z=min.z+(max.z-min.z)*index/22
            point.set(x,max.y,z).applyMatrix4(matrix)
            const a=point.x-axis.x,b=point.z-axis.z
            const lateral=a*Math.cos(axis.yaw)-b*Math.sin(axis.yaw)
            const along=-a*Math.sin(axis.yaw)-b*Math.cos(axis.yaw)
            if(Math.abs(lateral+2.25)>5.27)continue
            const at=track.chainage(d+along)
            // 普通轨道箱梁底距轨顶 1.81 米，再保留 5 厘米坡面余量。
            clearance=Math.min(clearance,track.frame(d+along).y-1.86-point.y)
            for(const support of [span.from,span.interiorWall,span.to]){
              if(support===undefined)continue
              wall=Math.min(wall,Math.abs(support-at)-(support===span.interiorWall?.75:.98))
            }
            samples++
          }
        }
      }
    }
    assert(samples>1000 && clearance>1.25,span.road+' 公交车顶太靠近梁底 '+clearance)
    assert(wall>.45,span.road+' 公交车过于靠近桥台或墙式墩 '+wall)
    assert(Number.isFinite(cameraMargin) && cameraMargin>.45,span.road+' 车身接近镜头 '+cameraMargin)
    result.push({name:span.road,samples,lanes:road.lanes,busHeight:+max.y.toFixed(3),
      roofMargin:+clearance.toFixed(3),wallMargin:+wall.toFixed(3),cameraMargin:+cameraMargin.toFixed(3)})
  }
  materials.dispose()
  return result
}
