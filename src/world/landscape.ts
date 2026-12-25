import {softenBanks} from './terrain-grid'
import {applyStreetPlan,streetTerrain,type StreetPlan} from './road-plan'
import {buildSlopeWalls,masonry} from './slope-wall'
import {tunnelBank} from './tunnel-bank'
import * as T from 'three'
import { type Options } from '../game/fleet'
import { Batch, Materials, mix, release, randomSeed } from './primitives'
import { concrete, facade } from './textures'
import { exteriorPlots } from './building-plots'
import { streetFronts } from './street-front'
import {buildStreetGrounds} from './street-grounds'
import { depotWall, hallRoof, hallWall, panelRoof } from './transport-hall'
import { vegetation } from './vegetation'
import { PineStand } from './pine-stands'
import { CityStand } from './chongqing-trees'
import { retainingWall,terraceBed } from './terrace'
import { Traffic } from './traffic'
import { transferredLanes } from './tram-routes'
import { attachWallShades,WallShadeQueue } from './ground-shade'
import { NO_OVERHEAD,NO_ROADSIDE_FENCE,RoadSpace } from './viaduct'
import tramLighting from './tram-lighting.json'
import { riverWater,type UnderWater } from './river-city'
import { TrackClearance } from './clearance'
import type { ProgramWarmup } from './program-warmup'
import { buildStreets, type Road } from './roads'
import {roadDecks} from './road-overpasses'
import {connectWalkway} from './liujiaping'
import {buildCrossingRails} from './railway-bridges'
import {buildCrossingStation} from './niujiaotuo-hall'
import {buildBerths} from './berths'
import {DistantStreets} from './distant-streets'
import {bridgeNeighbors,denseDistrict,StreetStream,type StreetChanges,WHOLE_STREET_BLOCK} from './street-stream'
import {buildRoofCourts} from './roof-courts'
import { groundMaterial, Relief } from './relief'
import { compressed, districtData, inflated } from './street-data'
import type { StationAtlas } from './station-atlas'
import { groundAt,type GeoTile,type TramVerge } from './street-projection'
import type { Track } from './track'

type Day=Options['day']
type Tile = GeoTile
interface DistrictMap {
  tiles:Record<string,Tile>
  mountains:Record<string,number[]>
  roads?:Road[]
  tramLanes?:StreetPlan['tramLanes']
}

export const lightPresets = {
  sun: {sky:0xffffff, fog:0xc9e7fa, upper:0xebf6ff,lower:0x9ca8bc,fill:2.08,direct:2.58,sun:0xfff1d6},
  dusk: {sky:0xffbe9a, fog:0xf3b8a1, upper:0xffdfd1,lower:0x9e99ac,fill:1.75,direct:2.1,sun:0xffb76a},
  night: {sky:0x223861, fog:0x223555, upper:0x9db6ed,lower:0x626e96,fill:1.18,direct:.7,sun:0xbad7ff},
}

const districtLoads=new Map<string,Promise<DistrictMap>>()
async function tramDistricts(line:string,scene:Promise<DistrictMap>){
  const shades=inflated(`/api/tram-shade/${line}.gz`).then(response=>response.arrayBuffer())
    .catch(error=>console.warn('建筑阴影未载入，沿途实时计算',error))
  const borders=compressed<Record<string,TramVerge>>(`/api/tram-verges/${line}.gz`)
    .catch(error=>console.warn('沿街花池未载入，保留原始植被',error))
  const [district,raw,greenery]=await Promise.all([scene,shades,borders])
  // 旧路灯如果穿过了电车道上方的净空区，保留半截灯杆会看起来像悬浮物。
  const lighting=tramLighting[line as keyof typeof tramLighting]
  if(district.roads && lighting){
    for(const [key,index] of lighting.omit)district.roads[key].points[5*index+4]|=NO_OVERHEAD
    for(const [key,from,to] of lighting.fences){
      for(let index=from;index<=to;index++)district.roads[key].points[5*index+4]|=NO_ROADSIDE_FENCE
    }
  }
  if(raw){
    try {attachWallShades(district.tiles,new Uint8Array(raw))}
    catch(error){console.warn('建筑阴影校验失败，沿途实时计算',error)}
  }
  if(greenery)for(const [key,details] of Object.entries(greenery)){
    if(district.tiles[key])district.tiles[key].verge=details
  }
  return district
}

function survey(line:string,chongqing:boolean) {
  if(!districtLoads.has(line)){
    if (districtLoads.size>=3) districtLoads.delete(districtLoads.keys().next().value!)
    const district=districtData<DistrictMap>(`/api/scenes/${line}.gz`,chongqing?line:undefined)
    const paving=compressed<StreetPlan>(`/api/paving/${line}.gz`)
      .catch(error=>console.warn('街道路面图层未载入，保留原始路网',error))
    const scene=Promise.all([district,paving])
      .then(([data,plan])=>{
        if(plan && data.roads){
          applyStreetPlan(data.roads,data.tiles,plan)
          data.tramLanes=plan.tramLanes
        }
        const details=roadDecks[line]
        if(details && data.roads){
          for(const [number,span] of Object.entries(details))data.roads[Number(number)].overpass=span
        }
        if(data.roads && (line==='cq6' || line==='cq6b'))connectWalkway(data.roads,line)
        return data
      })
    const promise=line==='dl201' || line==='dl202'?tramDistricts(line,scene):scene
    districtLoads.set(line,promise)
  }
  return districtLoads.get(line)!
}

