#!/usr/bin/env bun
/** 逐车道量取前后悬扫过的铺装。直线保留原轨迹，窄弯逐个试算车身方向和车型。
 * 只在更新地图时执行。运行时每辆车最多多查一个前后断面。 */
import {join,resolve} from 'node:path'
import {gzipSync,gunzipSync} from 'node:zlib'
import {mkdir} from 'node:fs/promises'
import {COMPACT_ONLY,NO_THROUGH_CAR,joinedRoad,laneSettings,roadVehicles,throughLanes,vehiclePose} from '../../../src/world/road-flow'
import {vehicleMetrics} from '../../../src/world/vehicles'
import type {Road} from '../../../src/world/roads'
import {installFlowRoutes,type StreetPlan} from '../../../src/world/road-plan'
import {flowRoutes} from './flow-routes'
import {streetScene} from './rendered'
import {pavementFaces} from './street-faces'

const cell=6
const stride=9
/** 全图静态索引。预先求重心坐标系的逆变换，百万次查点时不再重复读三组顶点。 */
class Surface {
  private bins=new Map<number,number[]>()
  private planes:Float64Array
  constructor(surfaces:Awaited<ReturnType<typeof pavementFaces>>){
    const count=surfaces.reduce((n,mesh)=>n+mesh.indices.length/3,0)
    const plane=this.planes=new Float64Array(count*stride)
    let offset=0
    for(const {points:p,indices} of surfaces){
      for(let i=0;i<indices.length;i+=3){
        const a=3*indices[i],b=3*indices[i+1],c=3*indices[i+2]
        const u=p[b]-p[a],v=p[b+2]-p[a+2],x=p[c]-p[a],z=p[c+2]-p[a+2]
        const area=u*z-x*v
        if(Math.abs(area)<1e-7)continue
        const firstX=Math.floor(Math.min(p[a],p[b],p[c])/cell)
        const firstZ=Math.floor(Math.min(p[a+2],p[b+2],p[c+2])/cell)
        const lastX=Math.floor(Math.max(p[a],p[b],p[c])/cell)
        const lastZ=Math.floor(Math.max(p[a+2],p[b+2],p[c+2])/cell)
        for(let j=firstX;j<=lastX;j++)for(let k=firstZ;k<=lastZ;k++){
          const key=j*100000+k
          const row=this.bins.get(key)
          if(row)row.push(offset)
          else this.bins.set(key,[offset])
        }
        plane[offset]=p[a]
        plane[offset+1]=p[a+2]
        plane[offset+2]=z/area
        plane[offset+3]=-x/area
        plane[offset+4]=-v/area
        plane[offset+5]=u/area
        plane[offset+6]=p[a+1]
        plane[offset+7]=p[b+1]-p[a+1]
        plane[offset+8]=p[c+1]-p[a+1]
        offset+=stride
      }
    }
  }

  supports(x:number,z:number,y:number){
    const row=this.bins.get(Math.floor(x/cell)*100000+Math.floor(z/cell))
    if(!row)return false
    const p=this.planes
    for(const i of row){
      const dx=x-p[i],dz=z-p[i+1]
      const a=dx*p[i+2]+dz*p[i+3]
      if(a<-.00001 || a>1.00001)continue
      const b=dx*p[i+4]+dz*p[i+5]
      if(b<-.00001 || a+b>1.00001)continue
      if(Math.abs(p[i+6]+a*p[i+7]+b*p[i+8]-y)<2.35)return true
    }
    return false
  }
}

