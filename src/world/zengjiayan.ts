/** 曾家岩站外的钢桁架、公路隧道与桥墩。道路和轨道仍由原有绘制器连续铺设。 */
import type {ShaderMaterial} from 'three'
import {Batch} from './primitives'
import {groundAt,terrainHeight,type GeoTile} from './street-projection'
import {backfill,buildingsNearMouth} from './station-portals'
import {raisedStreetIndices} from './station-roads'
import type {Road} from './roads'
import {roadPose} from './road-flow'
import {RailFrame} from './track'
import {RoadSpace,pierColumns} from './viaduct'

type Tiles=Record<string,GeoTile>
type Rows=[number,number,number,number][]
type Point={x:number;y:number;z:number}
const steel=0x78979e
const chord=0x577984

export function sharedRoads(tiles:Tiles){
  const decks=tiles['14-13041-6782']?.stationDecks
  if(decks?.[0]?.overpass?.way===907042296)return decks
}

/** 两幅公路、步道和下层轨道的分段位置不同，用同一南北坐标取得四条线的位置。 */
function along(points:Point[],z:number){
  const i=points.findIndex(p=>p.z>=z)
  if(i===0)return points[0]
  if(i<0)return points[points.length-1]
  const a=points[i-1],b=points[i]
  const t=(z-a.z)/(b.z-a.z)
  return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,z}
}

function girder(batch:Batch,color:number,a:Point,b:Point,width:number,height:number){
  const dx=b.x-a.x,dz=b.z-a.z,dy=b.y-a.y
  const length=Math.hypot(dx,dy,dz)
  const yaw=Math.atan2(-dx,-dz)
  batch.at((a.x+b.x)*.5,(a.y+b.y)*.5,(a.z+b.z)*.5,yaw,1,Math.asin(dy/length))
  batch.box(color,0,0,0,width,height,length+.08)
  batch.at()
}

