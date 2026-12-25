#!/usr/bin/env bun
/** 复测站旁道路有没有越过台地的陡边。比较同一批地面路段，独立桥面按自身的纵断面检查。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {Group,InstancedMesh,Matrix4,Vector3} from 'three'
import {lines} from '../src/game/network'
import {areaOf} from '../src/world/street-data'
import {terrainHeight,type GeoTile} from '../src/world/street-projection'
import {overground,stationForLine,stationViaduct,returnRows,type SurfaceSite} from '../src/world/overground'
import {raisedStreetIndices,stationLevels} from '../src/world/station-roads'
import {sharedPierZ} from '../src/world/zengjiayan'
import {Materials,release} from '../src/world/primitives'
import {buildPlazaStreets} from '../src/world/roads'
import {roadPose} from '../src/world/road-flow'
import {roadContacts} from './geo/road-contact'
import {Way} from './geo/rail-sites'
import {withinOutline} from './geo/chongqing/clearance'

type Tiles=Record<string,GeoTile>
const folder=process.env.METRO_AREA_DIR??'public/api/places'
const visited=new Set<number>()
const reference=await Bun.file(new URL('../docs/road-network/station-reference.json',import.meta.url)).json() as
  {point:number;station:string;count:number;peak:number;over20:number;over35:number}[]
const areas=[]
const upper=[]
const totals={sites:0,streets:0,probes:0,over20:0,over35Before:0,over35:0,over60Before:0,over60:0,
  maxGrade:0,maxCrossfall:0,decks:0,upperSegments:0,piers:0,sharedSupports:0,highwayMouths:0,contacts:0,
  priorOver20:0,priorOver35:0,onRaisedSurface:0,portals:0,shared:0,guides:0,banks:0,innerMouths:0,farGuides:0,access:0,
  galleries:0,boreSegments:0,boreGrade:0,boreCrossfall:0,adjustedSegments:0}
const round=(n:number)=>Math.round(n*10000)/10000

function grades(tiles:Tiles,segment:number[],length:number){
  const [width,x,,z,endX,,endZ]=segment
  const sideX=(z-endZ)*width*.5/length,sideZ=(endX-x)*width*.5/length
  let grade=0,crossfall=0,previous=0
  for(let j=0;j<=8;j++){
    const u=x+(endX-x)*j/8,v=z+(endZ-z)*j/8
    const center=terrainHeight(tiles,u,v)
    const right=terrainHeight(tiles,u+sideX,v+sideZ)
    const left=terrainHeight(tiles,u-sideX,v-sideZ)
    if(j)grade=Math.max(grade,8*Math.abs(previous-center)/length)
    crossfall=Math.max(crossfall,Math.abs(left-right)/width)
    previous=center
  }
  return {grade,crossfall,peak:Math.max(grade,crossfall)}
}

/** 双幅路共用一个洞门。核实两端标线对应同一结构，车道不能穿过侧墙或拱肩。 */
function sharedOpenings(tiles:Tiles,layers:ReturnType<typeof stationLevels>,station:string){
  const entries=Object.entries(tiles).flatMap(([key,tile])=>(tile.stationPassages??[]).map(portal=>{
    const row=tile.r[portal.row]
    const end=1+3*portal.end
    const level=layers[0].owner?.get(key)?.[portal.row]??0
    return {portal,row,level,x:row[end],z:row[end+2]}
  }))
  const companions=new Set()
  for(const first of entries){
    const {portal,level}=first
    if(!portal.sharesWith)continue
    assert.equal(portal.mode,'inset')
    const second=entries.find(other=>other.portal.sharedWith===portal.way && other.portal.way===portal.sharesWith &&
      other.level===level && other.portal.end!==portal.end && Math.hypot(first.x-other.x,first.z-other.z)<22)
    assert(second && !companions.has(second),station+' 共用入口的两幅路不匹配')
    assert.equal(second.portal.mode,'guide')
    companions.add(second)
    const [x,y,z,u,v]=portal.floor.slice(-6).map(n=>n*.001)
    const [x2,y2,z2]=portal.inner.map(n=>n*.001)
    const half=Math.hypot(u,v)+portal.clearance*.001
    const length=Math.hypot(x2-x,z2-z)
    assert(length>1,station+' 洞身过短')
    const dx=(x2-x)/length,dz=(z2-z)/length
    for(const entry of [first,second]){
      const {row}=entry
      const prev=entry.portal.end===1?1:4
      const run=Math.hypot(entry.x-row[prev],entry.z-row[prev+2])
      const ax=(entry.x-row[prev])/run,az=(entry.z-row[prev+2])/run
      for(let i=0;i<=12;i++){
        for(const lane of [-.5,0,.5]){
          const east=entry.x-ax*length*i/12-az*row[0]*lane
          const south=entry.z-az*length*i/12+ax*row[0]*lane
          const depth=(east-x)*dx+(south-z)*dz
          const across=Math.abs((south-z)*dx-(east-x)*dz)
          assert(across<half && depth<=length+.002,station+' 共用洞门侵入车道')
          const asphalt=terrainHeight(layers[level].tiles,east,south)+.12
          const roof=y+(y2-y)*depth/length+portal.height*.001
          assert(roof-asphalt>.91+4.2,station+' 共用洞口拱肩净空不足')
        }
      }
    }
  }
  assert.equal(companions.size,entries.filter(row=>row.portal.sharedWith).length,station+' 缺少共用门楣')
  return companions.size
}

