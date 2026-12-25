#!/usr/bin/env bun
/** 直接读取游戏的坡地层，复核地图接缝、楼基、树根、双向轨道和学苑广场护面。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {join} from 'node:path'
import {fullTrip,lines} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track,surveyAt} from '../src/world/track'
import {TrackClearance} from '../src/world/clearance'
import {groundAt,terrainHeight,type GeoTile} from '../src/world/street-projection'
import {gridElevation,terrainSurface} from '../src/world/terrain-grid'
import {edgeAt,type Road} from '../src/world/roads'
import {roadPose} from '../src/world/road-flow'
import {Way} from './geo/rail-sites'
import {areaOf} from '../src/world/street-data'
import {Terrain,withinOutline} from './geo/chongqing/clearance'

const root=process.env.METRO_DIR??'public/api'
type Tiles=Record<string,GeoTile>
const openAreas=new Set<number>()
const considered=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const stats={lines:0,stationVisits:0,areas:0,tiles:0,coarseCells:0,fineCells:0,shoreHalves:0,continuousPlots:0,maxYardGrade:0,
  cliffRoofs:0,maxCliffSpan:0,maxApproachGrade:0,maxApproachGap:0,
  hillsideHomes:0,maxHomeSpan:0,campusViews:0,maxSchoolSpan:0,maxAlleyGrade:0,maxAlleyDepth:0,
  boundarySamples:0,roots:0,railSamples:0,wallSamples:0,wallClips:0}
const failures:string[]=[]
let maxGap=0,rootError=0,railMovement=0
function problem(text:string){
  if(failures.length<16)failures.push(text)
}
async function load(file:string){
  return gunzipSync(await Bun.file(join(root,file+'.gz')).bytes())
}
/** 上清寺往嘉陵江大桥方向。以相邻车道的中心线作投影，核查三处共用路口。 */
function checkCliff(tiles:Tiles,roads:Road[]){
  const route=roads[884]
  const lane=route.points
  assert.equal(roads[889].name,'嘉陵江大桥')
  assert.equal(lane.at(-4),roads[889].points[1])
  const coords=[]
  for(let i=0;i<lane.length;i+=5)coords.push([lane[i]*.01,lane[i+2]*.01])
  const center=new Way(coords)
  for(const id of [699,702,703,706,884]){
    const road=roads[id],p=road.points
    assert(road.departures?.every(row=>row.length>0),id+' 匝道没有车辆排班')
    for(let i=5;i<p.length;i+=5){
      const grade=Math.abs(p[i+1]-p[i-4])/(p[i+3]-p[i-2])
      assert(grade<.14,id+' 上清寺引道坡度异常')
      stats.maxApproachGrade=Math.max(grade,stats.maxApproachGrade)
    }
    if(id===884)continue
    const index=id===702 || id===703?0:p.length/5-1
    const endpoint=edgeAt(road,index)
    const near=center.nearest(endpoint)
    assert(near.distance<.35,id+' 没有接到上清寺引道')
    const after=center.meters.findIndex(m=>m>near.meter)
    assert(after>0)
    const begin=center.meters[after-1]
    const fraction=(near.meter-begin)/(center.meters[after]-begin)
    const at=(lane[after*5-2]+fraction*(lane[after*5+3]-lane[after*5-2]))*.01
    const gap=Math.abs(roadPose(route,at,0).y-endpoint.y)
    assert(gap<.012,id+' 路口没有接平 '+gap)
    stats.maxApproachGap=Math.max(gap,stats.maxApproachGap)
  }
  for(const [name,indices] of [
    ['26081-13564',[12,13,14,19,20,22,23,25,26,146,149]],
    ['26081-13565',[2,49,51,52,53,55,56]],
  ] as const){
    const tile=tiles[name]
    for(const i of indices){
      const levels=tile.footings!
      assert(!tile.terraces?.[i],name+' #'+i+' 临崖步道附近屋面断开')
      const span=(levels[2*i+1]-levels[2*i])*.01
      assert(span<4.4,name+' #'+i+' 地面错层过大')
      stats.maxCliffSpan=Math.max(span,stats.maxCliffSpan)
      stats.cliffRoofs++
    }
  }
  const courtyard=tiles['26081-13564'].b[13]
  assert(courtyard[0]>243 && courtyard[0]<246 && courtyard[1]===3.2)
}

function checkHome(tile:GeoTile,index:number,level:number){
  const [ground,height]=tile.b[index]
  assert(height<6 && Math.abs(ground-level)<.38,'山坡住宅位置或地坪标高不符 '+index)
  const span=(tile.footings![index*2+1]-tile.footings![index*2])*.01
  assert(span<=2.4 && !tile.terraces?.[index],'低层住宅分成多个尖角屋顶 '+index)
  stats.hillsideHomes++
  stats.maxHomeSpan=Math.max(stats.maxHomeSpan,span)
}

