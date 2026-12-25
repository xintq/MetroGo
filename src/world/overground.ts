import * as T from 'three'
import { byId } from '../game/network'
import { Batch, type Materials, smooth } from './primitives'
import { terrainHeight, type GeoTile } from './street-projection'
import { CAR_LENGTH,PLATFORM_EDGE,RailFrame,surveyAt,trackStructure,stationStructure,roofAt } from './track'
import { pairedGap,islandWidth,jinaoshanStation,separateBeams,liujiaStation,liujiaBetween,liujiaOuterGap } from './paired-track'
import { carLength } from './vehicle-layout'
import { liziba } from './monorail'
import { RoadSpace,pierColumns } from './viaduct'
import { enclosedHall } from './enclosed-hall'
import {liujiaHall} from './liujiaping'
import {stationPortals,type StationMouth} from './station-portals'
import {riversideStation,sharedRoads,zengjiayanBridge} from './zengjiayan'
import {openStationHall,type StreetHall} from './station-hall'
import {stationTrams} from './tram-paving'
import {stationTramModels,tramRows} from './station-tram'
import type {StreetEntry} from './station-entry'

type Center=[number,number,number,number]

export interface SurfaceRail {
  rows:Center[]
  line:string
  station:number
  fitTerrain?:boolean
  streetHall?:StreetHall
  /** 换乘站内共用站台的另一条线，只在选取当前站区时关联，不写回缓存。 */
  adjacent?:SurfaceRail
  avoid?:Record<string,{buildings:number[];street:number[];grove:number[]}>
}

export interface SurfaceSite {
  tiles:Record<string,GeoTile>
  rail?:SurfaceRail
  connections?:SurfaceRail[]
  streetEntries?:(StreetEntry|null)[]
}

/** 同名换乘站共用一份地形，轨道按当前线路选择。不可修改其他线路随后还会使用的缓存。 */
export function stationForLine<T extends SurfaceSite>(site:T,lineId:string):T {
  const rail=site.connections?.find(arm=>arm.line===lineId)??site.rail
  if(!rail)return site
  const transfer=liujiaStation(rail.line,surveyAt(rail.line,rail.station))
  const adjacent=transfer || sharedRoads(site.tiles)
    ?[site.rail,...site.connections??[]].find(arm=>arm && arm.line!==lineId):undefined
  if(rail===site.rail && !rail.avoid && !adjacent)return site
  const tiles={...site.tiles}
  for(const arm of [rail,adjacent]){
    for(const [key,avoid] of Object.entries(arm?.avoid??{})){
      const tile=tiles[key]
      const buildings=[...new Set([...(tile.railBuildings??[]),...avoid.buildings])]
      const street=[...new Set([...(tile.railExclude?.street??[]),...avoid.street])]
      const grove=[...new Set([...(tile.railExclude?.grove??[]),...avoid.grove])]
      tiles[key]={...tile,railBuildings:buildings,railExclude:{street,grove,planted:[],forest:[]}}
    }
  }
  return {...site,tiles,rail:adjacent?{...rail,adjacent}:rail}
}

/** 站外地形覆盖站心前后各约 500 米。一座地面站的两端也可能分别接入桥梁。 */
function stationSection(rail:SurfaceRail,distance:number,back=false) {
  const line=byId[rail.line]
  const stop=line.stations[rail.station]
  const center=surveyAt(rail.line,rail.station)
  const next=rail.station+Math.sign(distance)
  const other=line.stations[next]
  let meters=Math.abs(distance)
  if(other && distance!==0){
    const span=surveyAt(rail.line,next)-center
    meters*=(other.at-stop.at)/span
  }
  const kind=trackStructure(rail.line,center+distance,back)
  return stationStructure(kind,stop.type,meters-carLength(line)*line.cars*.5)
}

export function stationBridge(rail:SurfaceRail,distance:number,back=false) {
  return stationSection(rail,distance,back)==='elevated'
}