/** 双幅路从各自的来路末端接到另一头的去路起点。检查原始节点、车道宽度和洞内纵横坡。 */
function throughRoads(tiles:Tiles,level:Tiles,point:number,station:string){
  const ways=new Map<number,number[][]>()
  for(const block of Object.values(tiles)){
    for(const [index,way] of Object.entries(block.stationBores??{})){
      const rows=ways.get(way)??[]
      rows.push(block.r[Number(index)])
      ways.set(way,rows)
    }
  }
  const expected=[461,462,463].includes(point)
  assert.equal(ways.size,expected?2:0,station+' 河口双幅公路数量有误')
  if(!expected)return
  const entries=Object.values(tiles).flatMap(tile=>(tile.stationPassages??[]).map(portal=>({
    portal,road:tile.r[portal.row],
  })))
  const paired=entries.filter(e=>e.portal.sharesWith===1271465283)
  assert.equal(paired.length,2,station+' 两端门楣数量有误')
  assert(paired.every(e=>e.portal.way===655202733 && e.portal.mode==='inset' && e.portal.through))
  const covers=paired.filter(e=>e.portal.gallery)
  assert.equal(covers.length,1,station+' 上方地形应只铺一遍')
  const {rows,first,last}=covers[0].portal.gallery!
  assert(rows.length%9===0 && first>0 && last+1<rows.length/9 && first<last)
  for(const {portal} of paired){
    const index=portal.gallery?first:last
    assert.deepEqual(rows.slice(index*9,index*9+2),[portal.inner[0],portal.inner[2]],station+' 衬砌与洞口不相接')
  }
  for(const way of [655202733,1271465283]){
    const road=ways.get(way)
    assert(road && road.length===32,station+' 洞内车道分段不全')
    const mouths=entries.filter(e=>e.portal.way===way)
    assert.equal(mouths.length,2)
    const from=mouths.find(e=>e.portal.end===1)!.road
    const to=mouths.find(e=>e.portal.end===0)!.road
    let node=[from[4],from[6]],meters=0
    for(const row of road){
      assert.deepEqual([row[1],row[3]],node,station+' 洞内车道断开')
      assert.equal(row[0],from[0])
      assert.equal(row[7],2)
      const length=Math.hypot(row[4]-row[1],row[6]-row[3])
      const {grade,crossfall,peak}=grades(level,row,length)
      assert(peak<=.065 && crossfall<=.025,station+' 洞内纵横坡超限')
      totals.boreGrade=Math.max(totals.boreGrade,round(grade))
      totals.boreCrossfall=Math.max(totals.boreCrossfall,round(crossfall))
      totals.boreSegments++
      meters+=length
      node=[row[4],row[6]]
    }
    assert(meters>182 && meters<186,station+' 贯通通道长度与原图不符')
    assert.deepEqual(node,[to[1],to[3]],station+' 洞内车道未接回外部道路')
  }
  totals.galleries++
}