function checkCampus(tiles:Tiles,alley?:Road){
  const matches=Object.values(tiles).flatMap(tile=>Object.entries(tile.surveyed??{})
    .filter(([,record])=>record[0]===1467796830).map(([id])=>({tile,index:Number(id)})))
  assert.equal(matches.length,1,'未定位求精中学校舍')
  const {tile,index}=matches[0]
  const [ground,height,...ring]=tile.b[index]
  const span=(tile.footings![index*2+1]-tile.footings![index*2])*.01
  assert(Math.abs(ground-234.27)<.06 && height===14 && span<1.6 && !tile.terraces?.[index])
  stats.campusViews++
  stats.maxSchoolSpan=Math.max(stats.maxSchoolSpan,span)
  if(!alley)return
  const p=alley.points
  assert(!alley.bridge && alley.width===4 && p[1]===24815)
  for(let i=5;i<p.length;i+=5){
    const grade=Math.abs(p[i+1]-p[i-4])/(p[i+3]-p[i-2])
    assert(grade<.122,'校舍巷道接坡过陡')
    stats.maxAlleyGrade=Math.max(stats.maxAlleyGrade,grade)
  }
  for(let d=0;d<p.at(-2)!*.01;d+=.25){
    const pose=roadPose(alley,d,0)
    const depth=pose.y-terrainHeight(tiles,pose.x,pose.z)
    assert(depth>.039 && depth<1.65,'学校巷道路基未接地 '+d+' '+depth)
    assert(!withinOutline(pose.x,pose.z,ring,alley.width*.5+.51),'道路侵入校舍 '+d)
    stats.maxAlleyDepth=Math.max(stats.maxAlleyDepth,depth)
  }
}

async function readTiles(file:string){
  const {tiles,roads}=JSON.parse((await load(file)).toString()) as {tiles:Tiles;roads?:Road[]}
  if(file==='scenes/cq2'){
    assert(roads)
    checkCliff(tiles,roads)
    checkHome(tiles['26082-13564'],72,213.6)
    checkHome(tiles['26082-13564'],73,218.8)
  }
  const alley=({'scenes/cq2':1279,'scenes/cq3':1689,'scenes/cq10':1029} as Record<string,number>)[file]
  if(alley!==undefined){
    assert(roads?.[alley])
    checkCampus(tiles,roads[alley])
  }
  if(file==='places/642'){
    const tile=tiles['14-13037-6783']
    for(const [id,y] of [[3,274.7],[5,274.2],[7,263.1],[9,261.4],[10,269.7]])checkHome(tile,id,y)
  }
  if(file==='places/493'){
    checkCampus(tiles)
    const courtyard=tiles['14-13040-6782'].b[70]
    assert(courtyard[0]>243 && courtyard[0]<246 && courtyard[1]===3.2)
  }
  if(file==='scenes/cq4'){
    assert(roads)
    for(const id of [863,864,866]){
      const points:number[]=roads[id].points
      for(let i=5;i<points.length;i+=5){
        const run=points[i+3]-points[i-2]
        assert(run>0)
        const grade=Math.abs(points[i+1]-points[i-4])/run
        assert(grade<.15,'唐家沱车辆段支路坡度过大 '+id+' '+grade)
        stats.maxYardGrade=Math.max(grade,stats.maxYardGrade)
      }
    }
  }
  if(file==='places/492'){
    const bridge=tiles['14-13041-6782']
    checkHome(bridge,65,213.6)
    checkHome(bridge,66,218.8)
    assert(!bridge.b.some(row=>row[2]===-12.6 && row[3]===-372.6 && row[1]===9.6),'曾家岩桥面重叠了普通楼房')
  }
  return tiles
}