export function stationGap(rail:SurfaceRail,distance:number){
  const at=surveyAt(rail.line,rail.station)+distance
  const measured=pairedGap(rail.line,at)
  if(measured!==undefined)return measured
  const line=byId[rail.line]
  if(line.stations[rail.station].right)return 4.5
  const half=(carLength(line)*line.cars+21)*.5
  return 4.5+7.7*smooth((half+175-Math.abs(distance))/140)
}

/** 相邻桥段共用同一个外轨端点。分幅段不可把宽度几十米的两线之间误当作实体桥面。 */
export function returnRows(rail:SurfaceRail,rows:Center[]){
  return rows.map(([x,y,z,offset],i):Center=>{
    const a=rows[Math.max(0,i-1)],b=rows[Math.min(rows.length-1,i+1)]
    const yaw=Math.atan2(a[0]-b[0],a[2]-b[2])
    const gap=stationGap(rail,offset)
    return [x-gap*Math.cos(yaw),y,z+gap*Math.sin(yaw),offset]
  })
}

/** 按两侧梁外缘逐段测高，再沿轨道接坡，站台范围保持水平。 */
export function stationViaduct(rail:SurfaceRail,tiles:Record<string,GeoTile>){
  const line=byId[rail.line]
  if(line.kind==='tram'){
    const plan=stationTrams(tiles).find(p=>p.line===rail.line)
    if(plan)return tramRows(tiles,plan,rail.rows)
  }
  const station=line.stations[rail.station]
  const elevated=station.type==='elevated'
  if(!elevated && !rail.fitTerrain && !rail.rows.some(row=>stationBridge(rail,row[3]) || stationBridge(rail,row[3],true)))return rail.rows
  const half=((line.carLength??CAR_LENGTH)*line.cars+21)*.5
  const rows=rail.rows.map(row=>[...row] as Center)
  const other=returnRows(rail,rows)
  if(!elevated){
    const [x,y,z]=rows.find(row=>row[3]===0)!
    const offset=terrainHeight(tiles,x,z)+(line.kind==='tram'?.63:1.5)-y
    for(const row of rows)row[1]+=offset
  }
  let platform=-Infinity
  for(let i=1;i<rows.length;i++){
    const a=rows[i-1],b=rows[i]
    const dx=a[0]-b[0],dz=a[2]-b[2]
    const length=Math.hypot(dx,dz)
    if(length<.01)continue
    const d=Math.abs(a[3]+3)
    const position=(a[3]+b[3])*.5
    const gap=stationGap(rail,position)
    const split=separateBeams(line.id,surveyAt(line.id,rail.station)+position)
    const bridge=stationBridge(rail,position) || stationBridge(rail,position,true)
    let upper=-Infinity
    for(const t of [0,.5,1]){
      const x=a[0]-dx*t,z=a[2]-dz*t
      if(split){
        for(const [u,v] of [[a,b],[other[i-1],other[i]]]){
          for(let offset=-2.5;offset<=2.5;offset++){
            const px=u[0]+(v[0]-u[0])*t+dz*offset/length
            const pz=u[2]+(v[2]-u[2])*t-dx*offset/length
            upper=Math.max(upper,terrainHeight(tiles,px,pz))
          }
        }
        continue
      }
      for(let lateral= -gap-2.45;lateral<=2.5;lateral+=1){
        upper=Math.max(upper,terrainHeight(tiles,x+dz*lateral/length,z-dx*lateral/length))
      }
    }
    const minimum=bridge?(line.kind==='tram'?6.32:7.78):line.kind==='monorail'?2.15:.83
    const needed=upper+minimum
    a[1]=Math.max(a[1],needed)
    b[1]=Math.max(b[1],needed)
    if(d<=half+9)platform=Math.max(platform,a[1],b[1])
  }
  // 站台两端零坡度，其余区段每米高差不超过 5.6 厘米。
  for(const direction of [1,-1]){
    for(let i=direction===1?1:rows.length-2;i>=0 && i<rows.length;i+=direction){
      const a=rows[i-direction],b=rows[i]
      const flat=Math.max(Math.abs(a[3]),Math.abs(b[3]))<=half+6
      // 两幅桥共用轨顶标高，按弯道内侧较短的一段限制坡度。
      const p=other[i-direction],q=other[i]
      const run=Math.min(Math.hypot(a[0]-b[0],a[2]-b[2]),Math.hypot(p[0]-q[0],p[2]-q[2]))
      const step=flat?0:.056*run
      b[1]=Math.max(b[1],a[1]-step,flat?platform:-Infinity)
    }
  }
  return rows
}