function highwayMouth(batch:Batch,road:Road,tiles:Tiles,first:boolean,streets:RoadSpace,
  layers?:Map<GeoTile,ShaderMaterial>){
  const head=roadPose(road,first?0:road.points.at(-2)!*.01,0)
  const north=head.z<0
  const direction=first?-1:1
  const yaw=Math.atan2(-direction*head.dx,-direction*head.dz)
  const frame=new RailFrame(head.x,head.z,yaw,head.y)
  const half=road.width*.5+.48
  // 北岸短引桥继续到刘家台隧道。南岸明洞提前包住最后一跨，原路面一直铺到测绘端点。
  const start=north?12:-12.5
  const inside=north?19.2:18.3
  const end=start+inside
  batch.at(head.x,head.y,head.z,yaw)
  const low=(x:number,d:number)=>{
    const point=frame.local(x,0,-d)
    return Math.min(-.84,terrainHeight(tiles,point.x,point.z)-head.y-.57)
  }
  batch.box(0x515e64,0,-.17,-end*.5,road.width,.34,end+.12)
  batch.box(0x8e9b9d,0,-.82,-end*.5,2*half,1.02,end+.11)
  for(let d=0;d<end;d+=3.8){
    const length=Math.min(3.84,end-d+.09)
    const foot=Math.min(low(-half,d),low(half,d),low(-half,d+length),low(half,d+length))
    if(foot< -1.12)batch.box(0x909a96,0,(foot-1.04)*.5,-d-length*.5,2*half-.66,-foot-1.04,length)
    batch.box(0xefe9d8,0,.027,-d-length*.51,.094,.035,length*.48,batch.m.flat)
  }
  for(const sign of [-1,1]){
    const x=sign*half
    if(north){
      batch.box(0xb7bdb9,x-sign*.14,.14,-start*.5,.41,.69,start+.26)
      batch.box(0x657879,x-sign*.14,.7,-start*.5,.126,.29,start+.3)
    }
    batch.box(0xbcc4be,x,2.14,-start-inside*.5,.88,7.68,inside+.11)
    batch.box(0x82918d,x+sign*.21,2.26,-start+.23,1.14,7.92,.94)
    // 翼墙从车道两侧逐渐张开，明洞与背后的坡体形成连续的挡面。
    for(let i=0;i<5;i++){
      const d=start-2.2+i*.95
      const u=x+sign*(.86+i*.85)
      const foot=low(u,d)
      const top=1.84+i*.89
      batch.box(0x919e99,u,(foot+top)*.5,-d,1.36,top-foot,1.5,batch.m.lit,-sign*.69)
      batch.box(0xbac4b9,u,top+.04,-d,1.43,.17,1.56,batch.m.lit,-sign*.69)
    }
    batch.box(0x697975,x-sign*.99,5.08,-start-.24,2.01,.57,1.41,batch.m.lit,0,0,sign*.67)
    batch.box(0xe4f3d9,x-sign*.52,4.76,-start-inside*.5,.18,.16,inside,batch.m.flat)
    for(let i=0;i<6;i++)batch.box(i%2?0x303738:0xf8c246,x+sign*.09,.12+i*.35,-start+.744,.72,.35,.08)
    // 抬高的车道信号与两条车道对齐，从桥面能辨认两孔隧道的入口。
    const lane=sign*1.52
    batch.box(0x25383d,lane,5.44,-start+1.02,1.08,.87,.17)
    batch.box(0x71edb0,lane,5.51,-start+1.12,.114,.48,.052,batch.m.flat)
    for(const side of [-1,1]){
      batch.box(0x71edb0,lane+side*.131,5.33,-start+1.12,.11,.39,.052,batch.m.flat,0,0,-side*.79)
    }
  }
  batch.box(0x9ca9a5,0,5.97,-start-inside*.5,2*half+1.05,1.,inside+.7)
  batch.box(0x81979a,0,6.34,-start+.31,2*half+1.55,.59,1.3)
  batch.box(0x405c65,0,6.03,-start+.895,2*half+1.28,.151,.22)
  batch.box(0xd0d5c9,0,6.634,-start+.31,2*half+1.64,.146,1.39)
  batch.box(0x19262c,0,2.7,-end+.05,2*half,5.68,.12,batch.m.flat)
  batch.at()
  // 南岸的两孔分别靠近横街和地铁出入口，北岸为并排双孔。与车站地表共用影像。
  const locate=(u:number,d:number)=>frame.local(u,0,-start-d)
  const ground=(u:number,d:number)=>{
    const p=locate(u,d)
    return terrainHeight(tiles,p.x,p.z)-head.y
  }
  const center=locate(0,inside)
  const tile=Object.values(tiles).find(t=>groundAt(t,center.x,center.z)!==undefined)
  if(!tile)return
  const reach=north?18:road.overpass?.way===907042296?5.3:12.1
  const outer=half+.47
  const origin=locate(0,0)
  const houses=buildingsNearMouth(tiles,origin.x,origin.z,yaw,inside+reach,outer+15)
  const margin=(sign:number,d:number)=>{
    const middle=north && sign===(head.x<0?1:-1)
    const facingOther=!north && sign===(road.overpass?.way===907042296?-1:1)
    let limit=middle?3.21:facingOther?Math.min(11,3.8+d*.37):13.7
    for(const house of houses){
      if(d<house.near-2.1 || d>house.far+2.1)continue
      const wall=sign<0?-house.right:house.left
      if(wall>0)limit=Math.min(limit,Math.max(.02,wall-outer-1.28))
    }
    for(let i=0;i<limit+1.5;i+=.5){
      const p=locate((outer+i)*sign,d)
      if(streets.occupied(p.x,p.z,head.y,1.35))return Math.max(.02,i-1.45)
    }
    return limit
  }
  backfill(batch,ground,locate,tile,layers?.get(tile)??batch.m.lit,head.y,outer,inside,reach,margin,true)
}

export const sharedPierZ=[-414,-325,-55,63]