function mesh(positions:number[],uv:number[],indices:number[],material:T.Material,colors?:number[]) {
  const geo=new T.BufferGeometry()
  geo.setAttribute('position',new T.Float32BufferAttribute(positions,3))
  if(uv.length) geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  if(colors) geo.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  const object=new T.Mesh(geo,material)
  object.receiveShadow=true
  return object
}

function terrain(key:string,tile:Tile,day:Day,m:Materials,pineBelt:boolean,chongqing:boolean,atlas?:StationAtlas) {
  const {positions:vertices,uv,indices}=streetTerrain(tile)
  const layer=key.startsWith('14-')?'places':'ortho'
  const map=atlas?.map??new T.TextureLoader().load(`/world/${layer}/${key}.jpg`)
  map.colorSpace=T.SRGBColorSpace
  map.anisotropy=4
  const material=groundMaterial(map,day,m,layer==='places'?key:'15-'+key,pineBelt,chongqing,atlas?.cover(key),layer==='ortho')
  const block=mesh(vertices,uv,indices,material)
  if(tile.roadbed || (tile.slopes && chongqing))softenBanks(block.geometry.getAttribute('normal').array as Float32Array,indices)
  block.name='地形 '+key
  atlas?.bind(key,block.geometry,material)
  return block
}

/** 岸线端点与裁剪后的地形顶点共用高度。只在水边封口，不覆盖真实岛屿。 */
function shoreWall(group:T.Group,m:Materials,bank:NonNullable<Tile['shore']>,night:boolean){
  if(!bank.edges.length)return
  const pos:number[]=[],triangles:number[]=[],colors:number[]=[],meters:number[]=[]
  const vertices=bank.points
  const along=new Map<number,number>()
  for(let i=0;i<bank.edges.length;i+=3){
    const p=bank.edges[i]*5,q=bank.edges[i+1]*5
    const level=bank.edges[i+2]*.01
    const start=pos.length/3
    // 地形三角面裁出的短边长短不一。沿共享端点累计纹理距离，水线始终位于同一高度。
    const length=.001*Math.hypot(vertices[q]-vertices[p],vertices[q+2]-vertices[p+2])
    const begin=along.get(p)??(along.has(q)?along.get(q)!-length:0)
    if(!along.has(p))along.set(p,begin)
    if(!along.has(q))along.set(q,begin+length)
    for(const j of [p,q]){
      const x=vertices[j]*.001,y=vertices[j+1]*.001,z=vertices[j+2]*.001
      const contact=level+(y>level?-.21:.015)
      // 若陆侧低于江面，朝下的窄带使用潮湿的深色水线，避免出现亮色长条。
      const high=Math.max(y,contact),low=Math.min(y,contact)
      const u=j===p?begin:begin+length
      meters.push(u,high-level,u,low-level)
      pos.push(x,high,z,x,low,z)
      const light=y>level?.95:.48
      colors.push(light,light,light*.95,.43,.53,.49)
    }
    triangles.push(start,start+2,start+1,start+2,start+3,start+1)
  }
  const wall=mesh(pos,meters,triangles,masonry(m,night),colors)
  wall.name='江岸护坡'
  group.add(wall)
}

interface Shell {
  xyz:number[]
  uv:number[]
  indices:number[]
  colors:number[]
}
function block():Shell {return {xyz:[],uv:[],indices:[],colors:[]}}

/** 外墙前的一小段实体挡土台。三面砌体与建筑勒脚合并绘制，后沿嵌进楼体九厘米。 */
function foundationApron(walls:Shell,trim:Batch,row:NonNullable<GeoTile['aprons']>[number],low:boolean){
  const [index,x,z,turn,half,reach,bottom,top]=row
  const yaw=turn*.0001,cos=Math.cos(yaw),sin=Math.sin(yaw)
  const width=half*.02,depth=reach*.01,h=(top-bottom)*.01
  const point=(u:number,v:number)=>[(x+cos*u+sin*v)*.01,(z-sin*u+cos*v)*.01]
  const outline=[point(-half,-9),point(-half,reach),point(half,reach),point(half,-9)]
  const stone=new T.Color(index%2?0xa9a397:0x9ca39e)
  for(let i=1;i<outline.length;i++){
    const [a,b]=outline[i-1],[c,d]=outline[i]
    const span=Math.hypot(a-c,b-d)
    const k=walls.xyz.length/3
    walls.xyz.push(a,bottom*.01,b,a,top*.01,b,c,top*.01,d,c,bottom*.01,d)
    walls.uv.push(0,h,0,0,span,0,span,h)
    walls.indices.push(k,k+2,k+1,k,k+3,k+2)
    for(const light of [.66,1,1,.66])walls.colors.push(light*stone.r,light*stone.g,light*stone.b)
  }
  trim.at(x*.01,top*.01,z*.01,yaw)
  trim.box(0xc9c4b8,0,-.078,(depth-.09)*.5,width+.09,.166,depth+.19)
  const edge=depth-.1
  trim.box(0x9b9b8a,0,.187,edge,width,.37,.186)
  for(const sign of [-1,1]){
    trim.box(0xc4bfaf,sign*(width*.5-.089),.432,edge*.5,.176,.874,edge+.07)
  }
  if(low){
    trim.box(0x808d83,0,.66,edge,width,.49,.138)
  }else{
    const posts=Math.ceil(width/1.76)
    for(let i=0;i<=posts;i++)trim.box(0x536663,(width-.18)*(i/posts-.5),.668,edge,.077,.62,.077)
    for(const y of [.65,.976])trim.box(0x617772,0,y,edge,width,.068,.078)
  }
  trim.at()
}