/** 只为实际接上露天段的洞口放样，站区裁切边和运营终点保留原状。 */
export function stationMouths(rail:SurfaceRail,rows:Center[],other=returnRows(rail,rows)){
  const line=byId[rail.line]
  const at=surveyAt(rail.line,rail.station)
  const end=surveyAt(rail.line,line.stations.length-1)
  const platform=(carLength(line)*line.cars+21)*.5
  const plans:StationMouth[]=[]
  for(const direction of [-1,1]){
    for(const back of [false,true]){
      const lane=back?other:rows
      let i=direction===1?lane.length-1:0
      // 花石沟的一段测线延伸到地下，金鳌山两股道的洞门相隔约 60 米。
      while(lane[i-direction] && stationSection(rail,(lane[i][3]+lane[i-direction][3])*.5,back)==='tunnel'){
        i-=direction
      }
      const tip=lane[i],inside=lane[i-direction]
      if(!inside || tip[3]*direction<=0)continue
      const meter=at+tip[3]
      if(meter<0 || meter>end || trackStructure(line.id,meter+direction*7,back)!=='tunnel')continue
      const split=separateBeams(line.id,meter) || stationGap(rail,tip[3])>16
      if(back && !split)continue
      const dx=tip[0]-inside[0],dz=tip[2]-inside[2]
      const yaw=Math.atan2(-dx,-dz)
      const gap=split?0:stationGap(rail,tip[3])
      const shift=direction*gap*.5
      const x=tip[0]-Math.cos(yaw)*shift,z=tip[2]+Math.sin(yaw)*shift
      // 站台端墙之前的洞口用站棚过渡，避免门楣切入站台。
      const extend=Math.max(0,platform+3.5-Math.abs(tip[3]))
      // 大剧院北端的横街紧贴洞门外翼。仅收回外侧衬砌，轨道中心和洞门里程不动。
      const trim=line.id==='cq6' && line.stations[rail.station].name==='大剧院'?.26:0
      plans.push({x,y:tip[1],z,yaw,extend,gap,back,offset:tip[3],direction,trim,mono:line.kind==='monorail'})
    }
  }
  return plans
}