function groundStreets(tiles:Tiles,point:number,station:string){
  const plain=Object.fromEntries(Object.entries(tiles).map(([key,tile])=>[key,{...tile,slopes:undefined}]))
  const layers=stationLevels(tiles)
  totals.shared+=sharedOpenings(tiles,layers,station)
  throughRoads(tiles,layers[0].tiles,point,station)
  const prior=reference.find(r=>r.point===point)
  assert(prior && prior.station===station,station+' 缺少同批次比较值')
  let count=0,maxGrade=0,maxCrossfall=0,over20=0,over35=0,over60=0
  let onRaisedSurface=0
  for(const [key,tile] of Object.entries(tiles)){
    for(const portal of tile.stationPassages??[]){
      const row=tile.r[portal.row]
      const end=1+3*portal.end
      const radius=Math.hypot(row[end],row[end+2])
      if(radius<=566)totals.innerMouths++
      if(radius>=695){
        assert.equal(portal.mode,'guide',station+' 远景道路渐隐后不应保留悬空洞门')
        totals.farGuides++
      }
      if(portal.sharedWith)continue
      if(portal.mode==='guide')totals.guides++
      else totals.portals++
      if(portal.bank)totals.banks++
    }
    totals.access+=Object.keys(tile.stationAccess??{}).length
    const separated=raisedStreetIndices(tile)
    const level=layers[0].owner?.get(key)
    for(const [i,row] of tile.r.entries()){
      // 新增洞内车道在 throughRoads 和全图核查中分别验证，不混入原始对照样本。
      if(tile.stationBores?.[i])continue
      // 只用原坐标选择要复测的那批道路。在后盐，有一段调整后刚好从 520 米边界外进入了边界内。
      // 所有新增和移动的路段还要通过全图纵坡、横坡及三角面轮迹核查。
      const source=tile.stationApproaches?.[i]
      const original=source?.slice(1)??row
      const [width,x,,z,endX,,endZ,lanes]=original
      const layer=layers[level?.[i]??0]
      const actualWidth=layer.plan?.widths?.[key]?.[i]??row[0]
      const length=Math.hypot(row[4]-row[1],row[6]-row[3])
      const fitted=actualWidth===row[0]?row:[actualWidth,...row.slice(1)]
      const label=station+' '+key+' #'+i
      if(source){
        const [way]=source
        assert(original.length>=8 && width===row[0] && length>.7,label+' 接坡原始位置不全')
        assert(way===1348652267?lanes===2 && row[7]===1:row[7]===lanes,label+' 接坡车道数错误')
        assert(actualWidth/Math.abs(row[7])>=2.9,label+' 洞口接坡过窄')
        assert(grades(layer.tiles,fitted,length).peak<=.2,label+' 调整后洞口接坡超限')
        totals.adjustedSegments++
      }
      // 举人坝两幅新桥有 12 段在原来的站心样本中，按真实桥面回测，不能因改成高架而从分母移除。
      if((separated.has(i) && point!==553) || width<3.6 || !lanes)continue
      const originalLength=Math.hypot(endX-x,endZ-z)
      if(originalLength<.7 || Math.hypot((x+endX)*.5,(z+endZ)*.5)>520)continue
      const before=grades(plain,original,originalLength)
      const now=grades(layer.tiles,fitted,length)
      if(level?.[i])onRaisedSurface++
      assert(Number.isFinite(now.peak) && now.peak<1,label+' 路面缺失或形成陡坎')
      assert(now.peak<=.6 || now.peak<=before.peak+.005,label+' 新增极陡路段')
      count++
      maxGrade=Math.max(maxGrade,now.grade)
      maxCrossfall=Math.max(maxCrossfall,now.crossfall)
      if(now.peak>.2)over20++
      if(before.peak>.35)totals.over35Before++
      if(before.peak>.6)totals.over60Before++
      if(now.peak>.35)over35++
      if(now.peak>.6)over60++
    }
  }
  totals.sites++
  assert.equal(count,prior.count,station+' 的机动车道样本发生变化')
  totals.onRaisedSurface+=onRaisedSurface
  totals.priorOver20+=prior.over20
  totals.priorOver35+=prior.over35
  totals.streets+=count
  totals.probes+=27*count
  totals.over20+=over20
  totals.over35+=over35
  totals.over60+=over60
  totals.maxGrade=Math.max(totals.maxGrade,round(maxGrade))
  totals.maxCrossfall=Math.max(totals.maxCrossfall,round(maxCrossfall))
  return {point,station,count,onRaisedSurface,maxGrade:round(maxGrade),maxCrossfall:round(maxCrossfall),
    priorOver20:prior.over20,priorOver35:prior.over35,over20,over35,over60}
}