const roofPalette=[0x8295a1,0x899aa3,0x6e828c,0x928981,0xaf7964,0x8d9599,0x788591]
const wallPalette=[0xfff8ec,0xffeee0,0xf6fcff,0xfbefe3,0xe9f0f3,0xfffefa,0xf2e5d7]
const streetPalette=[0xfff9ee,0xffead3,0xf6c8a9,0xc3d6e0,0xe5e8d2,0xf8f2ed,0xe6b7a3,0xe5d5c3]
const streetTrim=[0xd4cabb,0xd8d6ca,0xaf8066,0xcacdd0,0xb7c1bc,0xe2dfd1]

/** 分段使用原墙的端点或切分点。屋顶相连时只在外墙放窗框、檐口和装饰。 */
function outsideWall(a:T.Vector2,b:T.Vector2,outline:number[]){
  const x=(a.x+b.x)*.5,z=(a.y+b.y)*.5
  for(let i=0,j=outline.length-2;i<outline.length;j=i,i+=2){
    const dx=outline[j]-outline[i],dz=outline[j+1]-outline[i+1]
    const u=x-outline[i],v=z-outline[i+1]
    const lengthSq=dx*dx+dz*dz
    const along=dx*u+dz*v
    if(lengthSq>0 && along>=0 && along<=lengthSq && (dx*v-dz*u)**2<1e-8*lengthSq)return true
  }
  return false
}

