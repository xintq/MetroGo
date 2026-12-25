#!/usr/bin/env bun
/** 以地类、地形及实拍所示的树形布置重庆植被。只把派生数据写入单独的输出目录。 */
import {strict as assert} from 'node:assert'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {gzipSync,gunzipSync} from 'node:zlib'
import {byId,lines,fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track,LIZIBA_SPAN,CAR_LENGTH,surveyAt} from '../../../src/world/track'
import {areaOf} from '../../../src/world/street-data'
import {groundAt,terrainHeight,type GeoTile} from '../../../src/world/street-projection'
import {stationWorks} from '../../../src/world/station-roads'
import {riverBanks,crossingAt,crossings,riverFrame,type UnderWater} from '../../../src/world/river-city'
import {cityCrowns,cityTreeType,cityWoodHeight} from '../../../src/world/chongqing-trees'
import {edgeAt,type Road} from '../../../src/world/roads'
import {roadPose} from '../../../src/world/road-flow'
import {RoadSpace,pierColumns,pierSites,pierPhase,regularPier,NO_ROAD_PIER,RAISED_DECK} from '../../../src/world/viaduct'
import {stationBridge,stationGap,stationViaduct,returnRows,type SurfaceRail,type SurfaceSite} from '../../../src/world/overground'
import {separateBeams} from '../../../src/world/paired-track'
import {mix,randomSeed} from '../../../src/world/primitives'
import {type TerraceBed,terracePlants} from '../../../src/world/terrace'
import {LandUse,mapSource} from './land-use'
import {crownRadius,withinOutline,Setbacks,SpatialGrid,Terrain,type Root,type Site} from './clearance'

interface Scene extends SurfaceSite {
  roads?:Road[]
  exits?:[string,number,number,number][]
}
interface Location extends Site {d:number}
interface Street {
  start:Site
  end:Site
  width:number
  bridge:boolean
  boulevard:boolean
  spacing:number
  phase:number
}
interface WaterGrid {corner:number;x:number;z:number;test:UnderWater}
const relevant=lines.filter(line=>line.city==='cq')
const coast=new Map<string,Map<string,WaterGrid>>()
const noWater:UnderWater=()=>false

// 14 级站区和 15 级沿线使用不同原点。共用的墨卡托格点在这两张网格上是同一个物理位置。
function registerWater(track:Track,tiles:Scene['tiles']){
  const test=riverBanks(track.rivers)
  if(track.rivers.length)for(const [key,{c}] of Object.entries(tiles)){
    const [u,v]=key.split('-').map(Number)
    const corner=2*(u%2+2*(v%2))
    const parent=`14-${u>>1}-${v>>1}`
    if(!coast.has(parent))coast.set(parent,new Map())
    coast.get(parent)!.set(track.line.id,{corner,x:c[corner],z:c[corner+1],test})
  }
  return test
}
function stationWater(tiles:Scene['tiles']):UnderWater{
  const observed=new Map<string,UnderWater>()
  for(const [key,{c}] of Object.entries(tiles)){
    const records=coast.get(key)
    if(!records)continue
    for(const [id,{corner,x,z,test}] of records){
      const dx=x-c[corner],dz=z-c[corner+1]
      observed.set(id,(px,y,pz)=>test(px+dx,y,pz+dz))
    }
  }
  const banks=[...observed.values()]
  return banks.length?(x,y,z)=>banks.some(test=>test(x,y,z)):noWater
}

class VegetationPlan {
  private ground:Terrain
  private guards=new Setbacks()
  private corridor=new SpatialGrid<Location>(40)
  private streets:Street[]=[]
  private land:LandUse
  private guoyuan?:Site
  private luqi?:Site
  private line?:Track
  private water:UnderWater
  private plaza:boolean
  private steep:Root[]=[]
  private stats={
    retained:0,excluded:0,added:0,beds:0,bedShrubs:0,
    shapes:cityCrowns.map(()=>0),
    habitat:{mapped:0,avenue:0,edge:0,hillside:0,understory:0,terrace:0,bank:0},
    conflicts:{building:0,road:0,rail:0,pier:0,exit:0,view:0,water:0,paved:0,slope:0},
    nearestSampleMeters:Infinity,highestErrorCm:0,checks:0,
  }
  private random:()=>number