/** 鸟瞰中的分幅梁、护栏和独立支座。按各自的切线延展到下一测点。 */
function separateSpan(b:Batch,rail:SurfaceRail,a:Center,c:Center,back:boolean,
                      lift:number,post:boolean,platform:boolean,roads:RoadSpace){
  const offset=(a[3]+c[3])*.5
  const mode=stationSection(rail,offset,back)
  if(mode==='tunnel')return
  const x=(a[0]+c[0])*.5,z=(a[2]+c[2])*.5,y=(a[1]+c[1])*.5+lift
  const yaw=Math.atan2(a[0]-c[0],a[2]-c[2])
  const dist=Math.hypot(a[0]-c[0],a[2]-c[2])
  const pitch=Math.atan2(c[1]-a[1],dist)
  const length=Math.hypot(dist,c[1]-a[1])+.18
  b.at(x,y,z,yaw,1,pitch)
  const mono=byId[rail.line].kind==='monorail'
  if(mono){
    b.box(0xb4b6ae,0,-.754,0,.848,1.51,length)
    for(const side of [-1,1])b.box(0x52667c,side*.44,-.64,0,.088,.084,length)
  }else{
    b.box(0xb1b5b1,0,-.52,0,4.72,.88,length)
    b.box(0x909a99,0,-1.12,0,3.54,.67,length)
    b.box(0x756b61,0,-.088,0,3.54,.12,length)
    for(const side of [-1,1]){
      b.box(0xc5c6c5,side*.718,.01,0,.117,.119,length)
      if(!platform || side===(back?-1:1))b.box(0xc4cdcc,side*2.08,.29,0,.32,.78,length)
    }
  }
  if(!mono && byId[rail.line].city!=='qd'){
    b.box(0x3e4543,0,5.08,0,.05,.05,length)
    if(post && !platform){
      const direction=back?-1:1
      b.pole(0x73828b,direction*2.24,3.11,0,.158,6.278)
      b.box(0x38414a,direction*1.12,5.92,0,2.52,.118,.128)
    }
  }
  if(mode==='ground'){
    const h=Math.max(1.22,y-roads.elevation(x,z)+1)
    b.box(0x9d9480,0,-.92-h*.5,0,4.72,h,length+.21)
    return
  }
  if(!post || platform)return
  const frame=new RailFrame(x,z,yaw,y)
  b.at(x,y,z,yaw)
  const columns=pierColumns(value=>{
    const p=frame.local(value,0)
    return roads.occupied(p.x,p.z,y,1.81)
  })
  if(!columns.length)return
  const left=Math.min(-1.83,...columns.map(p=>p-1.42))
  const right=Math.max(1.83,...columns.map(p=>p+1.42))
  b.box(0xb7bcb9,(left+right)*.5,mono?-1.98:-1.72,0,right-left,.92,2.178)
  for(const side of columns){
    const h=roads.columnDepth(frame,side,1.72,18)
    b.box(0x909a9f,side,-1.72-h*.5,0,2.41,h,2.06)
  }
}

/** 同时供站区建模和道路净空校核使用。高度含车站落在地面或高架后的整体位移。 */
export function stationAltitude(rail:SurfaceRail,rows:Center[],tiles:Record<string,GeoTile>){
  const center=rows.findIndex(r=>r[3]===0)
  const [x,y,z]=rows[center]
  const grade=terrainHeight(tiles,x,z)
  const line=byId[rail.line]
  const station=line.stations[rail.station]
  const tram=line.kind==='tram'
  const deck=stationBridge(rail,0)
  const surveyed=rows!==rail.rows
  const altitude=deck?Math.max(y,grade+8):surveyed?y:tram?grade+.63:Math.max(y,grade+1.5)
  const heading=Math.atan2(rows[center-1][0]-rows[center+1][0],rows[center-1][2]-rows[center+1][2])
  const len=(line.carLength??CAR_LENGTH)*line.cars+21
  const gap=stationGap(rail,0)
  const transfer=liujiaStation(line.id,surveyAt(line.id,rail.station))
  const width=transfer?liujiaOuterGap+5:station.right?20.4:gap+5
  return {x,z,heading,len,gap,width,transfer,grade,tram,deck,surveyed,altitude,lift:altitude-y}
}