function buildings(group:T.Group,m:Materials,tile:Tile,night:boolean,low:boolean,chongqing:boolean,underWater?:UnderWater,backdrop=false) {
  const shells=Array.from({length:14},block)
  const trim=new Batch(m)
  const coastal=tile.forest?.startsWith('dl12/') || false
  // 新城大街沿线的浅色高层住宅，对应街景实拍约 20.40 km 两侧的四个地块。
  const xincheng=/^dl12\/2742[5-8]-12543$/.test(tile.forest??'')
  const roof=block(),plinth=block()
  const visible=tile.aprons ? new Set<number>() : undefined
  for(const {index,seed,height,coords,base,bottom,stepped,outline,station} of exteriorPlots(tile,underWater)) {
    if(station){
      buildCrossingStation(group,m,station,low,night,tile)
      continue
    }
    visible?.add(index)
    const usage=tile.surveyed?.[index]?.[1]
    const finish=tile.roofFinish?.[index]
    const panels=finish==='bands' && !stepped
    const metal=finish==='bands' || finish==='array' || finish==='slate' || finish==='pale'
    const depot=(usage==='depot' || metal) && !stepped
    const hall=depot || (usage==='transportation' && !stepped && height<7)
    const n=coords.length/2
    if(n<3) continue
    const points:T.Vector2[]=[]
    for(let j=0;j<n;j++) points.push(new T.Vector2(coords[2*j],coords[2*j+1]))
    const top=base+height
    const clockwise=T.ShapeUtils.isClockWise(points)
    const random=randomSeed(seed)
    const span=points.map((a,j)=>a.distanceTo(points[(j+1)%n]))
    const longest=Math.max(...span)
    const buildingHeight=tile.b[index][1]
    let style=3+Math.floor(random()*8)
    if(buildingHeight>35 && random()<(coastal?.3:.52))style=Math.floor(random()*3)
    if(buildingHeight<10 && longest>40)style=11
    if(coastal && buildingHeight>25 && !night && random()<.39)style=12
    if(xincheng && buildingHeight>22){
      const choice=random()
      if(!night && choice<.59)style=13
      else if(style<3)style=choice<.78?6:9
    }
    const podium=usage==='carpark'
    if(hall || usage==='retail' || usage==='podium' || podium)style=1
    const body=shells[style]
    const masonry=new T.Color(seed%3===0?0xd4cabe:Math.abs(seed)%3===1?0xbcc4c1:0xc9c0af)
    const roofColor=roofPalette[Math.floor(random()*roofPalette.length)]
    const hallColor=finish==='slate'?0x586776:finish==='array'||finish==='pale'?0xc5cace:n>4?0x8cacbb:0xd9d7c6
    const ridgeColor=new T.Color(finish==='tiles'?0xb16649:hall?hallColor:buildingHeight>26?0xb6c1c2:roofColor)
    const residential=!!tile.frontages?.length && style>=3 && style<11
    const palette=residential?streetPalette:wallPalette
    const tint=new T.Color(palette[Math.floor(random()*palette.length)]).multiplyScalar(.9+random()*.16)
    const start=roof.xyz.length/3
    const pitched=!hall && !podium && !stepped && !low && height<15.5 && longest<39 && longest>4 && n===4
    const floorCount=Math.max(1,Math.round(height/3.05))
    for (let j=0;j<n;j++) {
      const a=points[j],b=points[(j+1)%n]
      const room=style===13?4:style===12?4.4:style<3?2.54:3.37
      const columns=Math.max(1,Math.round(span[j]/room))
      const face=1-.12*Math.abs((a.y-b.y)/Math.max(span[j],.1))
      const exterior=!outline || outsideWall(a,b,outline)
      if(!depot && exterior){
        const i=body.xyz.length/3
        body.xyz.push(a.x,base,a.y,a.x,top,a.y,b.x,top,b.y,b.x,base,b.y)
        const repeat=style===13?4:style===12?5:12
        const x=columns/repeat,y=floorCount/(style===13?8:16)
        const u=Math.abs(seed+j*5)%repeat/repeat
        const v=Math.abs(seed+3*j)%8/8
        body.uv.push(u,v,u,v+y,u+x,v+y,u+x,v)
        for(const shade of [.89,1,1,.89]){
          const v=shade*face
          body.colors.push(v*tint.r,v*tint.g,v*tint.b)
        }
        if(clockwise)body.indices.push(i,i+2,i+1,i,i+3,i+2)
        else body.indices.push(i,i+1,i+2,i,i+2,i+3)
      }
      // 山坡低侧用独立的砌石勒脚收口。主体只绘制完整楼层，窗户不会延伸到土里。
      const k=plinth.xyz.length/3
      const w=span[j]/4.24,h=(base-bottom)/3.18
      plinth.xyz.push(a.x,bottom,a.y,a.x,base,a.y,b.x,base,b.y,b.x,bottom,b.y)
      if(chongqing || tile.slopes)plinth.uv.push(0,base-bottom,0,0,span[j],0,span[j],base-bottom)
      else plinth.uv.push(0,-h,0,0,w,0,w,-h)
      for(const shade of [.73,1,1,.73]){
        const v=shade*face
        plinth.colors.push(v*masonry.r,v*masonry.g,v*masonry.b)
      }
      if(clockwise)plinth.indices.push(k,k+2,k+1,k,k+3,k+2)
      else plinth.indices.push(k,k+1,k+2,k,k+2,k+3)
      if(depot)depotWall(trim,a,b,base,height,clockwise,low,night,usage==='depot')
      else if(hall)hallWall(trim,a,b,top,height,clockwise,low)
      else if(podium && exterior && span[j]>2.5){
        const yaw=Math.atan2(a.y-b.y,b.x-a.x)
        trim.at((a.x+b.x)*.5,top,(a.y+b.y)*.5,yaw)
        trim.box(0xd7d4c8,0,-.24,0,span[j]+.06,.48,.32)
        if(!low){
          const bays=Math.ceil(span[j]/5.6)
          for(let k=0;k<bays;k++){
            trim.box(0xb4b3ad,span[j]*((k+.5)/bays-.5),-height*.5,0,.4,height,.42)
          }
        }
      }
      else if(exterior && !low && span[j]>2.5 && height>4) {
        const yaw=Math.atan2(a.y-b.y,b.x-a.x)
        trim.at((a.x+b.x)*.5,top,(a.y+b.y)*.5,yaw)
        trim.box(0xe2e1d9,0,.026,0,span[j]+.064,.231,.34)
        if(base-bottom>1.38)trim.box(0xdad7ca,0,-height+.02,0,span[j]+.066,.2,.29)
        if(height>12 && floorCount>=4)trim.box(0xc3b3a5,0,-height+3.26,0,span[j]+.052,.255,.24)
        if(residential && height>11 && columns>=4){
          // 店面上方按窗间墙分组，装饰带停在首层雨棚以上，留出门窗。
          const accent=streetTrim[Math.abs(seed)%streetTrim.length]
          const module=span[j]/columns
          const spacing=3+Math.abs(seed)%3
          const rise=height-3.68
          if(seed%4!==0){
            for(let col=spacing-1;col<columns;col+=spacing){
              trim.box(accent,module*(col-columns*.5),-rise*.5,0,.26,rise,.39)
            }
          }
          if(seed%3!==0){
            for(let floor=spacing;floor<floorCount-1;floor+=spacing){
              trim.box(accent,0,-floor*height/floorCount,0,span[j]+.06,.166,.418)
            }
          }
        }
        if(style===13 && columns>=3){
          const accent=Math.abs(seed)%2===0?0xf1dfb8:0xe9e3d8
          for(let col=0;col<=columns;col+=2){
            const center=span[j]*(col/columns-.5)
            trim.box(accent,center,-height*.5,0,.365,height+.41,.62)
          }
          if(height>38 && span[j]>11)trim.box(0xd0b8a2,0,-height+6.04,0,span[j]+.066,.39,.61)
        }
        if(style<3 && span[j]>8){
          // 幕墙的竖向框架贯穿整栋，局部形成浅色实墙段，隔开重复的玻璃窗组。
          const bays=Math.min(14,Math.max(2,Math.round(span[j]/(style===0?5.12:8.2))))
          const stone=style===0?0xcbd6d6:style===1?0xe0d5bd:0x9aaab6
          for(let k=0;k<=bays;k++){
            const wide=(k===1 || k===bays-1) && style===1
            trim.box(stone,span[j]*(k/bays-.5),-height*.5,0,wide?1.09:.27,height,.32)
          }
        }
        if(base-bottom>2.32 && span[j]>5.2){
          const vents=Math.min(10,Math.floor(span[j]/4.9))
          for(let k=0;k<vents;k++){
            const ratio=(k+.5)/vents
            const grade=groundAt(tile,mix(a.x,b.x,ratio),mix(a.y,b.y,ratio))
            if(grade===undefined || base-grade<1.78)continue
            const center=span[j]*(ratio-.5)
            trim.box(0x485b63,center,-height-.866,0,1.26,.438,.08)
            trim.box(0xc3c8c3,center,-height-.62,0,1.41,.11,.21)
            trim.box(0x8e9b9d,center,-height-.88,0,1.26,.057,.12)
          }
        }
      }
      if(!panels){
        roof.xyz.push(a.x,top,a.y)
        roof.colors.push(ridgeColor.r,ridgeColor.g,ridgeColor.b)
      }
    }
    if(panels){
      for(const {corners,color} of panelRoof(points)){
        const offset=roof.xyz.length/3
        const shade=new T.Color(color)
        for(const p of corners){
          roof.xyz.push(p.x,top,p.y)
          roof.colors.push(shade.r,shade.g,shade.b)
        }
        for(const [a,b,c] of T.ShapeUtils.triangulateShape(corners,[]))roof.indices.push(offset+c,offset+b,offset+a)
      }
      if(!low)hallRoof(trim,points,top,night)
    }else if(pitched) {
      // 沿短边中点连屋脊。屋顶严格落在建筑轮廓内，檐线略向外探出。
      const shortEdge=span[0]+span[2]<span[1]+span[3]?0:1
      const high=top+Math.min(2.84,.32+span[shortEdge]*.206)
      for(const k of [shortEdge,shortEdge+2]) {
        const a=points[k],b=points[(k+1)%4]
        roof.xyz.push((a.x+b.x)*.5,high,(a.y+b.y)*.5)
        roof.colors.push(ridgeColor.r,ridgeColor.g,ridgeColor.b)
      }
      const a=start+shortEdge,b=start+(shortEdge+1)%4,c=start+(shortEdge+2)%4,d=start+(shortEdge+3)%4
      const p=start+4,q=start+5
      roof.indices.push(a,b,p,c,d,q,b,c,p,p,c,q,a,p,d,p,q,d)
    } else {
      for(const [a,b,c] of T.ShapeUtils.triangulateShape(points,[]))roof.indices.push(start+c,start+b,start+a)
      if(finish==='array' && !stepped)hallRoof(trim,points,top,night,true)
      else if(hall && !low)hallRoof(trim,points,top,night)
      if(!stepped && !low && height>19 && longest>11) {
        const center=points.reduce((sum,p)=>sum.add(p),new T.Vector2()).multiplyScalar(1/n)
        trim.at(center.x,top,center.y)
        trim.box(0xd0d5d0,0,.86,0,3.54,1.83,3.08)
        trim.box(0x888e91,0,1.862,0,3.73,.21,3.22)
      }
    }
  }
  for(const apron of tile.aprons??[])if(visible?.has(apron[0]))foundationApron(plinth,trim,apron,low)
  if(tile.courts)buildRoofCourts(group,m,tile.courts,low,night,tile.stationDecks)
  if(!backdrop){
    if(chongqing)for(const bed of tile.cnBeds??[])terraceBed(trim,bed)
    streetFronts(trim,tile,night,low,underWater)
  }
  trim.finish(group,false,true)
  shells.forEach(({xyz,uv,indices,colors},i)=>{
    if(!xyz.length) return
    const mat=facade(m,i,night) as T.MeshBasicMaterial | T.MeshLambertMaterial
    if(!mat.vertexColors) {
      mat.vertexColors=true
      mat.side=T.DoubleSide
      if(mat instanceof T.MeshLambertMaterial) {
        mat.emissiveMap=mat.map
        mat.emissive.set(0xffffff)
        mat.emissiveIntensity=i===12?.42:i===13?.295:.185
      }
      mat.needsUpdate=true
    }
    const walls=mesh(xyz,uv,indices,mat,colors)
    walls.castShadow=!backdrop
    group.add(walls)
  })
  if(plinth.xyz.length) {
    const material=(chongqing || tile.slopes?retainingWall(m,night):concrete(m)) as T.MeshLambertMaterial
    if(!material.vertexColors){
      material.vertexColors=true
      material.side=T.DoubleSide
      material.map!.wrapS=material.map!.wrapT=T.RepeatWrapping
      material.map!.needsUpdate=true
      material.needsUpdate=true
    }
    const foundation=mesh(plinth.xyz,plinth.uv,plinth.indices,material,plinth.colors)
    foundation.name='坡地建筑基础'
    group.add(foundation)
  }
  if(roof.xyz.length) {
    let material=m.textures.get('roofs')
    if(!material) {
      material=new T.MeshLambertMaterial({vertexColors:true,side:T.DoubleSide})
      m.textures.set('roofs',material)
    }
    group.add(mesh(roof.xyz,[],roof.indices,material,roof.colors))
  }
}

