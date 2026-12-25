import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {buildingPlots} from '../../src/world/building-plots'
import {edgeAt,type Edge,type Road} from '../../src/world/roads'
import type {GeoTile} from '../../src/world/street-projection'
import {NO_OVERHEAD,NO_ROAD_PIER,RAISED_DECK} from '../../src/world/viaduct'
import {laneSettings,vehiclePose,roadVehicles,throughLanes} from '../../src/world/road-flow'
import {vehicleMetrics} from '../../src/world/vehicles'
import type {Track} from '../../src/world/track'
import {curbStart,footwayWidth,rampLength,streetPoint,type Driveway} from '../../src/world/tram-street'
import {SpatialGrid,Terrain,withinOutline} from './chongqing/clearance'
import {avenueSection} from '../../src/world/tram-avenue'
import {tramEnds,type TerminalModel} from '../../src/world/tram-terminals'

interface Point { x:number; y:number; z:number }
type Feature='沿街建筑'|'门廊'|'树木'|'路面'|'桥柱'|'路灯'
interface Barrier {
  feature:Feature
  bottom:number
  top:number
  radius:number
  outline:number[]
}

/** 接近电车街的支路仍有自己的车流。若整条车道有一段与电车街重复，
 * 则由连续的电车街车道承担这股车流，避免在车道中间删车。 */
export function streetLanes(track:Track,roads:Road[],models?:Record<string,TerminalModel>){
  const conflicts:Record<number,number[]>=Object.create(null)
  // 普通地铁的人行天桥也用 TramSpace 检查楼梯和柱脚，但没有电车街或电车终点接线。
  if(track.line.kind!=='tram')return {conflicts,total:0,removed:0}
  const corridor=new SpatialGrid<Point & {width:number}>(24)
  const {first,last}=tramEnds(track,models)
  function reserve(x:number,y:number,z:number,width:number){
    corridor.insert({x,y,z,width},x,z,x,z,width+12)
  }
  for(let d=Math.floor(first.distance);d<=Math.ceil(last.distance);d++){
    const {x,y,z}=avenueSection(track,d)
    reserve(x,y,z,15.361)
  }
  // 站外只转交与实际弯道、接坡重合的车流。原直线两侧的普通车道可以继续独立通行。
  for(const {model} of [first,last]){
    for(const lane of model.lanes){
      for(let i=0;i<lane.length;i+=4)reserve(lane[i]*.001,lane[i+1]*.001,lane[i+2]*.001,1.3)
    }
    const {vertices}=model
    for(let i=0;i<vertices.length;i+=3)reserve(vertices[i]*.001,vertices[i+1]*.001,vertices[i+2]*.001,1.2)
  }
  const through=throughLanes(roads)
  let total=0,removed=0
  for(const [id,piece] of roads.entries()){
    const joined=through.get(id)
    if(joined && joined.id!==id)continue
    const road=joined?.road??piece
    const length=road.points.at(-2)!*.01
    for(const [lane,entries] of (road.departures??[]).entries()){
      if(!entries.length)continue
      total++
      let radius=0
      for(const entry of entries){
        const [width,size]=vehicleMetrics[roadVehicles[entry&7]]
        radius=Math.max(radius,Math.hypot(width*.5+.32,size*.5+.1))
      }
      const {offset,reach}=laneSettings(id,road,lane)
      // 额外留出纵向采样间隔及车身边界，逐段保留桥上、桥下独立车流。
      const separation=radius+1.6
      const steps=Math.ceil(length/1.5)
      for(let i=0;i<=steps;i++){
        const pose=vehiclePose(road,length*i/steps,offset,reach)
        const neighbors=corridor.at(pose.x,pose.z)
        if(!neighbors?.some(p=>pose.y>p.y-4.1 && pose.y<p.y+6.6 &&
          (p.x-pose.x)**2+(p.z-pose.z)**2<=(p.width+separation)**2))continue
        const blocked=conflicts[id]??=[]
        blocked.push(lane)
        removed++
        break
      }
    }
  }
  return {conflicts,total,removed}
}

/** 离线测量行人所在的高度层。桥下和桥上可以共用平面坐标。 */
export class TramSpace {
  private obstacles=new SpatialGrid<Barrier>(16)
  private approaches=new SpatialGrid<{a:Edge;b:Edge;outline:number[]}>(16)
  readonly terrain:Terrain
  readonly scene:{tiles:Record<string,GeoTile>;roads:Road[]}
  readonly lanes:ReturnType<typeof streetLanes>