  constructor(private data:Scene,private id:string,point?:number,private place?:string){
    this.land=new LandUse(id,place)
    this.plaza=point!==undefined
    if(id==='cq4'){
      this.guoyuan=this.land.station('果园物流枢纽')
      this.luqi=this.land.station('鹿栖')
      // 2026 年站外照片中的铺装前场。无出口精确坐标，只限定站心旁的开敞范围。
      this.guards.add('exit',this.guoyuan,this.guoyuan,51)
      this.guards.add('exit',this.luqi,this.luqi,23)
    }
    this.random=randomSeed(point??[...id].reduce((s,c)=>s*37+c.charCodeAt(0),11))
    const {tiles,roads,exits,rail}=data
    this.ground=new Terrain(tiles)
    if(point===undefined){
      assert(roads)
      this.line=new Track(new Train('CQ0201',fullTrip(id)))
      this.water=registerWater(this.line,tiles)
      const space=new RoadSpace(roads,tiles)
      this.rails(this.line,space,true)
      const reverse=fullTrip(id)
      ;[reverse.from,reverse.to]=[reverse.to,reverse.from]
      this.rails(new Track(new Train('CQ0202',reverse)),space,false)
      for(const road of roads)this.indexRoad(road)
    }else{
      this.water=stationWater(tiles)
      stationWorks(tiles,(a,b,radius)=>this.guards.add('road',a,b,radius+.64))
      if(rail)this.stationRail(rail)
      for(const arm of data.connections??[])this.stationRail(arm)
      for(const [,x,,z] of exits??[])this.guards.add('exit',{x,z},{x,z},5.7)
    }
    for(const tile of Object.values(tiles)){
      delete tile.cnBeds
      delete tile.cnPlants
      delete tile.cnExclude
      for(const [,,...outline] of tile.b)this.guards.wall(outline)
      if(!this.plaza)continue
      for(const [w,x,,z,xx,,zz,lanes] of tile.r){
        const a={x,z},b={x:xx,z:zz}
        this.guards.add('road',a,b,w*.5+.53)
        const length=Math.hypot(xx-x,zz-z)
        if(length<3 || w<(this.place==='鹿栖'?4.1:5) || lanes===0 || Math.hypot(x,z)>309)continue
        this.streets.push({start:a,end:b,width:w*.5,bridge:false,boulevard:w>=8,
          spacing:Math.max(8.7,length/Math.max(1,Math.round(length/10.6))),phase:Math.min(length*.5,5.1)})
      }
    }
  }

  private rails(track:Track,space:RoadSpace,primary:boolean){
    const mono=track.line.kind==='monorail'
    const spacing=mono?24:28
    const station=track.coveredStation
    if(station){
      // 站楼沿直线延伸，而轨道略有弯曲。江侧车外机位到站楼之间也应留出视线。
      const {center}=station
      const end=LIZIBA_SPAN.length*.5
      this.guards.add('rail',center.local(0,0,-end),center.local(0,0,end),LIZIBA_SPAN.halfWidth+.86)
      const side=primary?1:-1
      for(let x=6;x<38;x+=5){
        this.guards.add('view',center.local(x*side,0,-185),center.local(x*side,0,185),3.7,center.y+1.6)
      }
    }
    for(let d=-Math.ceil((track.trainLength+36)/4)*4+2;d<=track.length+65;d+=4){
      if(track.environment(d)==='tunnel')continue
      const frame=track.frame(d)
      const gap=track.gap(d)
      const split=track.divided(d)
      const a=track.frame(d-2).local(split?0:-track.gap(d-2)*.5,0)
      const b=track.frame(d+2).local(split?0:-track.gap(d+2)*.5,0)
      const stop=track.platform(d,9)
      const verge=track.environment(d)==='ground'?8.22:track.canopy(d)?4.08:3.44
      const radius=split?verge:stop?(stop.right?12.1:Math.max(10.7,gap*.5+4.6)):gap*.5+verge
      this.guards.add('rail',a,b,radius)
      if(split && stop)this.guards.add('rail',frame.local(-7.8,0,2.4),frame.local(-7.8,0,-2.4),7.89)
      if(!stop){
        const side=track.nearest(d).right?1:-1
        const camera=frame.local(side*6.93,5.85,-10.73)
        this.guards.add('view',camera,camera,3.55,frame.y+2.63)
      }
      if(primary && (d-2)%16===0){
        const mid=frame.local(-gap*.5,0)
        this.corridor.insert({x:mid.x,z:mid.z,d},mid.x,mid.z,mid.x,mid.z,166)
      }
    }
    if(primary)for(const river of crossings[track.line.id]??[]){
      for(const at of river.supports){
        const column=riverFrame(track,at)
        this.guards.add('pier',column,column,3.98)
      }
    }
    const phase=pierPhase(track,spacing)
    for(let d=phase-spacing*6;d<=track.length+65;d+=spacing){
      if(!regularPier(track,d) || crossingAt(track,d) || (station && Math.abs(d-station.distance)<27))continue
      const sites=pierSites(track,d,space,mono)
      for(const site of sites){
        for(const lateral of site.columns){
          const column=site.frame.local(site.center+lateral,0)
          this.guards.add('pier',column,column,1.96)
          this.guards.add('pier',site.frame.local(site.center,0),column,1.74,site.frame.y-4.1)
        }
      }
    }
  }