export class District {
  group=new T.Group()
  private remaining:(()=>void)[]=[]
  private ground:T.Mesh<T.BufferGeometry,T.ShaderMaterial>
  private portalSoil?:T.ShaderMaterial
  get groundLayer(){return this.ground.material}
  private stopVegetation?:()=>void
  pines?:PineStand
  cityStand?:CityStand
  private sharedEarth:boolean
  constructor(key:string,data:Tile,m:Materials,day:Day,low:boolean,
    options:{roads?:Road[];pineBelt?:boolean;underWater?:UnderWater;chongqing?:boolean;atlas?:StationAtlas;roadBackdrop?:boolean;shades?:WallShadeQueue;staged?:boolean}={}) {
    const {roads,pineBelt=false,underWater,chongqing=false,atlas}=options
    this.sharedEarth=!!atlas
    this.ground=terrain(key,data,day,m,pineBelt,chongqing,atlas) as typeof this.ground
    this.group.add(this.ground)
    if(data.streetSites?.portalGround){
      this.portalSoil=tunnelBank(this.group,m,data,this.groundLayer,data.streetSites.portalGround,
        day==='night',pineBelt,low)
    }
    if(data.streetSites?.grounds)buildStreetGrounds(this.group,m,data.streetSites.grounds,low,day==='night')
    if(data.shore)shoreWall(this.group,m,data.shore,day==='night')
    if(data.berths)buildBerths(this.group,m,data.berths,low,day==='night')
    if(data.slopeWalls)buildSlopeWalls(this.group,m,data.slopeWalls,low,day==='night',{tile:data,layer:this.groundLayer})
    // 裁剪后位于水中的旧树、建筑轮廓，不能再由原始高程抬回桥面。
    const wetGround:UnderWater|undefined=data.shore && underWater?(x,_y,z)=>underWater(x,-Infinity,z):underWater
    buildings(this.group,m,data,day==='night',low,chongqing,wetGround,options.roadBackdrop)
    if(options.roadBackdrop){
      // 临街房屋必须与道路同时出现，否则入院的短路会停在一片空地上。店面细节、车流与树阵只在近景创建。
      this.ground.userData.roadBackdrop=true
      if(roads)buildStreets(this.group,m,{...data,ways:undefined,junctions:undefined},roads,true,day==='night',true)
      return
    }
    const stoneWalls=chongqing || !!data.roadbed || !!roads && !!data.ways?.some(([id])=>roads[id].banks)
    const margins:number[]|undefined=roads?.[0]?.street?[]:undefined
    const streets=()=>{
      buildStreets(this.group,m,data,roads,low,day==='night',stoneWalls,margins)
      if(data.railBridges)buildCrossingRails(this.group,m,data.railBridges,low)
    }
    const greenery=()=>{
      if(!low && data.pineDetails)this.pines=new PineStand(this.group,m,day==='night')
      if(chongqing)this.cityStand=new CityStand(this.group,m,day==='night',low)
      const shade=options.shades?.take(m,key,low)
      this.stopVegetation=vegetation(this.group,m,key,data,low,day==='night',this.ground.material,
        pineBelt,this.pines,wetGround,this.cityStand,margins,shade)
    }
    if(options.staged)this.remaining.push(streets,greenery)
    else{
      streets()
      greenery()
    }
  }
  advance(){
    this.remaining.shift()?.()
    return this.remaining.length===0
  }
  dispose(){
    this.remaining.length=0
    this.stopVegetation?.()
    this.portalSoil?.dispose()
    if(!this.sharedEarth)this.ground.material.uniforms.earth.value.dispose()
    this.ground.material.dispose()
    this.group.traverse(obj=>{
      if(obj instanceof T.Mesh && !(obj instanceof T.InstancedMesh)) obj.geometry.dispose()
    })
    release(this.group)
  }
}