  constructor(track:Track){
    const root=process.env.METRO_DIR??'public/api'
    const data=gunzipSync(readFileSync(join(root,'scenes',track.line.id+'.gz')))
    this.scene=JSON.parse(data.toString())
    const {tiles,roads}=this.scene
    this.lanes=streetLanes(track,roads)
    this.terrain=new Terrain(tiles)
    for(const tile of Object.values(tiles)){
      for(const plot of buildingPlots(tile)){
        this.add('沿街建筑',plot.bottom,plot.base+plot.height,plot.coords,.19)
      }
      for(const [x,y,z,angle,length] of tile.frontages??[]){
        const dx=Math.cos(angle)*length*.5
        const dz=-Math.sin(angle)*length*.5
        this.add('门廊',y-.72,y+3.54,[x-dx,z-dz,x+dx,z+dz],1.18)
      }
      for(const [x,y,z,height] of tile.t)this.tree(x,y,z,height)
      const sparse=tile.grove??[]
      for(let i=0;i<sparse.length;i+=4){
        this.tree(sparse[i]*.1,sparse[i+1]*.1,sparse[i+2]*.1,sparse[i+3]*.1)
      }
      if(tile.forest){
        const bytes=gunzipSync(readFileSync(join(root,'woodland',tile.forest+'.gz')))
        const forest=new Uint16Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/2)
        const c=tile.c
        for(let i=0;i<forest.length;i+=4){
          const u=forest[i]/65535,v=forest[i+1]/65535
          const x=c[0]+u*(c[2]-c[0])+v*(c[4]-c[0])
          const z=c[1]+u*(c[3]-c[1])+v*(c[5]-c[1])
          this.tree(x,forest[i+2]*.1,z,(forest[i+3]>>2)*.01)
        }
      }
    }
    for(const road of roads)this.road(road)
  }

  private add(feature:Feature,bottom:number,top:number,outline:number[],radius:number){
    let left=Infinity,near=Infinity,right=-Infinity,far=-Infinity
    for(let i=0;i<outline.length;i+=2){
      left=Math.min(left,outline[i])
      right=Math.max(right,outline[i])
      near=Math.min(near,outline[i+1])
      far=Math.max(far,outline[i+1])
    }
    this.obstacles.insert({feature,bottom,top,outline,radius},left,near,right,far,radius+5)
  }

  private tree(x:number,y:number,z:number,h:number){
    // 低矮树篱按最宽树冠计算，行道树另给树干与下垂的树枝留出空间。
    this.add('树木',y-.22,y+h,[x,z],h*(h<=3.35?.80:.58))
  }

  private road(road:Road){
    let a=edgeAt(road,0)
    const side=(edge:Edge,s:number)=>[edge.x+s*edge.rightX*edge.half,edge.z+s*edge.rightZ*edge.half]
    for(let i=1;i<road.points.length/5;i++){
      const b=edgeAt(road,i)
      const flags=road.points[5*i+4]
      const section=flags|road.points[5*i-1]
      const low=Math.min(a.y,b.y),high=Math.max(a.y,b.y)
      const bridge=road.bridge || !!(section&RAISED_DECK)
      const outline=[...side(a,1),...side(b,1),...side(b,-1),...side(a,-1)]
      if(!bridge && road.rank>=1){
        this.approaches.insert({a,b,outline},a.x,a.z,b.x,b.z,Math.max(a.half,b.half)+1)
      }
      const fittings=!a.junction && !b.junction && road.rank>=3 && !(section&NO_OVERHEAD)
      const crossing=(spacing:number,phase=0)=>
        Math.floor((b.distance+phase)/spacing)!==Math.floor((a.distance+phase)/spacing)
      this.add('路面',low-(bridge?.96:2),high+(bridge?.83:.15),outline,.36)
      if(bridge && !(flags&NO_ROAD_PIER) && crossing(26))this.add('桥柱',-Infinity,b.y,[b.x,b.z],.72)
      if(fittings && (crossing(41,8) || (road.name && crossing(635,391)))){
        this.add('路灯',b.y-.05,b.y+9,[b.x+(b.half+.32)*b.rightX,b.z+(b.half+.32)*b.rightZ],.18)
      }
      a=b
    }
  }

  /** 以步道外沿与现有支路的实际相交范围开口。不同高度的路桥以及同向平行道路不接入。 */
  driveways(track:Track,side:number,junctions:number[]){
    const spans:Driveway[]=[]
    const direction=track.chainage(1)>track.chainage(0)?1:-1
    const origin=track.chainage(0)
    const total=track.line.stations.at(-1)!.at
    for(let meter=0;meter<=total;meter+=.25){
      if(!junctions.some(at=>Math.abs(at-meter)<24))continue
      const d=(meter-origin)*direction
      if(track.environment(d)!=='ground')continue
      const p=streetPoint(track,d,side,curbStart+footwayWidth,0)
      for(const {a,b,outline} of this.approaches.at(p.x,p.z)??[]){
        const dx=b.x-a.x,dz=b.z-a.z
        const length=Math.hypot(dx,dz)
        if(length<.01 || Math.abs(dx*Math.cos(p.yaw)-dz*Math.sin(p.yaw))<.55*length)continue
        if(!withinOutline(p.x,p.z,outline,.12))continue
        const u=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.z-a.z)*dz)/(length*length)))
        const height=a.y+(b.y-a.y)*u-p.y
        if(Math.abs(height)>.45)continue
        const at=Math.round(meter*100)
        const drop=Math.min(-2,Math.floor(height*100)-3)
        const last=spans.at(-1)
        if(last && at-25-last.to<2*rampLength){
          last.to=at+25
          last.drop=Math.min(last.drop,drop)
        }else spans.push({from:at-25,to:at+25,drop})
        break
      }
    }
    return spans
  }

  blocked({x,y,z}:Point,radius:number,height=2.03){
    for(const item of this.obstacles.at(x,z)??[]){
      if(item.top<y-.02 || item.bottom>y+height)continue
      if(withinOutline(x,z,item.outline,radius+item.radius))return item.feature
    }
    const surface=this.terrain.ground(x,z)
    if(!surface || surface.y>y-.035)return '地形'
  }
}