  private stationRail(rail:SurfaceRail){
    const line=byId[rail.line]
    const half=((line.carLength??CAR_LENGTH)*line.cars+21)*.5
    const rows=stationViaduct(rail,this.data.tiles)
    const adjacent=returnRows(rail,rows)
    const roads=RoadSpace.forStation(this.data.tiles)
    for(let i=1;i<rows.length;i++){
      const [x,y,z,d]=rows[i-1],[xx,yy,zz]=rows[i]
      const yaw=Math.atan2(x-xx,z-zz)
      const gap=stationGap(rail,d+3)
      const split=separateBeams(line.id,surveyAt(line.id,rail.station)+d+3)
      const middle=(t:number,offset=0)=>({
        x:mix(x,xx,t)+(offset-gap*.5)*Math.cos(yaw),
        z:mix(z,zz,t)-(offset-gap*.5)*Math.sin(yaw),
      })
      const platform=Math.abs(d+3)<half+12
      if(split && !platform){
        for(const axis of [rows,adjacent]){
          const a={x:axis[i-1][0],z:axis[i-1][2]}
          const b={x:axis[i][0],z:axis[i][2]}
          this.guards.add('rail',a,b,3.98)
          if(i%5!==0)continue
          const px=(a.x+b.x)*.5,pz=(a.z+b.z)*.5
          const heading=Math.atan2(a.x-b.x,a.z-b.z)
          const point=(side:number)=>({x:px+Math.cos(heading)*side,z:pz-Math.sin(heading)*side})
          for(const side of pierColumns(value=>{
            const p=point(value)
            return roads.occupied(p.x,p.z,(y+yy)*.5,1.81)
          })){
            this.guards.add('pier',point(side),point(side),2.02)
            this.guards.add('pier',point(0),point(side),1.69,(y+yy)*.5-4.1)
          }
        }
        continue
      }
      this.guards.add('rail',middle(0),middle(1),platform?Math.max(14.97,gap*.5+4.4):gap*.5+3.67)
      if(i%5!==0 || Math.abs(d)<=half)continue
      const clearance=(y+yy)*.5-terrainHeight(this.data.tiles,(x+xx)*.5,(z+zz)*.5)
      if(stationBridge(rail,d+3) || (rows!==rail.rows && clearance>3.1)){
        const elev=(y+yy)*.5
        for(const lateral of pierColumns(value=>{
          const p=middle(.5,value)
          return roads.occupied(p.x,p.z,elev,1.81)
        })){
          const post=middle(.5,lateral)
          this.guards.add('pier',post,post,1.96)
          this.guards.add('pier',middle(.5),post,1.69,elev-4.1)
        }
      }
    }
  }

  private indexRoad(road:Road){
    // 停用的反向车道不再行车，但桥头的引道边界仍留作结构净空，不补种树冠。
    for(const [at] of road.waterBridge?.supports??[]){
      const base=roadPose(road,at,0)
      this.guards.add('pier',base,base,3.8)
    }
    let a=edgeAt(road,0)
    const spacing=road.rank>=3?9.72:11.4
    for(let i=1;i<road.points.length/5;i++){
      const b=edgeAt(road,i)
      const flags=road.points[5*i+4]
      const bridge=road.bridge || !!((flags|road.points[5*i-1])&RAISED_DECK)
      const width=Math.max(a.half,b.half)
      const water=road.waterBridge
      const inSpan=water && b.distance>water.from && a.distance<water.to
      const depth=inSpan?(water.style==='truss'?5.72:4.66):1.96
      this.guards.add('road',a,b,width+.54,bridge?Math.min(a.y,b.y)-depth:-Infinity)
      if(road.retired){
        a=b
        continue
      }
      if(bridge && !(flags&NO_ROAD_PIER) && Math.floor(b.distance/26)!==Math.floor(a.distance/26)){
        this.guards.add('pier',b,b,1.21)
      }
      if(!road.dirt && width>=(this.id==='cq4'?2.04:2.44) && !a.junction && !b.junction && this.corridor.at(a.x,a.z)){
        const phase=(spacing-(a.distance+2.4)%spacing)%spacing
        if(phase<b.distance-a.distance){
          this.streets.push({start:a,end:b,width,bridge,boulevard:road.rank>=3,spacing,phase})
        }
      }
      a=b
    }
  }

  private nearest(x:number,z:number){
    if(this.plaza){
      const r=Math.hypot(x,z)
      return r<287?{r,d:0}:undefined
    }
    let distance=Infinity,d=0
    for(const row of this.corridor.at(x,z)??[]){
      const dist=(x-row.x)**2+(z-row.z)**2
      if(dist<distance){
        distance=dist
        d=row.d
      }
    }
    return distance<148**2?{r:Math.sqrt(distance),d}:undefined
  }

  private nearDepot(point:Site,x:number,z:number,meters:number){
    return (x-point.x)**2+(z-point.z)**2<meters*meters
  }

  private conflict(p:Root){
    const use=this.land.at(p.x,p.z)
    if(use==='water' || this.water(p.x,-Infinity,p.z))return 'water'
    if(use==='paved')return 'paved'
    return this.guards.conflicts(p)
  }