/** 按列车在整条线路上的实际位置，流式装入附近的地形、楼体、街道和卫星底图。 */
export class Horizon {
  group=new T.Group()
  private data?:DistrictMap
  private pineBelt=false
  private chongqing=false
  private districts=new Map<string,District>()
  private roadbeds=new Map<string,District>()
  private relief?:Relief
  private distant?:DistantStreets
  private traffic?:Traffic
  private river?:ReturnType<typeof riverWater>
  private low=false
  private stream?:StreetStream
  private shades?:WallShadeQueue
  private building?:{block:District;changes:StreetChanges}
  private staged=new Map<string,District>()
  private waitingForPhotos=false
  private disposed=false
  private loadFailed=false
  private m:Materials
  private warming=0
  private warmTextures:T.Texture[]=[]
  private prepared=new WeakSet<T.Texture>()
  clearance?:TrackClearance
  roadSpace?:RoadSpace
  constructor(track:Track,private day:Day,sharedImages?:Materials) {
    this.m=new Materials(undefined,sharedImages)
    if(track.line.stations.every(s=>s.type==='tunnel')) return
    const materials=track.line.id==='dl12' && day!=='night'?14:12
    for(let i=0;i<materials;i++)facade(this.m,i,day==='night')
    this.pineBelt=track.line.id==='dl12'
    this.chongqing=track.line.city==='cq'
    this.clearance=new TrackClearance(track)
    this.clearance.watch(this.group)
    if(track.rivers.length){
      this.river=riverWater(track,this.m,day==='night')
      this.group.add(this.river.group)
    }
    void survey(track.line.id,this.chongqing).then(data=>{
      if(this.disposed)return
      this.data=data
      const bridges=data.roads?.[0]?.street?bridgeNeighbors(data.tiles,data.roads):undefined
      this.stream=new StreetStream(data.tiles,bridges)
      if(data.roads?.[0]?.street)this.shades=new WallShadeQueue(data.tiles,this.chongqing,this.river?.underWater)
      if(track.line.kind!=='tram')this.roadSpace=new RoadSpace(data.roads??[],data.tiles,undefined,track)
      if(data.roads?.length) {
        if(data.roads[0].street)this.distant=new DistantStreets(this.group,this.m,data.tiles,data.roads,day==='night')
        const streetLanes=track.line.kind==='tram'?transferredLanes(track,data.tramLanes):undefined
        this.traffic=new Traffic(this.m,day==='night',data.roads,streetLanes)
        this.group.add(this.traffic.group)
      }
      this.relief=new Relief(data.mountains,data.tiles,day,this.pineBelt,this.m,this.chongqing)
      this.group.add(this.relief.group)
    }).catch(error=>{
      this.loadFailed=true
      if(!this.disposed && track.line.kind!=='tram')this.roadSpace=new RoadSpace([])
      console.warn('地表数据未能载入',error)
    })
  }