function pierModels(tiles:Tiles){
  const materials=new Materials()
  materials.textures.set('asphalt',materials.flat)
  materials.textures.set('station-asphalt',materials.flat)
  const group=new Group()
  buildPlazaStreets(group,materials,tiles,false)
  const columns:{x:number;z:number;foot:number;cap:number}[]=[]
  const matrix=new Matrix4(),scale=new Vector3(),position=new Vector3()
  group.traverse(mesh=>{
    if(!(mesh instanceof InstancedMesh) || mesh.geometry!==materials.cylinder)return
    for(let i=0;i<mesh.count;i++){
      mesh.getMatrixAt(i,matrix)
      scale.setFromMatrixScale(matrix)
      if(Math.abs(scale.x-1.64)>.001)continue
      position.setFromMatrixPosition(matrix)
      columns.push({x:position.x,z:position.z,foot:position.y-scale.y*.5,cap:position.y+scale.y*.5})
    }
  })
  release(group)
  materials.dispose()
  return columns
}

function bridges(area:SurfaceSite,point:number){
  const {tiles,rail,connections}=area
  assert(rail)
  const tracks=[rail,...connections??[]].flatMap(arm=>{
    const rows=stationViaduct(arm,tiles)
    return [rows,returnRows(arm,rows)].map(points=>({
      line:arm.line,points,way:new Way(points.map(([x,,z])=>[x,z])),
    }))
  })
  const decks=Object.values(tiles).flatMap(tile=>tile.stationDecks??[])
  const buildings=Object.values(tiles).flatMap(tile=>tile.b.map(row=>row.slice(2)))
  const lower=Object.values(tiles).flatMap(tile=>{
    const excluded=raisedStreetIndices(tile)
    return tile.r.filter((r,i)=>!excluded.has(i) && (r[7]!==0 || r[0]>=2))
      .map(([width,x,,z,xx,,zz])=>({axis:new Way([[x,z],[xx,zz]]),width}))
  })
  const publicWays=Object.values(tiles).flatMap(tile=>{
    const excluded=raisedStreetIndices(tile)
    return tile.r.filter((_,i)=>!excluded.has(i))
      .map(([width,x,,z,xx,,zz])=>({axis:new Way([[x,z],[xx,zz]]),width}))
  })
  const models=pierModels(tiles)
  const reports=[]
  for(const road of decks){
    const span=road.overpass
    assert(span)
    const label=point+' '+road.name
    const segments=road.points.length/5-1
    assert.equal(segments,road.rows.length+(point===492?1:0))
    const contacts=roadContacts(tiles,[road])
    assert.equal(contacts.buried+contacts.missing,0,label+' 桥面未完全露出地面')
    let maxGrade=0
    const railDiff:Record<string,number>={}
    const p=road.points
    for(let i=5;i<p.length;i+=5){
      const run=p[i+3]-p[i-2]
      assert(run>0)
      maxGrade=Math.max(maxGrade,Math.abs(p[i+1]-p[i-4])/run)
    }
    assert(maxGrade<.15,label+' 接坡过陡')
    // 渝澳大桥从 2 号线上方、3 号线下方穿过。这里只比较轨面与路面高程。
    for(let m=0;m<span.to;m+=.25){
      const pose=roadPose(road,m,0)
      for(const {line,way,points} of tracks){
        const {distance,meter}=way.nearest(pose)
        if(distance>road.width*.5+3.1)continue
        const after=Math.max(1,way.meters.findIndex(v=>v>=meter))
        const before=after-1
        const f=(meter-way.meters[before])/(way.meters[after]-way.meters[before])
        const level=points[before][1]*(1-f)+points[after][1]*f
        const height=line==='cq3'?level-pose.y:pose.y-level
        railDiff[line]=Math.min(railDiff[line]??Infinity,round(height))
      }
    }
    if(span.way===40541136)assert(railDiff.cq2>20 && railDiff.cq3>12,label+' 与单轨高度关系错误')
    if(point===492){
      assert(railDiff.cq2>11,label+' 曾家岩下层单轨高差不足')
      if(road.rank>0)assert(railDiff.cq10>9.6,label+' 公路与 10 号线高差不足 '+railDiff.cq10)
    }
    let edge=Infinity,track=Infinity,embed=Infinity
    for(const [m,offset,base] of span.piers){
      const pose=roadPose(road,m,offset)
      const model=models.findIndex(q=>Math.hypot(q.x-pose.x,q.z-pose.z)<.002)
      assert(model>=0,label+' 缺少桥墩 '+m)
      const [column]=models.splice(model,1)
      assert(Math.abs(column.foot-base)<.002 && Math.abs(column.cap-(pose.y-span.depth-.546))<.002)
      for(let j=0;j<16;j++){
        const angle=j*Math.PI/8
        const y=terrainHeight(tiles,pose.x+.82*Math.cos(angle),pose.z+.82*Math.sin(angle))
        embed=Math.min(embed,y-column.foot)
      }
      for(const arm of tracks)track=Math.min(track,arm.way.nearest(pose).distance)
      for(const {axis,width} of lower)edge=Math.min(edge,axis.nearest(pose).distance-width*.5)
      assert(!buildings.some(ring=>withinOutline(pose.x,pose.z,ring,1.14)),label+' 桥墩侵入楼基')
    }
    assert(edge>1.08 && track>4.5 && embed>.12,label+' 柱位检查失败 '+[edge,track,embed])
    totals.decks++
    totals.upperSegments+=segments
    totals.piers+=span.piers.length
    totals.contacts+=contacts.contacts
    reports.push({point,name:road.name,sources:road.sources,segments,piers:span.piers.length,
      contacts:contacts.contacts,maxGrade:round(maxGrade),railDiff,minPavingHeight:round(contacts.min),
      pierToCurb:round(edge),pierToTrack:round(track),minEmbed:round(embed)})
  }
  assert.equal(models.length,0,'上跨道路有多余的墩柱')
  if(point===492){
    const m=new Materials(),group=new Group()
    const site=stationForLine(area,'cq10')
    assert(site.rail && site.rail.adjacent?.line==='cq2')
    overground(m,site.rail,tiles,group)
    const steel=group.getObjectByName('曾家岩合建桥')
    assert(steel)
    const matrix=new Matrix4(),scale=new Vector3(),p=new Vector3()
    let columns=0
    steel.traverse(mesh=>{
      if(!(mesh instanceof InstancedMesh))return
      for(let i=0;i<mesh.count;i++){
        mesh.getMatrixAt(i,matrix)
        if(mesh.geometry.name==='公路隧道护坡'){
          totals.highwayMouths++
          const vertices=mesh.geometry.getAttribute('position')
          for(let index=0;index<vertices.count;index++){
            p.fromBufferAttribute(vertices,index).applyMatrix4(matrix)
            const ground=terrainHeight(tiles,p.x,p.z)
            if(index%21===0 || index%21===20 || index>=vertices.count-21){
              assert(ground>p.y+.45,'公路洞口护坡底部露出地面')
            }
            if(p.y<ground)continue
            for(const {axis,width} of publicWays){
              assert(axis.nearest(p).distance>width*.5+.15,'公路护坡侵入街道 '+[p.x,p.z])
            }
            for(const ring of buildings)assert(!withinOutline(p.x,p.z,ring,.3),'公路护坡侵入房屋')
          }
        }
        scale.setFromMatrixScale(matrix)
        const pier:boolean=mesh.geometry===m.box && Math.abs(scale.x-3.54)<.001 && Math.abs(scale.z-3.8)<.001
        const approach=mesh.geometry===m.cylinder && Math.abs(scale.x-2.28)<.001
        if(!pier && !approach)continue
        columns++
        p.setFromMatrixPosition(matrix)
        if(pier)assert(sharedPierZ.includes(p.z))
        const radius:number=pier?2.61:1.14
        const bottom=p.y-scale.y*.5
        assert(bottom<terrainHeight(tiles,p.x,p.z)-.3,'合建桥悬空柱脚')
        for(const {axis,width} of lower)assert(axis.nearest(p).distance>width*.5+radius,'合建桥柱身与地面街道相交')
        for(const ring of buildings)assert(!withinOutline(p.x,p.z,ring,radius),'合建桥柱身与楼基相交')
        for(const line of tracks.filter(arm=>arm.line==='cq2')){
          assert(line.way.nearest(p).distance>radius+4,'合建桥柱身与下层单轨相交')
        }
      }
    })
    assert.equal(columns,10)
    totals.sharedSupports+=columns
    release(group)
    m.dispose()
  }
  return reports
}