function fits(surface:Surface,road:Road,offset:number,reach:number,limit:number,margin:number,from:number,to:number){
  const [width,length]=vehicleMetrics[limit<0?'compact':roadVehicles[limit]]
  const span=road.points.at(-2)!*.01
  const gap=limit<0?length*.5+.24:vehicleMetrics.car[1]*.5+.24
  const used=span-2*gap-from-to
  const steps=Math.ceil(used/.55)
  const half=width*.5+margin
  function supported(at:number,{x,y,z,dx,dz}:ReturnType<typeof vehiclePose>,sharp:boolean){
    // 短车比长车更早出现在起点。前后的可见边界分别按车辆出现位置收短。
    const nose=Math.min(length*.5+.075,at-.15,span-at-.15)
    // 发卡弯两股路面之间可能只有很窄的隔离带。车头和车尾各在一股路面上
    // 不代表弦中间也在路上，必须同时约束中心线和两条内轮迹。
    if(reach || sharp){
      const tire=width*.5*.79
      if(!surface.supports(x,z,y) ||
        !surface.supports(x+dz*tire,z-dx*tire,y) ||
        !surface.supports(x-dz*tire,z+dx*tire,y))return false
    }
    for(const side of [-half,half]){
      const east=x-dz*side,south=z+dx*side
      if(!surface.supports(east,south,y))return false
      if(!surface.supports(east+dx*nose,south+dz*nose,y))return false
      if(!surface.supports(east-dx*nose,south-dz*nose,y))return false
      // 直角路口的内角可能恰好落在车身和探测余量之间。再测真实车宽的前后悬。
      if(sharp){
        const outer=width*.5*Math.sign(side)
        const a=x-dz*outer,b=z+dx*outer
        const end=Math.min(nose,length*.5)
        if(!surface.supports(a+dx*end,b+dz*end,y))return false
        if(!surface.supports(a-dx*end,b-dz*end,y))return false
      }
    }
    return true
  }
  let previous=vehiclePose(road,from+gap,offset,reach)
  if(!supported(from+gap,previous,true))return false
  for(let i=1;i<=steps;i++){
    const at=from+gap+used*i/steps
    const pose=vehiclePose(road,at,offset,reach)
    const alignment=pose.dx*previous.dx+pose.dz*previous.dz
    if(alignment<.91)return false
    const sharp=alignment<.9994
    if(!supported(at,pose,sharp))return false
    if(sharp){
      for(let j=1;j<10;j++){
        const position=at-used/steps*j*.1
        if(!supported(position,vehiclePose(road,position,offset,reach),true))return false
      }
    }
    previous=pose
  }
  return true
}

function fitLane(surface:Surface,road:Road,id:number,lane:number):[number,number,number,number]{
  const {offset,forward}=laneSettings(id,road,lane)
  const outer=forward?lane===road.lanes-1:lane===0
  const large=outer && road.rank>=2 && road.points.at(-2)!>=12500
  for(const limit of large?[4,3,2,0,COMPACT_ONLY]:[2,0,COMPACT_ONLY]){
    const length=vehicleMetrics[limit<0?'compact':roadVehicles[limit]][1]
    // 车前悬绕弯会扫到弯道外侧。沿前后两点的弦行驶，可在内轮差与外侧余量之间取舍。
    const margin=limit>=3?.165:limit===-1?.046:.074
    const turns=[0,.33,.29,.39,.245]
    if(limit<=2)turns.push(.48,.57,.72)
    if(limit===COMPACT_ONLY)turns.push(.83,.95,1.08,1.19)
    for(const factor of turns){
      const reach=Math.round(length*factor*100)
      if(!fits(surface,road,offset,reach*.01,limit,margin,0,0))continue
      return [reach,limit===2 && !large?4:limit,0,0]
    }
  }
  // 原道路的斜接端线会切过角部。仅缩短露出处，弯中仍要求完整通过。
  for(const [from,to] of [[2,0],[0,2],[2,2],[4,0],[0,4],[4,4]]){
    for(const reach of [0,1.1,1.68,2.4,3.2]){
      if(fits(surface,road,offset,reach,COMPACT_ONLY,.046,from,to)){
        return [Math.round(reach*100),COMPACT_ONLY,from*100,to*100]
      }
    }
  }
  // 仍无法容纳短车的临时接道只保留实际铺装。不得让车辆行驶到半途才突然消失。
  return [0,NO_THROUGH_CAR,0,0]
}

/** 转向较急时提前减速。沿实际车身方向求偏转率，按行驶方向分别向前、向后传递加减速限值。 */
function speedProfile(road:Road,id:number,lane:number,reach:number){
  const {offset,speed,forward}=laneSettings(id,road,lane)
  const length=road.points.at(-2)!*.01
  const steps=Math.ceil(length/1.5)
  const ds=length/steps
  const speeds=new Float64Array(steps+1).fill(speed)
  let prior=vehiclePose(road,0,offset,reach)
  let slow=false
  for(let i=1;i<=steps;i++){
    const point=vehiclePose(road,ds*i,offset,reach)
    const turn=Math.hypot(prior.dx-point.dx,prior.dz-point.dz)
    const distance=Math.hypot(point.x-prior.x,point.z-prior.z)
    // 路口内外轮径不同。限制横向加速度，同时避免极短的掉头段瞬间调转车身。
    if(turn*distance*speed*speed>2.65*ds*ds){
      const safe=Math.max(1.7,Math.min(ds*Math.sqrt(1.78/(turn*distance)),.84*ds/turn))
      speeds[i-1]=Math.min(speeds[i-1],safe)
      speeds[i]=Math.min(speeds[i],safe)
      slow ||= safe<speed
    }
    prior=point
  }
  if(!slow)return
  for(const sign of [-1,1]){
    const acceleration=forward===(sign===1)?1.28:1.88
    for(let i=sign>0?1:steps-1;i>=0 && i<=steps;i+=sign){
      const previous=speeds[i-sign]
      speeds[i]=Math.min(speeds[i],Math.sqrt(previous*previous+2*acceleration*ds))
    }
  }
  const profile:number[]=[]
  for(let i=0;i<=steps;i++){
    // 匀加减速段只需首尾两点，中段由 v² 随里程线性插值得出。
    if(i>0 && i<steps && Math.abs(2*speeds[i]**2-speeds[i+1]**2-speeds[i-1]**2)<1e-6)continue
    profile.push(Math.round(i*ds*100),Math.round(speeds[i]*100))
  }
  return profile
}