  /** 地块四角相接时三块仍可能漏掉一幅横街。首屏要等所有近景路面已入场。 */
  get streetReady(){
    if(this.loadFailed)return true
    return !this.building && !!this.stream?.ready
  }
  /** 共享已在显存中的相邻航片。地块退出时同帧解除引用，不申请或保留额外的地图库。 */
  private connectPhotos(){
    const active=new Map(this.districts)
    for(const [name,block] of this.roadbeds)if(block.group.parent)active.set(name,block)
    this.waitingForPhotos=false
    for(const [key,block] of active){
      const [x,y]=key.split('-').map(Number)
      const u=block.groundLayer.uniforms
      const map=u.earth.value as T.Texture
      if(!map.image)this.waitingForPhotos=true
      const links=[`${x-1}-${y}`,`${x+1}-${y}`,`${x}-${y-1}`,`${x}-${y+1}`]
      const slots=['westPhoto','eastPhoto','northPhoto','southPhoto']
      for(let i=0;i<links.length;i++){
        const other=active.get(links[i])?.groundLayer.uniforms.earth.value as T.Texture|undefined
        const ready=!!(map.image && other?.image)
        u[slots[i]].value=ready?other:map
        u.sharedEdges.value.setComponent(i,ready?1:0)
      }
    }
  }
  /** 行进中的密集街区分三帧准备。完成前旧近景和外围道路都继续绘制。 */
  private nextDistrict(x:number,z:number,low:boolean){
    if(!this.stream || !this.data)return
    if(this.building){
      const {block,changes}=this.building
      if(!block.advance())return
      this.building=undefined
      return changes
    }
    const changes=this.stream.update(x,z,low)
    if(!changes?.prepare)return changes
    const key=changes.prepare
    const tile=this.data.tiles[key]
    const staged=this.districts.size>0 && this.group.visible && denseDistrict(tile)
    const block=new District(key,tile,this.m,this.day,low,{
      roads:this.data.roads,pineBelt:this.pineBelt,underWater:this.river?.underWater,
      chongqing:this.chongqing,shades:this.shades,staged,
    })
    this.staged.set(key,block)
    if(!staged)return changes
    this.building={block,changes}
  }

