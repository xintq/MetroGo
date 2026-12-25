#!/usr/bin/env bun
/** 用实际排班中每股车道出现的最长、最宽的车做独立验收。检查车头、车尾的外角
 * 和真实轴距上的接地点。与调坡、车型选择使用不同的查点代码和采样间距。 */
import {join,resolve} from 'node:path'
import {mkdir} from 'node:fs/promises'
import {BufferAttribute,BufferGeometry,Group,Mesh,MeshBasicMaterial} from 'three'
import {WheelContact} from '../../../src/world/road-contact'
import {NO_THROUGH_CAR,laneSettings,throughLanes,roadVehicles,vehiclePose} from '../../../src/world/road-flow'
import {frontAxle,rearAxle,vehicleMetrics} from '../../../src/world/vehicles'
import {pavementFaces} from './street-faces'
import {streetScene} from './rendered'

async function verify(id:string,plans:string,drawn:string){
  const source=join(process.env.METRO_DIR??'public/api','scenes')
  const {roads}=await streetScene(id,source,plans)
  const through=throughLanes(roads)
  const grid=new WheelContact()
  let tiles=0
  for(const {points,indices} of await pavementFaces(join(drawn,id+'.rendered'))){
    const geometry=new BufferGeometry()
    geometry.setAttribute('position',new BufferAttribute(points,3))
    geometry.setIndex(new BufferAttribute(indices,1))
    const mesh=new Mesh(geometry,new MeshBasicMaterial())
    mesh.name='沿线实景路网'
    grid.add(String(tiles++),new Group().add(mesh))
    geometry.dispose()
    mesh.material.dispose()
  }
  let lanes=0,poses=0,contacts=0,corners=0,unsupported=0,uncovered=0,turned=0,compact=0,limited=0,unused=0
  let clockError=0
  const samples:number[][]=[]
  let flowRoutes=0,flowJoins=0,activeJoins=0
  for(const [key,piece] of roads.entries()){
    const section=through.get(key)
    if(piece.street?.continuation){
      flowRoutes++
      flowJoins+=piece.street.continuation.length
      if(piece.departures?.some(lane=>lane.length))activeJoins+=piece.street.continuation.length
    }
    if(section && section.id!==key)continue
    const road=section?.road??piece
    if(road.retired || !road.departures?.length)continue
    const span=road.points.at(-2)!*.01
    for(const [lane,entries] of road.departures.entries()){
      const {forward,offset,reach,from,to,clock,limit}=laneSettings(key,road,lane)
      if(limit===NO_THROUGH_CAR){
        if(entries.length)throw Error(id+' 不可通行的车道仍有车辆')
        unused++
      }
      if(!entries.length)continue
      const kinds=[...new Set(entries.map(value=>roadVehicles[value&7]))]
      const longest=kinds.sort((a,b)=>vehicleMetrics[b][1]-vehicleMetrics[a][1])[0]
      const [width,length]=vehicleMetrics[longest]
      if(kinds.some(k=>vehicleMetrics[k][0]>width))throw Error('车型宽度未完全覆盖')
      const axles=longest==='bus'?[3.23,-3.38]:longest==='truck'?[2.924,-1.799,-2.832]:
        [length*frontAxle,length*rearAxle]
      const direction=forward?1:-1
      lanes++
      if(reach)turned++
      if(clock)limited++
      if(longest==='compact')compact++
      const edge=length*.5+.24
      const run=span-2*edge-from-to
      const steps=Math.ceil(run/.5)
      const problems=(m:number,wheel:boolean,x:number,z:number,y:number)=>{
        if(grid.height(x,z,y)!==undefined)return
        if(wheel)unsupported++
        else uncovered++
        if(samples.length<18)samples.push([key,lane,m,+wheel,x,y,z])
      }
      for(let j=0;j<=steps;j++){
        const m=edge+from+run*j/steps
        const {x,y,z,dx,dz,pitch}=vehiclePose(road,m,offset,reach)
        const grade=-Math.tan(pitch)
        poses++
        if(clock && j%20===0){
          const {seconds}=clock.at(m)
          const measure=clock.motion(seconds)
          clockError=Math.max(clockError,Math.abs(m-measure.meters))
        }
        for(const side of [-.5,.5]){
          const lateral=width*side
          const a=x-dz*lateral,b=z+dx*lateral
          for(const along of [-.5*length,.5*length]){
            problems(m,false,a+dx*along,b+dz*along,y+grade*along)
            corners++
          }
          for(const axle of axles){
            const along=direction*axle
            problems(m,true,x-.79*dz*lateral+dx*along,z+.79*dx*lateral+dz*along,y+grade*along)
            contacts++
          }
        }
      }
    }
  }
  return {id,tiles,lanes,poses,contacts,corners,unsupported,uncovered,turned,compact,limited,unused,
    flowRoutes,flowJoins,activeJoins,clockError,samples}
}

if(import.meta.main){
  const [plans,drawn,output]=process.argv.slice(2,5).map(file=>resolve(file))
  const selected=process.argv.slice(5)
  const routes=selected.length?selected:[...new Bun.Glob('*.gz').scanSync(plans)].map(f=>f.slice(0,-3)).sort()
  await mkdir(output,{recursive:true})
  let failures=0
  for(const id of routes){
    const result=await verify(id,plans,drawn)
    await Bun.write(join(output,id+'.json'),JSON.stringify(result))
    console.log(id,result.lanes,'条车道',result.poses,'个姿态',result.unsupported,'处车轮',result.uncovered,'处车身悬出')
    failures+=result.unsupported+result.uncovered+Number(result.clockError>1e-6)
  }
  if(failures)throw Error('车辆转弯或接地异常，请检查 '+output)
}