export function overground(m:Materials,rail:SurfaceRail,tiles:Record<string,GeoTile>,parent:T.Object3D,
  tracksOnly=false,layers?:Map<GeoTile,T.ShaderMaterial>):T.Vector3 {
  if(rail.adjacent && !tracksOnly)overground(m,rail.adjacent,tiles,parent,true,layers)
  const b=new Batch(m)
  const rows=stationViaduct(rail,tiles)
  const other=returnRows(rail,rows)
  const line=byId[rail.line]
  const station=line.stations[rail.station]
  const {x:sx,z:sz,heading,len,gap,width,transfer,grade,tram,deck,surveyed,altitude,lift}=stationAltitude(rail,rows,tiles)
  if(tram && stationTrams(tiles).length){
    stationTramModels(m,tiles,parent)
    return new T.Vector3(sx,altitude+3.82,sz)
  }
  const half=len*.5
  const roads=surveyed?RoadSpace.forStation(tiles):undefined
  const color=line.id==='dl12'?0x473e92:line.color
  const stationAt=surveyAt(line.id,rail.station)
  const twin=transfer || line.id==='cq18' && stationAt===jinaoshanStation
  const stacked=sharedRoads(tiles)
  const upper=stacked && rail.line==='cq10'
  if(upper){
    const bridge=new T.Group()
    bridge.name='曾家岩合建桥'
    const frame=new Batch(m)
    zengjiayanBridge(frame,tiles,stacked,rows,lift,layers)
    frame.finish(bridge)
    parent.add(bridge)
  }
  for(let i=1;i<rows.length;i++){
    const [xa,ha,za,d]=rows[i-1]
    const [xb,hb,zb]=rows[i]
    const x=(xa+xb)/2,z=(za+zb)/2
    const vertical=(ha+hb)*.5+lift
    const position=(d+rows[i][3])*.5
    const section=stationSection(rail,position)
    const at=stationAt+position
    if(roads && (separateBeams(line.id,at) || section!==stationSection(rail,position,true))){
      const post=i%5===0
      const platform=Math.abs(position)<=half
      separateSpan(b,rail,rows[i-1],rows[i],false,lift,post,platform,roads)
      separateSpan(b,rail,other[i-1],other[i],true,lift,post,platform,roads)
      continue
    }
    if(section==='tunnel')continue
    const bridge=section==='elevated'
    const gap=stationGap(rail,position)
    const yaw=Math.atan2(xa-xb,za-zb)
    const distance=Math.hypot(xb-xa,zb-za)
    const pitch=Math.atan2(hb-ha,distance)
    const size=Math.hypot(distance,hb-ha)+.19
    b.at(x,vertical,z,yaw,1,pitch)
    if(line.kind!=='monorail')b.box(bridge?0xa1a6a4:0x736e62,-gap*.5,-.69,0,gap+(tram && bridge?6.24:4.37),1.14,size)
    for (const shift of [0,-gap]){
      if(line.kind==='monorail'){
        b.box(0xb4b6ae,shift,-.754,0,.848,1.51,size)
        for(const side of [-1,1])b.box(0x52667c,shift+side*.44,-.64,0,.088,.084,size)
        continue
      }
      b.box(0x756b61,shift,-.088,0,3.54,.12,size)
      for(const side of [-1,1]) {
        b.box(0xc5c6c5,shift+side*.718,.01,0,.117,.119,size)
      }
      if(line.city!=='qd')b.box(0x3e4543,shift,5.08,0,.061,.061,size)
    }
    for(const dir of [-1,1]){
      const ox=dir<0?-gap-2.03:2.03
      if(tram && bridge){
        const outer=ox+dir*.94
        b.box(0xc3cbc7,outer-dir*.51,-.034,0,1.07,.15,size)
        b.box(0x668d80,outer,.64,0,.098,1.16,.116)
        for(const y of [.23,1.19])b.box(0x659082,outer,y,0,.09,.095,size)
      }
      if(!tram && line.kind!=='monorail' && Math.abs(d+3)>half){
        b.box(0xd0d5d5,ox,.247,0,.247,.665,size)
        if(line.city!=='qd' && i%5===0){
          b.pole(0x73828b,ox,3.11,0,.158,6.278)
          b.box(0x38414a,ox-dir*1.126,5.92,0,2.52,.118,.128)
        }
      }
    }
    if(roofAt(line.id,at) && !station.enclosedHall){
      const cover=gap+(station.right && Math.abs(position)<half+12?17.2:6.62)
      b.box(0xd0d8d6,-gap*.5,7.16,0,cover,.26,size)
      for(const sign of [-1,1]){
        const x=-gap*.5+sign*cover*.5
        b.box(0x899da1,x,3.37,0,.25,7.49,.22)
        b.box(0x9eaeb0,x,3.52,0,.09,7.02,size,m.glass)
      }
    }
    // 路堤即使很高也不应透空。沿轨道用短墙落到地表，侧站台下方适当放宽。
    if(!bridge && !tram){
      const width=gap+(station.right && Math.abs(position)<half?16.1:3.88)
      const base=terrainHeight(tiles,x,z)
      const height=Math.max(.56,vertical-base+1.23)
      const top=line.kind==='monorail'?-1.42:-.74
      b.box(0x99978c,-gap*.5,top-height*.5,0,width,height,size+.07)
    }
    if (bridge && !upper && i%5===0 && Math.abs(d)>half){
      b.at(x,vertical,z,yaw)
      const center=-gap*.5
      const point=(offset:number)=>[x+(center+offset)*Math.cos(yaw),z-(center+offset)*Math.sin(yaw)] as const
      const columns=roads?pierColumns(offset=>roads.occupied(...point(offset),vertical,1.81)):[0]
      if(!columns.length)continue
      const left=Math.min(-gap*.5-1.3,...columns.map(p=>p-1.4))
      const right=Math.max(gap*.5+1.3,...columns.map(p=>p+1.4))
      const beam=line.kind==='monorail'?-1.98:-1.69
      const frame=new RailFrame(x,z,yaw,vertical)
      for(const offset of columns){
        const ground=terrainHeight(tiles,...point(offset))
        const fallback=Math.max(2,vertical-ground+beam+1.55)
        const height=roads?.columnDepth(frame,center+offset,-beam,fallback)??fallback
        b.box(0x909a9f,center+offset,beam-height*.5,0,2.41,height,2.06)
      }
      b.box(0xb7bcb9,center+(left+right)*.5,beam,0,right-left,.92,2.178)
    }
  }
  stationPortals(m,tiles,parent,stationMouths(rail,rows,other),lift,roads,layers)
  if(tracksOnly && !stacked){
    b.finish(parent)
    return new T.Vector3(sx,altitude,sz)
  }
  b.at(sx,altitude,sz,heading)
  const mid=-gap*.5
  const depth=altitude-grade
  if(tram){
    for(const dir of [-1,1]){
      const x=mid+dir*6.034
      b.box(0xc5c1b6,x,.118,0,4.387,.285,len-7)
      b.box(0xf4ca45,x-dir*1.844,.267,0,.146,.039,len-7)
      for(const side of [-1,1])b.pole(0x515e69,x+dir*1.748,1.883,side*3.413,.141,3.55)
      b.box(0xdbede7,x+dir*.622,3.66,0,3.153,.209,7.828)
      b.box(color,x-dir*.932,3.52,0,.141,.277,7.832)
    }
    b.finish(parent)
    return new T.Vector3(sx,altitude+3.82,sz)
  }
  if(line.id==='cq2' && station.name==='李子坝')liziba(b,mid,0)
  if(station.enclosedHall)enclosedHall(b,mid,0,len+17)
  if(transfer){
    const hall=new Batch(m)
    const outer=rail.line==='cq6b'
    liujiaHall(hall,outer?'cq6b':'cq6',mid,0,outer?1:-1,line.color,true)
    const frame=new RailFrame(sx,sz,heading,altitude)
    const structure=hall.finish(new T.Group())
    frame.place(structure)
    parent.add(structure)
  }else if(stacked && roads){
    if(upper)b.box(0x9ca8a7,mid,-1.71,0,20.72,.8,len)
    else riversideStation(b,roads,new RailFrame(sx,sz,heading,altitude),mid,len)
  }else if(deck && rail.streetHall){
    openStationHall(b,rail.streetHall,mid,color)
  }else if (deck) {
    b.box(0xa6adac,mid,-depth*.5-.39,0,width-2.2,depth+.44,len*.7)
    for(const side of [-1,1]) {
      const col=mid+side*(width*.5-1.021)
      b.box(0x27495c,col,-depth*.42,0,.254,depth*.53,len*.677,m.metal)
      for(let z=-len*.32;z<len*.337;z+=3.33) b.box(0xcbcfcf,col+side*.131,-depth*.427,z,.106,depth*.55,.125)
      // 站外道路一侧的入口雨棚。用站线色封边和连续天窗分清雨棚与地面铺装。
      const cover=col+side*2.18
      b.box(0xb9c9cc,cover,-depth+4.31,0,5.171,.39,11.88)
      b.box(color,cover+side*2.55,-depth+4.27,0,.089,.29,11.81)
      b.box(0x648999,cover,-depth+4.534,0,3.98,.082,10.94)
      for(let rib=-3;rib<=3;rib++){
        b.box(0xd3dbdb,cover,-depth+4.604,rib*1.78,4.14,.083,.105)
      }
      b.box(0x284858,col+side*.411,-depth+1.97,0,.27,4.2,10.15)
    }
  }
  const island=transfer?liujiaBetween-2*PLATFORM_EDGE:islandWidth
  const inset=(station.right?-1:1)*(PLATFORM_EDGE+island*.5)
  const decks=twin?[-inset,-gap+inset]:station.right?[-gap-4.81,4.81]:[mid]
  for(const x of decks){
    const platformWidth=twin?island:station.right?6.48:gap-3.26
    b.box(0xd0cfc8,x,.448,0,platformWidth,1.246,len)
    for(let i=0;i<12;i++){
      const z=-half+4.1+(len-8.2)*i/11
      b.box(0xcbd6d6,x,3.49,z,.451,4.94,.473)
      b.box(0x627684,x,5.825,z,platformWidth+.718,.315,.24)
    }
    for(const s of [-1,1]){
      const boundary=x+s*(platformWidth/2-.45)
      b.box(0xe9c748,boundary,1.109,0,.179,.064,len)
      b.box(color,x+s*(platformWidth*.5+.336),6.211,0,.132,.529,len+.76)
    }
    b.box(0xe6e9e9,x,6.289,0,platformWidth+.6,.372,len+.81)
    for(let j=0;j<7;j++) b.box(0xbcc9cc,x+platformWidth*(j/6-.5),6.523,0,.122,.116,len+.09)
    if(station.right && !transfer && !station.enclosedHall){
      const edge=x+Math.sign(x)*(platformWidth*.5-.069)
      b.box(0x79a9b5,edge,2.55,0,.105,3.24,len,m.glass)
    }
  }
  if(!station.enclosedHall){
    // 站房上方的横向雨棚。彩色檐带和天窗沿车站轴线排布，俯视时能分辨下方轨道朝向。
    const canopy=Math.min(31,len*.4)
    b.box(0xb0bec3,mid,6.581,0,width+.44,.66,canopy)
    b.box(color,mid,6.738,0,width+.6,.29,canopy+.26)
    for(const side of [-1,1]){
      const strip=mid+side*width*.239
      b.box(0x788b91,strip,6.981,0,width*.226,.161,canopy*.76)
      b.box(0x5d8494,strip,7.088,0,width*.198,.092,canopy*.74)
      for(let i=-4;i<=4;i++)b.box(0xc8d3d4,strip,7.182,canopy*i*.085,width*.226,.11,.147)
    }
    for(let i=-3;i<=3;i++)b.box(0xc5cfd0,mid+i*width*.035,6.939,0,.082,.084,canopy-.11)
  }
  b.finish(parent)
  return new T.Vector3(sx+Math.cos(heading)*mid,altitude+6.6,sz-Math.sin(heading)*mid)
}