  update(x:number,z:number,low:boolean,elapsed:number) {
    if(this.river)this.river.seconds.value=elapsed%3600
    if(!this.data || !this.stream)return
    this.low=low
    this.relief?.update(x,z,low)
    const changes=this.nextDistrict(x,z,low)
    if(changes){
      const {retire,show}=changes
      for(const key of retire){
        const staged=this.staged.get(key)
        if(staged){
          staged.dispose()
          this.staged.delete(key)
          continue
        }
        this.relief?.setDistrict(key,false)
        this.traffic?.disable(key)
        this.districts.get(key)!.dispose()
        this.districts.delete(key)
      }
      // 同一桥的两端在本次绘制前一起换入。地形和车流也只在路面真正可见后启用。
      this.distant?.sync(this.stream.background)
      for(const key of show){
        const block=this.staged.get(key)!
        this.staged.delete(key)
        this.group.add(block.group)
        this.districts.set(key,block)
        this.relief?.setDistrict(key,true)
        this.traffic?.enable(key,this.data.tiles[key],block.group)
      }
      for(const [name,block] of this.roadbeds){
        if(this.stream.background.get(name)===WHOLE_STREET_BLOCK)continue
        if(block.group.parent){
          block.group.removeFromParent()
          if(!this.districts.has(name))this.relief?.setDistrict(name,false)
        }
        if(this.stream.needsBackdrop(name))continue
        block.dispose()
        this.roadbeds.delete(name)
      }
      for(const [name,mask] of this.stream.background){
        if(!this.stream.needsBackdrop(name))continue
        let block=this.roadbeds.get(name)
        if(!block){
          block=new District(name,this.data.tiles[name],this.m,this.day,true,{
            roads:this.data.roads,roadBackdrop:true,pineBelt:this.pineBelt,chongqing:this.chongqing,
            underWater:this.river?.underWater,
          })
          this.roadbeds.set(name,block)
        }
        if(mask!==WHOLE_STREET_BLOCK || block.group.parent)continue
        this.group.add(block.group)
        this.relief?.setDistrict(name,true)
      }
    }
    if(!changes && !this.building)this.shades?.advance(this.stream.upcoming,low)
    if(changes || this.waitingForPhotos)this.connectPhotos()
    for(const district of this.districts.values())district.pines?.update(x,z)
    if(this.group.visible){
      this.warmTextures.length=0
      this.warming=0
      this.traffic?.update(x,z,low,elapsed)
    }
  }

  /** 车厢、观景台和机位相隔很远。按相机的实际位置选近景，在切换当帧补齐。 */
  focusTrees(eye:T.Vector3,elapsed:number){
    if(!this.chongqing)return
    for(const district of this.districts.values())district.cityStand?.update(eye,elapsed,this.low)
  }

  /** 洞口还看不见时，逐帧准备室外贴图及着色器的参数位置。 */
  prepare(renderer:T.WebGLRenderer,programs:ProgramWarmup,canUpload:boolean){
    if(!this.districts.size || this.warming>=240)return false
    this.warming++
    if(this.warming===4 || this.warming===27 || this.warming===73){
      // 看见洞口时地景已显示，阴影要等车头驶出后才开启。依次准备两种光照。
      const shadows=this.warming!==4 && !this.low && this.day!=='night'
      // 第二次覆盖轨道和车辆，以便从地下切换到日照时直接使用。
      programs.prepare(this.warming===27?undefined:this.group,shadows)
      const collect=(tex:unknown)=>{
        if(tex instanceof T.Texture && !this.prepared.has(tex)){
          this.warmTextures.push(tex)
          this.prepared.add(tex)
          const remove=()=>{
            const index=this.warmTextures.indexOf(tex)
            if(index>=0)this.warmTextures.splice(index,1)
            tex.removeEventListener('dispose',remove)
          }
          tex.addEventListener('dispose',remove)
        }
      }
      this.group.traverse(object=>{
        if(!(object instanceof T.Mesh))return
        // 路面和地图边缘渐隐共用一个网格，进洞预备时须把两套材质的纹理都收集到。
        for(const material of Array.isArray(object.material)?object.material:[object.material]){
          if(material instanceof T.ShaderMaterial){
            for(const uniform of Object.values(material.uniforms))collect(uniform.value)
          }else collect(material.map)
        }
      })
    }
    const next=canUpload?this.warmTextures.findIndex(tex=>tex.image && tex.version>0):-1
    if(next>=0)renderer.initTexture(this.warmTextures.splice(next,1)[0])
    if(this.warming===240)this.warmTextures.length=0
    return next>=0
  }

  dispose() {
    this.disposed=true
    this.building=undefined
    this.staged.forEach(d=>d.dispose())
    this.shades?.dispose()
    this.districts.forEach(d=>d.dispose())
    this.roadbeds.forEach(d=>d.dispose())
    this.distant?.dispose()
    this.relief?.dispose()
    this.traffic?.dispose()
    this.clearance?.dispose()
    this.m.dispose()
    this.group.removeFromParent()
  }
}