for(const line of lines)for(const station of line.stations){
  if(station.type==='tunnel')continue
  const point=areaOf(line,station).point
  if(visited.has(point))continue
  visited.add(point)
  const bytes=await Bun.file(folder+'/'+point+'.gz').bytes()
  const area=JSON.parse(gunzipSync(bytes).toString()) as SurfaceSite
  areas.push(groundStreets(area.tiles,point,station.name))
  if(Object.values(area.tiles).some(tile=>tile.stationDecks?.length))upper.push(...bridges(area,point))
}
assert.equal(totals.sites,226)
assert.equal(totals.streets,186354)
assert.equal(totals.priorOver20,5610)
assert.equal(totals.priorOver35,272)
assert.equal(totals.over20,0)
assert.equal(totals.decks,12+2)
assert.equal(totals.upperSegments,233+3*21+48)
assert.equal(totals.piers,21+3*2+14)
assert.equal(totals.highwayMouths,4)
assert.equal(totals.innerMouths+totals.highwayMouths,246)
assert.equal(totals.portals+totals.shared+totals.highwayMouths+totals.guides,434)
assert.equal(totals.farGuides,99)
assert.equal(totals.access,373)
assert.equal(totals.galleries,3)
assert.equal(totals.boreSegments,192)
console.log('站旁路面和桥墩核查通过',JSON.stringify(totals))
if(process.argv.includes('--report')){
  await Bun.write('docs/station-relief/streets.json',JSON.stringify({totals,upper,areas},null,2)+'\n')
}