async function checkTiles(tiles:Tiles,name:string){
  const depot=name==='cq4'||name==='569'
  if(depot || name==='dl202'||name==='446'){
    const way=depot?1066841328:232926433
    const matches=Object.values(tiles).flatMap(tile=>Object.entries(tile.surveyed??{})
      .filter(([,source])=>source[0]===way).map(([id])=>({tile,index:Number(id)})))
    assert.equal(matches.length,1,name+' 应当保留唯一的真实楼栋轮廓')
    const {tile,index}=matches[0]
    const [ground,height]=tile.b[index]
    assert.equal(height,depot?14:18.2)
    assert(Math.abs(ground-(depot?235.12:17.65))<.03)
    assert(!tile.terraces?.[index],name+' 库房或商场被旧屋顶高程切断')
    const floors=tile.footings!
    const relief=floors[index*2+1]-floors[index*2]
    assert(relief<=(depot?30:500),name+' 楼基起伏过大')
    stats.continuousPlots++
  }
  for(const [key,tile] of Object.entries(tiles)){
    const parts=key.split('-').map(Number)
    const [x,y]=parts.slice(-2)
    const prefix=parts.length===3?'14-':''
    const side=Math.round(Math.sqrt(tile.e.length))-1
    for(const east of [true,false]){
      const other=tiles[prefix+(east?x+1:x)+'-'+(east?y:y+1)]
      if(!other || (!tile.slopes && !other.slopes))continue
      const divisions=Math.max(tile.slopes?.divisions??1,other.slopes?.divisions??1)
      for(let i=0;i<=side*divisions;i++){
        const u=(i/side)/divisions
        const a=gridElevation(tile,east?1:u,east?u:1)
        const b=gridElevation(other,east?0:u,east?u:0)
        const gap=Math.abs(a-b)
        if(gap>1e-6)problem(name+' '+key+' 地块共边出现高差 '+gap+' 米')
        maxGap=Math.max(maxGap,gap)
        stats.boundarySamples++
      }
    }
    const slopes=tile.slopes
    if(!slopes)continue
    stats.tiles++
    const {divisions:n,cells}=slopes
    assert([2,4,8,16].includes(n))
    const clipped=new Set(tile.shore?.skip)
    let transitions=0,shoreHalves=0
    const base={...tile,slopes:undefined}
    const at=(x:number,z:number)=>{
      if(x<0||x>=side||z<0||z>=side)return
      return cells[z*side+x]
    }
    for(const [id,delta] of Object.entries(cells)){
      const cell=Number(id)
      assert(delta.length===(n+1)**2 && cell>=0 && cell<side*side)
      const first=clipped.has(cell*2),second=clipped.has(cell*2+1)
      if(first || second){
        assert(!(first && second),name+' 完全裁切的水岸单元不应加密')
        // 对角线在独立绘制的岸边地面和住宅坡面上共用，整条线的高程也必须锁定。
        for(let j=0;j<=n;j++)for(let i=0;i<=n;i++){
          if(first ? i+j<=n : i+j>=n)assert.equal(delta[j*(n+1)+i],0,name+' 修改了裁切岸线')
        }
        shoreHalves++
        stats.shoreHalves++
      }
      stats.coarseCells++
      stats.fineCells+=n*n
      const u=cell%side,v=Math.floor(cell/side)
      const left=at(u-1,v),right=at(u+1,v),top=at(u,v-1),bottom=at(u,v+1)
      // 裁切后的岸线有独立三角面，只有保留的原陆地三角形需要共边细分。
      if(u>0 && !left && !clipped.has((cell-1)*2+1))transitions++
      if(u+1<side && !right && !clipped.has((cell+1)*2))transitions++
      if(v>0 && !top && !clipped.has((cell-side)*2+1))transitions++
      if(v+1<side && !bottom && !clipped.has((cell+side)*2))transitions++
      for(let i=0;i<=n;i++){
        const row=i*(n+1)
        if(u>0)assert.equal(delta[row],left?.[row+n]??0)
        if(u+1<side)assert.equal(delta[row+n],right?.[row]??0)
        if(v>0)assert.equal(delta[i],top?.[n*(n+1)+i]??0)
        if(v+1<side)assert.equal(delta[n*(n+1)+i],bottom?.[i]??0)
      }
    }
    // 山坡上的三角形和双线性四边形在投影曲率下并非完全重合，控制面内误差在毫米级。
    const {positions,indices}=terrainSurface(tile)
    const count=Math.floor((indices.length-(tile.shore?.indices.length??0))/3)
    const expected=side*side*2+2*(n*n-1)*Object.keys(cells).length+
      transitions*(n-1)-(tile.shore?.skip.length??0)-shoreHalves*(n*n-1)
    assert.equal(count,expected)
    for(let i=0;i<count;i+=79){
      const a=indices[i*3]*3,b=indices[i*3+1]*3,c=indices[i*3+2]*3
      const mean=(q:number)=>(positions[a+q]+positions[b+q]+positions[c+q])/3
      const grade=groundAt(tile,mean(0),mean(2))
      assert(grade!==undefined && Math.abs(grade-mean(1))<.003,name+' 渲染与地面不一致')
    }
    const rootAt=(x:number,y:number,z:number,precision:number)=>{
      const level=groundAt(tile,x,z)
      if(level===undefined || Math.abs(level-groundAt(base,x,z)!)<.01)return
      const error=Math.abs(level-y)
      if(error>precision)problem(name+' '+key+' 根部未贴地 '+error.toFixed(3))
      rootError=Math.max(rootError,error)
      stats.roots++
    }
    for(const [x,y,z] of tile.t)rootAt(x,y,z,.0151)
    const grove=tile.grove??[]
    for(let i=0;i<grove.length;i+=4)rootAt(grove[i]*.1,grove[i+1]*.1,grove[i+2]*.1,.0501)
    if(tile.forest){
      const binary=await load('woodland/'+tile.forest)
      const rows=new Uint16Array(binary.buffer,binary.byteOffset,binary.length/2)
      const c=tile.c
      for(let i=0;i<rows.length;i+=4){
        const u=rows[i]/65535,v=rows[i+1]/65535
        rootAt(c[0]+u*(c[2]-c[0])+v*(c[4]-c[0]),rows[i+2]*.1,c[1]+u*(c[3]-c[1])+v*(c[5]-c[1]),.0631)
      }
    }
  }
}