  // 保留原始树木索引，排除被立交调整、新站楼和实际水面所占用的位置。
  private remember(tile:GeoTile,key:'street'|'grove'|'forest',index:number,p:Root){
    const depot=this.guoyuan && this.nearDepot(this.guoyuan,p.x,p.z,137)
    const yard=this.luqi && this.nearDepot(this.luqi,p.x,p.z,127)
    let conflict:keyof typeof this.stats.conflicts|undefined=this.conflict(p)??((depot || yard) && key!=='street'?'paved':undefined)
    if(!conflict && p.type!==3 && tile.slopes && !this.ground.treeSupport(p.x,p.y,p.z)){
      conflict='slope'
      this.steep.push(p)
    }
    if(conflict){
      const mask=tile.cnExclude??={}
      ;(mask[key]??=[]).push(index)
      this.stats.excluded++
      this.stats.conflicts[conflict]++
      return
    }
    this.stats.retained++
    if(this.plaza || this.corridor.at(p.x,p.z))this.guards.keep(p)
  }

  private existing(){
    for(const tile of Object.values(this.data.tiles)){
      for(const [i,[x,y,z,h]] of tile.t.entries()){
        this.remember(tile,'street',i,{x,y,z,h,type:cityTreeType(x,z,y,h,true)})
      }
      const grove=tile.grove??[]
      for(let i=0;i<grove.length;i+=4){
        const x=grove[i]*.1,y=grove[i+1]*.1,z=grove[i+2]*.1,h=grove[i+3]*.1
        this.remember(tile,'grove',i/4,{x,y,z,h,type:cityTreeType(x,z,y,h,false)})
      }
      if(!tile.forest)continue
      const bytes=gunzipSync(readFileSync('public/api/woodland/'+tile.forest+'.gz'))
      const words=new Uint16Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/2)
      const c=tile.c
      for(let i=0;i<words.length;i+=4){
        const u=words[i]/65535,v=words[i+1]/65535
        const x=c[0]+u*(c[2]-c[0])+v*(c[4]-c[0]),z=c[1]+u*(c[3]-c[1])+v*(c[5]-c[1])
        const y=words[i+2]*.1,h=cityWoodHeight(words[i+3])
        const type=(words[i+3]&3)===3?3:cityTreeType(x,z,y,h,false)
        this.remember(tile,'forest',i/4,{x,y,z,h,type})
      }
    }
  }

  private plant(source:keyof typeof this.stats.habitat,p:Site,h:number,type:number){
    const x=Math.round(p.x*10)*.1,z=Math.round(p.z*10)*.1
    const pos=this.nearest(x,z)
    if(!pos)return
    const terrain=this.ground.ground(x,z)
    if(!terrain)return
    const {parcel}=terrain
    const info=this.ground.cover(parcel,x,z)
    const slope=this.ground.slope(x,terrain.y,z)
    const use=this.land.at(x,z)
    if(use==='paved' || use==='water')return
    if(this.guoyuan && this.nearDepot(this.guoyuan,x,z,135) && source!=='edge')return
    if(this.luqi && this.nearDepot(this.luqi,x,z,126) && source!=='edge' && source!=='avenue')return
    const dense=info.trees>.32 || use==='wood'
    const green=info.green>.12 || !!use && use!=='development'
    if(use==='development' && source!=='avenue' && source!=='edge' && source!=='mapped' && info.green<.31)return
    const riverCut=this.id==='cq2' && !this.plaza && pos.d>4290 && pos.d<6450
    const cityWall=riverCut || slope>.14 && pos.r<65
    if(source==='hillside'){
      if(!green && !cityWall)return
      if(!green && slope<.055)return
      if(dense && pos.r>23 && this.random()<.58)return
      if(slope<.09 && !dense && this.random()<.51)return
    }
    if(source==='understory' && !green && !cityWall && slope<.16)return
    if(source==='avenue' && slope>.34 && !riverCut)return
    if(source==='terrace' && !green && slope<.092 && !riverCut)return
    if(source==='edge' && !green && slope<.06 && this.random()<.68)return
    const treeLimit=source==='bank' && riverCut?1.93:riverCut?1.31:green?1.03:.84
    if(slope>2.65 || type!==3 && slope>treeLimit)return
    const y=Math.round(terrain.y*100)*.01
    if(type!==3 && parcel.tile.slopes && !this.ground.treeSupport(x,y,z))return
    const root:Root={x,y,z,h:Math.round(h*100)*.01,type}
    if(this.conflict(root) || this.guards.crowded(root))return
    const row=[Math.round(10*x),Math.round(100*y),Math.round(10*z),Math.round(100*h),type]
    ;(parcel.tile.cnPlants??=[]).push(row)
    this.guards.keep(root)
    this.stats.shapes[type]++
    this.stats.added++
    this.stats.habitat[source]++
    if(!this.plaza)this.stats.nearestSampleMeters=Math.min(this.stats.nearestSampleMeters,pos.r)
    return root
  }

  private roadside(){
    const rng=this.random
    for(const road of this.streets){
      const {start:a,end:b,spacing,phase}=road
      const dx=b.x-a.x,dz=b.z-a.z
      const length=Math.hypot(dx,dz)
      if(length<.1)continue
      for(let step=phase;step<length;step+=spacing){
        const cx=a.x+dx*step/length,cz=a.z+dz*step/length
        const pos=this.nearest(cx,cz)
        if(!pos)continue
        const near=(id:string,d:number,station:string,r=805)=>this.place===station || !this.plaza && id===this.id && Math.abs(pos.d-d)<r
        const sparse=this.luqi && this.nearDepot(this.luqi,cx,cz,254)
        const nursery=near('cqjt',12654,'双福') || sparse
        const sparseSide=this.luqi && ((this.luqi.z-cz)*dx-(this.luqi.x-cx)*dz)>0?1:-1
        const wide=near('cq15',47856,'井口')
        const riverside=near('cq2',5240,'李子坝',973)
        const park=near('cq3',43965,'园博园')
        const junction=near('cq3',23375,'铜元局')
        for(const dir of [-1,1]){
          const offset=(across:number,along=0)=>({
            x:cx+(-dir*dz*across+dx*along)/length,z:cz+(dir*dx*across+dz*along)/length,
          })
          if(sparse && dir!==sparseSide)continue
          const pitch=rng()
          if(!road.boulevard && pitch<.233 && !riverside)continue
          const type=nursery?4:wide?0:riverside && pitch<.71?0:1
          const height=type===4?5.12+rng()*1.35:wide?7.46+rng()*1.49:park?6.24+rng()*4.52:5.74+rng()*3.24
          const radius=crownRadius(type,height)
          const line=road.width+.91+radius+rng()*(road.boulevard?.54:1.04)
          const root=this.plant('avenue',offset(line),height,type)
          if(!root && !road.bridge && road.boulevard && !riverside && rng()<.69){
            this.plant('avenue',offset(road.width+2.37),4.59+rng()*1.19,4)
          }
          if(sparse){
            if(pitch<.51)this.plant('edge',offset(road.width+2.01,rng()*4),.33+rng()*.49,3)
          }else if(root && (park || junction || nursery || road.boulevard && pitch>.53)){
            // 低矮绿篱在外侧，路口按真实车道占用断开。
            for(let u=-3.27;u<3.4;u+=1.67){
              this.plant('edge',offset(road.width+1.84+rng()*.12,u),.69+rng()*.35,3)
            }
          }else if(road.bridge || riverside || junction || pitch>.62){
            const inside=road.bridge && (junction || pitch>.63)
            const belt=inside?Math.max(2.1,road.width-1.6):road.width+2.6
            this.plant('edge',offset(belt,rng()*3.2),.63+rng()*.91,3)
          }
        }
      }
    }
  }

  private slopes(){
    const track=this.line
    const rng=this.random
    if(track){
      for(let d=-track.trainLength;d<track.length+65;d+=4.5+rng()*2.9){
        if(track.environment(d)==='tunnel' || crossingAt(track,d))continue
        const frame=track.frame(d)
        const gap=track.gap(d)
        const river=this.id==='cq2' && d>4290 && d<6450
        for(const side of [-1,1]){
          const cliff=side===-1 && river
          const levels=cliff?[11.6,18.3,25.9,37.3,52.4,74.9]:[11.9,21.5,35.8,56.5]
          for(const [tier,distance] of levels.entries()){
            if(!cliff && tier>0 && rng()<.31+.096*tier)continue
            const xy=frame.local(-gap*.5+side*(distance+rng()*(tier?5.6:2.4)),0,(rng()-.5)*5.12)
            const y=this.ground.ground(xy.x,xy.z)?.y
            if(y===undefined)continue
            const h=7.6+3.64*rng()+1.37*Math.cos(xy.z*.062+xy.x*.043)
            const high=cliff?Math.min(15.8,h+1.53):h
            const limit=river && side===1?frame.y+.2-y:high
            const height=Math.min(high,limit)
            const kind=cliff && rng()<.41?5:cityTreeType(xy.x,xy.z,y,high,false)
            if(height>=4.37)this.plant('hillside',xy,height,kind)
            if(rng()<(cliff?.94:tier===0?.85:.58)){
              const count=cliff && tier<3?4:1+Math.floor(rng()*2)
              for(let i=0;i<count;i++){
                const p={x:xy.x+(rng()-.5)*6.8,z:xy.z+(rng()-.5)*6.8}
                this.plant('understory',p,.62+1.52*rng(),3)
              }
            }
          }
        }
      }
    }else{
      for(let x=-270;x<270;x+=9.6)for(let z=-270;z<270;z+=9.6){
        const p={x:x+rng()*8.9,z:z+rng()*8.9}
        const ground=this.ground.ground(p.x,p.z)
        if(!ground || Math.hypot(p.x,p.z)>273)continue
        const cover=this.ground.cover(ground.parcel,p.x,p.z)
        const use=this.land.at(p.x,p.z)
        const park=use==='wood' || use==='park'
        if(cover.green<.13 && (!use || use==='development'))continue
        const h=5.81+5.68*rng()
        if(rng()<(park?.85:.13+.73*cover.trees)){
          const type=cityTreeType(p.x,p.z,ground.y,h,false)
          this.plant('hillside',p,h,type)
        }
        if(rng()<.31*cover.green)this.plant('understory',{x:p.x+2.4,z:p.z-1.5},.71+1.51*rng(),3)
      }
    }
  }

  /** 牛角沱至佛图关临江一侧看向山体。坡脚疏高木，较陡的石壁依岩面形成团簇。 */
  private rockGarden(){
    const track=this.line
    if(!track || this.id!=='cq2')return
    const rng=this.random
    // 山城北坡的冠层斑块。靠江低处留出间隙，树丛越过墙角，成片延伸到坡顶。
    for(let d=4230;d<6520;d+=3.07+rng()*2.57){
      if(track.environment(d)==='tunnel')continue
      const frame=track.frame(d)
      for(let lateral=11+rng()*4;lateral<124;lateral+=3.48+rng()*2.86){
        const p=frame.local(-lateral-track.gap(d)*.5,0,(rng()-.5)*8)
        const place=this.ground.ground(p.x,p.z)
        if(!place || place.y<frame.y-19)continue
        const grade=this.ground.slope(p.x,place.y,p.z)
        const mask=this.ground.cover(place.parcel,p.x,p.z)
        if(grade<.196 && mask.trees<.19)continue
        const edge=.468+.29*Math.sin(d*.057+lateral*.12)+.26*Math.cos(d*.098-lateral*.063)
        if(rng()>edge+(grade>.73?.378:.17))continue
        const exposed=grade>1.37
        const form=exposed?5:rng()<.41?0:rng()<.48?2:5
        const height=exposed?5.72+3.16*rng():8.67+5.88*rng()
        const root=this.plant('bank',p,height,form)
        if(!root || rng()<.233)continue
        const lean=Math.atan2(p.z-frame.z,p.x-frame.x)
        const count=3+Math.floor(rng()*6)
        for(let child=0;child<count;child++){
          const a=lean+(rng()-.5)*4.7
          const r=1.54+4.57*rng()
          const q={x:p.x+r*Math.cos(a),z:p.z+r*Math.sin(a)}
          this.plant('bank',q,.74+rng()**1.28*2.15,3)
        }
      }
    }
    // 双线边缘地势常低于轨梁 6 至 12 米。台地长高树，近轨的一侧以较矮的副冠层补空隙。
    for(let d=4280;d<6430;d+=2.52+rng()*2.55){
      const frame=track.frame(d)
      const band=.55+.23*Math.sin(d*.095)+.24*Math.cos(d*.043)
      if(track.platform(d,6) || rng()>band+.26)continue
      const x=-track.gap(d)*.5
      for(const lateral of [11.14,15.28,21.64,28.14]){
        const p=frame.local(x-lateral-rng()*3.76,0,(rng()-.5)*8)
        const grade=this.ground.ground(p.x,p.z)
        if(!grade)continue
        const rise=frame.y-grade.y
        const mask=this.ground.cover(grade.parcel,p.x,p.z)
        if(mask.trees<.1 && d>5305)continue
        const form=rise>8.7 && lateral>14?2:5
        const cover=rise>8.7 && lateral>14?Math.min(16.74,rise+2.32+rng()*3.62):4.32+rng()*3.35
        const crown=this.plant('bank',p,cover,form)
        if(crown || mask.trees>.27 && rng()<.76){
          const n=3+Math.floor(6*rng())
          const r=.82+1.93*rng()
          for(let j=0;j<n;j++){
            const angle=rng()*Math.PI*2
            const gap=1.6+rng()*3.33
            const q={x:p.x+gap*Math.cos(angle),z:p.z+gap*Math.sin(angle)}
            this.plant('bank',q,r*(.73+rng()*.58),3)
          }
        }
      }
    }
    for(let d=4210;d<6550;d+=2.72+rng()*3.31){
      if(track.environment(d)==='tunnel')continue
      const frame=track.frame(d)
      for(let lateral=19+rng()*5;lateral<109;lateral+=3.18+rng()*3.73){
        const p=frame.local(-lateral-track.gap(d)*.5,0,(rng()-.5)*8)
        const place=this.ground.ground(p.x,p.z)
        if(!place)continue
        const grade=this.ground.slope(p.x,place.y,p.z)
        if(grade<.37 || grade>2.65)continue
        const patch=.51+.29*Math.cos(.102*p.x+p.z*.038)+.22*Math.sin(.16*p.z-.085*p.x)
        if(rng()>patch+(grade>.91?.37:.153))continue
        if(grade<1.29){
          const tree=grade>.78?2:rng()<.56?5:0
          const height=grade>.78?6.4+rng()*3.93:8.1+rng()*6.17
          this.plant('bank',p,height,tree)
        }
        // 斜坡上同一坐标面积对应更大的实际表面。各组大小与簇间距随岩面起伏。
        const size=grade>1.08?1.87+rng()*2.45:.86+rng()*2.31
        const members=2+Math.floor(rng()*(grade>1.08?6.24:3.75))
        const angle=rng()*Math.PI
        for(let i=0;i<members;i++){
          const sway=(rng()-.5)*7.42
          const child={x:p.x+Math.sin(angle)*sway+rng(),z:p.z+Math.cos(angle)*sway+rng()}
          this.plant('bank',child,size*(.71+.52*rng()),3)
        }
      }
    }
  }

  // 只使用未分栋、有完整地基、面向开阔坡面的高挡墙。花槽本身也必须避开路面和桥墩。
  private beds(){
    const rng=randomSeed(91607)
    for(const tile of Object.values(this.data.tiles)){
      if(!tile.footings)continue
      for(const [index,[,,...outline]] of tile.b.entries()){
        const base=tile.footings[index*2+1]*.01+.2
        // 架空站房只有柱脚和站厅，不能把高差当成一堵可悬挂花槽的实墙。
        if(tile.crossingStation?.index===index || tile.terraces?.[index] || base-tile.footings[index*2]*.01<5.68)continue
        for(let i=0;i<outline.length;i+=2){
          const j=(i+2)%outline.length
          const a=outline[i],b=outline[i+1],dx=outline[j]-a,dz=outline[j+1]-b
          const length=Math.hypot(dx,dz)
          if(length<5.36)continue
          const count=Math.ceil(length/6.7)
          for(let part=0;part<count;part++){
            const t=(part+.5)/count,x=a+t*dx,z=b+t*dz
            const visible=this.nearest(x,z)
            if(!visible || visible.r>(this.plaza?177:129))continue
            const side=withinOutline(x-dz/length*.19,z+dx/length*.19,outline,0)?-1:1
            const yaw=Math.atan2(-side*dz,side*dx)
            const width=length/count-.37
            const level=base-3.47
            let clear=true
            for(let step=-width*.5;step<=width*.5+.5;step+=.5){
              const u=Math.min(width*.5,step)
              const px=x+Math.cos(yaw)*u+Math.sin(yaw)*.86
              const pz=z-Math.sin(yaw)*u+Math.cos(yaw)*.86
              const ground=this.ground.ground(px,pz)
              const test={x:px,y:level-1,z:pz,h:2.41,type:2}
              if(!ground || ground.y>level-1.93 || this.guards.stripConflict(test) ||
                  this.water(px,-Infinity,pz) || withinOutline(px,pz,outline,0)){
                clear=false
                break
              }
            }
            if(!clear)continue
            const bed:TerraceBed=[Math.round(x*100),Math.round(level*100),Math.round(z*100),
              Math.round(10000*yaw),Math.round(width*100),Math.floor(rng()*65536)]
            const shrubs=[...terracePlants(bed)]
            if(shrubs.some(p=>this.guards.stripConflict({...p,type:3})))continue
            ;(tile.cnBeds??=[]).push(bed)
            this.stats.beds++
            this.stats.bedShrubs+=shrubs.length
            const edge=(u:number)=>({x:x+Math.cos(yaw)*u+Math.sin(yaw)*.86,z:z-Math.sin(yaw)*u+Math.cos(yaw)*.86})
            this.guards.add('pier',edge(-width*.5),edge(width*.5),.986,level-1.07)
          }
        }
      }
    }
  }

  private terraces(){
    const rng=this.random
    for(const tile of Object.values(this.data.tiles)){
      if(!tile.footings)continue
      for(const [index,[,,...outline]] of tile.b.entries()){
        const delta=(tile.footings[2*index+1]-tile.footings[2*index])*.01
        if(delta<2.66)continue
        for(let i=0;i<outline.length;i+=2){
          const k=(i+2)%outline.length
          const x=outline[i],z=outline[i+1]
          const dx=outline[k]-x,dz=outline[k+1]-z
          const length=Math.hypot(dx,dz)
          if(length<3 || !this.nearest(x,z))continue
          for(let step=1.5+rng()*2;step<length;step+=4.5+rng()*2.7){
            const cx=x+dx*step/length,cz=z+dz*step/length
            for(const sign of [-1,1]){
              const along=(r:number)=>({x:cx+sign*dz*r/length,z:cz-sign*dx*r/length})
              const q=along(2.09+rng()*1.78)
              const grade=this.ground.ground(q.x,q.z)
              if(!grade || grade.y>tile.footings[2*index+1]*.01-1.09)continue
              if(delta>4.6 && rng()<.79){
                const h=Math.min(delta+3.63,7.23+rng()*4.45)
                const type=rng()<.4?0:2
                this.plant('terrace',along(crownRadius(type,h)+.74),h,type)
              }
              this.plant('terrace',q,.74+rng()*2.12,3)
            }
          }
        }
      }
    }
  }

  generate(){
    this.beds()
    this.existing()
    // 避开没有根系支撑的高大乔木。边坡允许低矮植物时沿原位置补回灌丛。
    for(const root of this.steep)this.plant('understory',root,Math.min(2.18,root.h*.23),3)
    for(const tree of this.land.trees()){
      if(this.nearest(tree.x,tree.z))this.plant('mapped',tree,6.65+this.random()*2.13,1)
    }
    this.rockGarden()
    this.roadside()
    this.terraces()
    this.slopes()
    const stats=this.stats
    // 校验写入的整数坐标及其归属地块，避免只查量化前的位置。
    for(const tile of Object.values(this.data.tiles))for(const row of tile.cnPlants??[]){
      const [qx,qy,qz,qh,type]=row
      const p={x:qx*.1,y:qy*.01,z:qz*.1,h:qh*.01,type}
      const level=groundAt(tile,p.x,p.z)
      assert(level!==undefined && p.h>0 && type>=0 && type<cityCrowns.length)
      stats.highestErrorCm=Math.max(stats.highestErrorCm,Math.abs(p.y-level)*100)
      assert(!this.conflict(p),this.id+' 补植净空冲突 '+JSON.stringify(row))
      stats.checks++
    }
    assert.equal(stats.checks,stats.added)
    assert(stats.highestErrorCm<=.501)
    stats.highestErrorCm=Number(stats.highestErrorCm.toFixed(5))
    stats.nearestSampleMeters=Number(stats.nearestSampleMeters.toFixed(2))
    return stats
  }
}