/** 一处急弯不能导致数公里的相邻公路都停发。按原图接缝分开试算，保留可贯通的部分。 */
function usableRoutes(id:string,roads:Road[],surface:Surface){
  const routes:number[][]=[]
  const guides=new Map<number,ReturnType<typeof fitLane>[]>()
  function inspect(route:number[]){
    if(route.length<2)return
    const key=route[0]
    const road=joinedRoad(roads,key,route.slice(1))
    if(road.points.at(-2)!<4900)return
    const profile=Array.from({length:road.lanes},(_,lane)=>fitLane(surface,road,key,lane))
    if(profile.some(([,limit])=>limit===NO_THROUGH_CAR)){
      const middle=Math.floor(route.length/2)
      inspect(route.slice(0,middle))
      inspect(route.slice(middle))
    }else{
      routes.push(route)
      guides.set(key,profile)
    }
  }
  for(const route of flowRoutes(id,roads))inspect(route)
  return {routes,guides}
}

async function adjust(id:string,plans:string,drawn:string,output:string){
  const source=join(process.env.METRO_DIR??'public/api','scenes')
  const {roads}=await streetScene(id,source,plans)
  const surface=new Surface(await pavementFaces(join(drawn,id+'.rendered')))
  const plan=JSON.parse(gunzipSync(await Bun.file(join(plans,id+'.gz')).bytes()).toString()) as StreetPlan
  // 先接通同向道路，再按整条路线的前后悬、轮迹和实际车速选择车型。复验时沿用原路线。
  let precomputed:ReturnType<typeof usableRoutes>|undefined
  if(!plan.flowRoutes){
    precomputed=usableRoutes(id,roads,surface)
    plan.flowRoutes=precomputed.routes
    installFlowRoutes(roads,plan.flowRoutes)
  }
  const through=throughLanes(roads)
  plan.guides=[]
  plan.speeds=[]
  let total=0,turned=0,compact=0,unused=0
  for(const [key,piece] of roads.entries()){
    const section=through.get(key)
    if(section && section.id!==key)continue
    const road=section?.road??piece
    if(road.retired || road.street?.closedSpur || road.dirt || road.rank===0 || road.points.at(-2)!<4900)continue
    for(let lane=0;lane<road.lanes;lane++){
      const [reach,limit,from,to]=precomputed?.guides.get(key)?.[lane]??fitLane(surface,road,key,lane)
      total++
      if(limit===NO_THROUGH_CAR)unused++
      if(limit===COMPACT_ONLY)compact++
      if(reach)turned++
      if(reach || limit!==4)plan.guides.push([key,lane,reach,limit,from,to])
      if(limit===NO_THROUGH_CAR)continue
      const profile=speedProfile(road,key,lane,reach*.01)
      if(profile)plan.speeds.push([key,lane,profile])
    }
  }
  await Bun.write(join(output,id+'.gz'),gzipSync(JSON.stringify(plan)))
  const links=plan.flowRoutes.reduce((sum,route)=>sum+route.length-1,0)
  console.log(id,total,'车道',turned,'调弯',compact,'小型车',unused,'无可通行车型',plan.speeds.length,'变速',links,'直行接缝')
}

if(import.meta.main){
  const [plans,drawn,output]=process.argv.slice(2,5).map(file=>resolve(file))
  const selected=process.argv.slice(5)
  if(output===plans)throw Error('须写入单独的候选目录')
  await mkdir(output,{recursive:true})
  const routes=selected.length?selected:[...new Bun.Glob('*.gz').scanSync(plans)].map(f=>f.slice(0,-3)).sort()
  for(const id of routes)await adjust(id,plans,drawn,output)
}