function inspectWalls(tiles:Tiles){
  const controls=[75,71,73]
  const houses=tiles['27446-12538']
  for(const i of controls){
    const floor=houses.footings![i*2]*.01
    const roof=houses.footings![i*2+1]*.01
    assert(floor>35 && roof<41 && roof-floor<2.5,'临坡住宅没有落在台地上 '+i)
  }
  for(const reverse of [false,true]){
    const trip=fullTrip('dl202')
    if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
    const track=new Track(new Train('T01',trip))
    const mask=new TrackClearance(track)
    mask.align(track.distanceAt(7365))
    for(const tile of Object.values(tiles)){
      for(const {rows} of tile.slopeWalls??[]){
        for(let i=1;i<rows.length;i++){
          for(let step=0;step<6;step++){
            const row=rows[i-1].map((x,k)=>(x+(rows[i][k]-x)*step/6)*.01)
            const ground=terrainHeight(tiles,row[1],row[3])
            assert(ground>row[2]+.12,'墙脚悬空 '+row[0])
            for(let j=0;j<=32;j++){
              const [x,y,z]=[1,2,3].map(q=>row[q]+(row[q+3]-row[q])*j/32)
              if(mask.excludes(x,y,z))stats.wallClips++
              stats.wallSamples++
            }
          }
        }
      }
    }
    mask.dispose()
  }
  assert(stats.wallSamples>120000 && stats.wallClips===0,'站台遮罩截断左侧护面')
}

for(const line of lines){
  if(considered.length && !considered.includes(line.id))continue
  if(line.stations.every(s=>s.type==='tunnel'))continue
  const scene=await readTiles('scenes/'+line.id)
  await checkTiles(scene,line.id)
  const ground=new Terrain(scene)
  const raw=new Terrain(Object.fromEntries(Object.entries(scene).map(([k,t])=>[k,{...t,slopes:undefined}])))
  const track=new Track(new Train('T01',fullTrip(line.id)))
  stats.lines++
  if(line.id==='dl202')inspectWalls(scene)
  for(const [index,station] of line.stations.entries()){
    if(station.type==='tunnel')continue
    stats.stationVisits++
    const point=areaOf(line,station).point
    const start=surveyAt(line.id,index)
    const position=track.distanceAt(start)
    for(let step=-450;step<=450;step+=2){
      const d=position+step
      if(d< -track.trainLength/2 || d>track.length-track.trainLength/2)continue
      for(const opposite of [false,true]){
        if(track.environment(d,opposite)==='tunnel')continue
        const frame=track.frame(d,opposite)
        for(const lateral of [-2.4,0,2.4]){
          const p=frame.local(lateral,0)
          const now=ground.ground(p.x,p.z)?.y
          const was=raw.ground(p.x,p.z)?.y
          if(now===undefined || was===undefined){
            problem(line.id+' '+station.name+' 轨道下方缺少地形')
            continue
          }
          railMovement=Math.max(railMovement,Math.abs(now-was))
          if(Math.abs(now-was)>.01)problem(line.id+' '+station.name+' 轨道下方发生变化 '+track.chainage(d))
          stats.railSamples++
        }
      }
    }
    if(!openAreas.has(point)){
      openAreas.add(point)
      const tiles=await readTiles('places/'+point)
      await checkTiles(tiles,String(point))
      stats.areas++
    }
  }
}
if(!considered.length){
  assert.equal(stats.lines,26)
  assert.equal(stats.stationVisits,238)
  assert.equal(openAreas.size,226)
  assert.equal(stats.areas,226)
  assert.equal(stats.campusViews,4)
  assert.equal(stats.hillsideHomes,9)
}
const result={...stats,maxGap,rootError,railMovement}
console.log('站区坡地复核',JSON.stringify(result))
if(failures.length)console.error(failures)
assert.equal(failures.length,0)
if(process.argv.includes('--report'))await Bun.write('docs/station-relief/geometry.json',JSON.stringify(result,null,2)+'\n')