const [folder,...only]=process.argv.slice(2)
const verify=folder==='--verify'
assert(folder && resolve(folder)!==resolve('public') && resolve(folder)!==resolve('dist'),'需要独立的派生输出目录')
const selected=(id:string)=>!only.length || only.includes(id)
const places=new Map<number,{id:string;name:string}>()
const scenes=[],areas=[]
const destination=join(verify?'public':folder,'api','parks')
if(!verify)mkdirSync(destination,{recursive:true})
function load(group:string,id:string|number):Scene{
  return JSON.parse(gunzipSync(readFileSync(`public/api/${group}/${id}.gz`)).toString())
}
// 植被使用独立分层文件，车站、轨道、路面和建筑的原始压缩包不变。
function save(id:string|number,data:Scene){
  const blocks:Record<string,Pick<GeoTile,'cnPlants'|'cnExclude'|'cnBeds'>>={}
  for(const [key,{cnPlants,cnExclude,cnBeds}] of Object.entries(data.tiles)){
    if(cnPlants || cnExclude || cnBeds)blocks[key]={cnPlants,cnExclude,cnBeds}
  }
  const serialized=JSON.stringify(blocks)
  const target=join(destination,id+'.gz')
  if(verify){
    const original=readFileSync(target)
    assert(gunzipSync(original).toString()===serialized,'植被记录与道路、地形或植株模型不一致 '+id)
    return original.length
  }
  const packed=gzipSync(serialized,{level:7})
  writeFileSync(target,packed,{flag:'wx'})
  return packed.length
}
for(const line of relevant){
  for(const stop of line.stations){
    const {point}=areaOf(line,stop)
    if(!places.has(point))places.set(point,{id:line.id,name:stop.name})
  }
  const data=load('scenes',line.id)
  if(!selected(line.id)){
    registerWater(new Track(new Train('CQ0201',fullTrip(line.id))),data.tiles)
    continue
  }
  const plan=new VegetationPlan(data,line.id)
  const report=plan.generate()
  const bytes=save(line.id,data)
  scenes.push({id:line.id,...report,bytes})
  console.log(line.id,JSON.stringify(report),bytes)
}
for(const [point,{id,name}] of places){
  if(!selected(String(point)))continue
  const data=load('places',point)
  const report=new VegetationPlan(data,data.rail?.line??id,point,name).generate()
  const bytes=save(point,data)
  areas.push({point,name,...report,bytes})
  if(only.length || areas.length%25===0)console.log('站区',areas.length,point,name,report.added,report.shapes)
}
if(!only.length){
  assert.equal(areas.length,282)
  assert.equal(scenes.length,16)
}
const result={source:mapSource,types:cityCrowns.map(species=>species.name),scenes,areas}
if(!verify)writeFileSync(join(folder,'chongqing-vegetation.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'})
else if(!only.length){
  const report=JSON.parse(readFileSync('docs/chongqing-vegetation.json','utf8'))
  assert.deepEqual(JSON.parse(JSON.stringify(result)),report)
}
for(const [kind,rows] of [['线路',scenes],['站区',areas]] as const){
  const counts=rows.reduce((s,r)=>[s[0]+r.retained,s[1]+r.excluded,s[2]+r.added,s[3]+r.bytes],[0,0,0,0])
  console.log(kind,rows.length,'保留、避让、补植、压缩字节',...counts)
}