export function zengjiayanBridge(batch:Batch,tiles:Tiles,roads:Road[],rail:Rows,lift:number,
  layers?:Map<GeoTile,ShaderMaterial>){
  const [west,east,walk]=roads.map(road=>{
    const nodes:Point[]=[]
    for(let j=0;j<road.points.length;j+=5){
      const p=road.points
      nodes.push({x:p[j]*.01,y:p[j+1]*.01,z:p[j+2]*.01})
    }
    return nodes.sort((a,b)=>a.z-b.z)
  })
  const lower=rail.map(([x,y,z])=>({x,y:y+lift,z})).sort((a,b)=>a.z-b.z)
  const section=(z:number)=>{
    const a=along(west,z),b=along(east,z)
    const x=(a.x+b.x)*.5
    const y=(a.y+b.y)*.5
    const base=along(lower,z).y-2.67
    const foot=along(walk,z)
    // 北岸步道逐渐靠近公路桥缘，东桁片向内跟随，保留步道内侧的通行宽度。
    const eastChord=Math.min(x+11.54,foot.x-1.82)
    return {x,y,z,base,foot,eastChord}
  }
  const ends=[-476,...sharedPierZ,83]
  for(let k=1;k<ends.length;k++){
    const length=ends[k]-ends[k-1]
    const divisions=Math.ceil(length/12.5)
    let a=section(ends[k-1])
    for(let j=1;j<=divisions;j++){
      const b=section(ends[k-1]+j*length/divisions)
      // 合建桥的梁板在两个道路面以下。护栏与车道标线属于各自的铺装。
      girder(batch,0x87999d,{...a,y:a.y-.71},{...b,y:b.y-.71},23.62,.79)
      girder(batch,0x8e9b96,{...a,y:a.base},{...b,y:b.base},14.42,.84)
      batch.box(steel,a.x,a.y-1.42,a.z,24.26,.62,.7)
      batch.box(chord,a.x,a.base-.46,a.z,24.26,.82,.83)
      for(const sign of [-1,1]){
        const left=sign<0?a.x-11.54:a.eastChord
        const right=sign<0?b.x-11.54:b.eastChord
        const base={x:left,y:a.base,z:a.z}
        const top={x:left,y:a.y-1.36,z:a.z}
        const nextBase={x:right,y:b.base,z:b.z}
        const nextTop={x:right,y:b.y-1.36,z:b.z}
        girder(batch,chord,base,nextBase,.73,.92)
        girder(batch,steel,top,nextTop,.74,.92)
        girder(batch,steel,base,top,.61,.66)
        girder(batch,steel,j%2?base:top,j%2?nextTop:nextBase,.5,.56)
      }
      // 东侧过江步道沿独立轴线布置，三角托架从下层桁架外侧向外伸出。
      const bracket={x:a.foot.x-1.58,y:a.foot.y-1.14,z:a.z}
      if(a.z> -453 && a.z<78){
        // 斜撑落在步道内缘以外，托梁从板下横向挑出，避开斜撑穿过人行面的情形。
        girder(batch,steel,{x:a.x+7,y:a.base,z:a.z},bracket,.55,.65)
        girder(batch,chord,{x:a.eastChord,y:a.y-1.37,z:a.z},bracket,.37,.45)
        girder(batch,steel,bracket,{...bracket,x:a.foot.x+1.01},.68,.64)
      }
      a=b
    }
  }
  for(const z of sharedPierZ){
    const {x,base}=section(z)
    batch.box(0x829491,x,base-1.5,z,25.39,2.1,4.21)
    for(const sign of [-1,1]){
      const center=x+sign*8.15
      let foot=Infinity
      for(const dx of [-1.77,1.77])for(const dz of [-1.9,1.9]){
        foot=Math.min(foot,terrainHeight(tiles,center+dx,z+dz)-1.12)
      }
      const top=base-1.97
      const height=top-foot
      batch.box(0x9caaa8,center,(foot+top)*.5,z,3.54,height,3.8)
      batch.box(0x7d8f8e,center,foot+1.75,z,4.57,3.5,4.72)
      batch.box(0xb9c2bd,center,top-.69,z,4.06,1.62,4.04)
    }
  }
  // 两幅分开后的南岸短引桥不再横跨轨道，分别落到自己的桥台。
  const lowerStreets=RoadSpace.forStation(Object.fromEntries(Object.entries(tiles).map(([key,tile])=>{
    const elevated=raisedStreetIndices(tile)
    return [key,{...tile,r:tile.r.filter((_,index)=>!elevated.has(index))}]
  })))
  for(const road of roads.slice(0,2)){
    const nodes=road===roads[0]?west:east
    const p=along(nodes,113)
    const floor=terrainHeight(tiles,p.x,p.z)-1.42
    const top=p.y-1.28
    batch.pole(0x91a3a0,p.x,(floor+top)*.5,p.z,2.28,top-floor)
    batch.box(0xa8b5b0,p.x,top-.38,p.z,5.86,1.17,2.2)
    highwayMouth(batch,road,tiles,true,lowerStreets,layers)
    highwayMouth(batch,road,tiles,false,lowerStreets,layers)
  }
  batch.at()
}

/** 2 号线站台跨在两幅滨江路上。保留通车的开口，横梁在两侧路缘外落墩。 */
export function riversideStation(batch:Batch,roads:RoadSpace,frame:RailFrame,mid:number,len:number){
  batch.at(frame.x,frame.y,frame.z,frame.yaw)
  batch.box(0xa6b2ae,mid,-2.14,0,21.04,1.1,len)
  for(let j=-2;j<=2;j++){
    const z=j*len*.188
    const posts=pierColumns(x=>{
      const p=frame.local(mid+x,0,z)
      return roads.occupied(p.x,p.z,frame.y,1.91)
    })
    if(!posts.length)continue
    const left=Math.min(-10.52,...posts.map(x=>x-1.37))
    const right=Math.max(10.52,...posts.map(x=>x+1.37))
    batch.box(0x98a7a5,mid+(left+right)*.5,-3.15,z,right-left,1.36,2.54)
    for(const x of posts){
      let foot=Infinity
      for(const u of [-1.21,1.21])for(const v of [-1.04,1.04]){
        const ground=frame.local(mid+x+u,0,z+v)
        foot=Math.min(foot,roads.elevation(ground.x,ground.z)-frame.y-.85)
      }
      if(foot< -3)batch.box(0x99a6a4,mid+x,(foot-3)*.5,z,2.41,-3-foot,2.06)
    }
  }
}
