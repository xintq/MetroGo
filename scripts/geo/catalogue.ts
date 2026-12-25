#!/usr/bin/env bun
/** 首批三城的站外资料，产物供 expand-network.ts 合并。 */
import {join,resolve} from 'node:path'
import {gunzipSync} from 'node:zlib'

const directory=resolve(process.argv[2]??'.')
const root=resolve(import.meta.dir,'../../public')
const read=(name:string)=>Bun.file(join(directory,name)).json()
type Point = [number,number]
interface Reference {
  key:string
  index:number
  name:string
  region:string
  gcj:Point
  center?:Point
  difference:number
  links:[string,number][]
  uid:string
  mc:Point
}
interface GoogleResult {
  type?:string
  offset:number
  lat:number
  lon:number
}

const references:Reference[]=await read('station-refs.json')
const areas=await read('areas-index.json')
const cameras=await read('street-results.json')
interface Still {point:number;name:string;kind:'exterior'|'interior';date:string;credit:string;license:string;source:string}
const points=new Set(references.filter(station=>station.center).map(station=>station.index))
const stills:Still[]=(await Bun.file(join(root,'world/station-photos/index.json')).json()).filter((s:Still)=>points.has(s.point))
const places:Record<string,unknown>={}
const street:Record<string,unknown[]>={}
const stationRows:string[]=[]
let available=0
let verified=0
let searched=0
let surrounding=0
let localStreet=0
let noPhotos=0
for(const station of references){
  if(!station.center)continue
  const point=station.index
  const results:GoogleResult[]=[]
  const queries:string[]=[]
  for(let pass=1;pass<=5;pass++) {
    const file=Bun.file(join(directory,'google',`${point}-${pass}.json`))
    if(!await file.exists())continue
    const response=await file.json()
    queries.push(response.query)
    results.push(...response.results)
  }
  if(queries.length)searched++
  results.sort((a,b)=>a.offset-b.offset)
  // 站名搜索也可能给出同名学校、医院或异地火车站。只用车站类别且靠近地铁坐标的候选做核对。
  const hit=results.find(r=>r.offset<=210 && /^(subway_station|logical_transit_station|transit_station|light_rail_station)$/.test(r.type??''))
  const interest=results.find(r=>r.offset<=260)
  if(hit)verified++
  else if(interest)surrounding++
  const area=areas[station.key]
  const binary=await Bun.file(join(root,'api/places',point+'.gz')).bytes()
  const stationModel=JSON.parse(gunzipSync(binary).toString()) as {tiles:Record<string,{b:unknown[]}>}
  area.buildings=Object.values(stationModel.tiles).reduce((sum,tile)=>sum+tile.b.length,0)
  const file=Bun.file(join(directory,'station-panos',point+'.json'))
  const pano=await file.exists()?await file.json():{}
  const photo=pano.id && await Bun.file(join(root,'world/street',pano.id+'.webp')).exists()
  if(photo)available++
  else if(!pano.id) noPhotos++
  const still=stills.find(item=>item.point===point)
  if(still && (photo || still.name!==station.name || !await Bun.file(join(root,'world/station-photos',point+'.webp')).exists())) {
    throw new Error('补充实拍与车站不匹配 '+station.name)
  }
  const status=hit?'station':interest?'nearby':'none'
  const {name,uid,mc}=station
  places[station.key]={
    point,uid,mc,
    roads:area.streets,marks:area.marks,exits:area.exits,
    source:status,offset:hit?.offset,
    ...(photo?{pano}:{}),still,
  }
  const link=`https://map.baidu.com/poi/${encodeURIComponent(name)}/@${mc[0]},${mc[1]},17z?uid=${uid}`
  const query=queries[0]??station.region+name+'地铁站'
  const google=`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`
  const reason=hit?`轨道车站，差 ${hit.offset} m`:interest?'仅附近地点':queries.length?'无可靠匹配':'待核对'
  const shot=photo?`${pano.date}，约 ${pano.meters} m`:still?
    `[${still.kind==='interior'?'站内':'站外'}照片 · ${still.date}](${still.source})`:'未采用街景'
  const roads=area.streets.slice(0,3).join('、')||pano.road||'—'
  stationRows.push(`| ${station.region} | [${name}](${link}) | [${reason}](${google}) | ${roads} | ${area.exits} | ${area.buildings} | ${shot} |`)
}
for (const camera of cameras) {
  if(!await Bun.file(join(root,'world/street',camera.id+'.webp')).exists())continue
  const {line,id,at,x,z,side,north,pitch,roll,height,date,road,track}=camera
  ;(street[line]??=[]).push({id,at,x,z,side,north,pitch,roll,height,date,road,track})
  localStreet++
}
if(Object.keys(places).length!==420)throw new Error('车站总数不符')
const exterior=stills.filter(item=>item.kind==='exterior').length
const interior=stills.length-exterior
const info={count:Object.keys(places).length,available,verified,searched,surrounding,localStreet,noPanorama:noPhotos,exterior,interior}
const output=join(directory,'base-21')
await Bun.write(join(output,'api/places.json'),JSON.stringify({places,street,info})+'\n')
const documentText=`# 三城车站周边核对表

按城市和站名合并换乘站，共 ${info.count} 站。各行站名可打开百度地图，Google 地图列可重新执行地名搜索。两项链接均需联网，游戏内的站外场景全部从本地加载。

百度地图提供站点位置和可用的街景照片。Google 地图逐站检索了 ${searched} 站，其中 ${verified} 站找到了 210 米内的轨道交通车站，${surrounding} 站只找到周边地点。未可靠匹配的结果不用于定位。表中距离按地图坐标估算，站名相同但位置不符的地点已排除。

共有 ${available} 站可以查看百度实拍全景，其余 ${stills.length} 站采用 Wikimedia Commons 的照片，含 ${exterior} 张站外照片和 ${interior} 张站内照片。所有站点均可切换至配有卫星底图的三维鸟瞰。拍摄日期使用年月日。出入口为 OpenStreetMap 标记的数量，0 表示没有可验证记录。楼体数为站点周边约 518 米内、按车道轮廓校正后的模型数量。相邻站可能重复包含同一栋楼。地面线路可从站外视图切到沿线，共有 ${localStreet} 处按里程排列的全景。

| 城市 | 百度地图 | Google 地图 | 周边道路 | 已定位出入口 | 楼体 | 实拍日期与距站距离 |
| --- | --- | --- | --- | ---: | ---: | --- |
${stationRows.join('\n')}
`
await Bun.write(join(output,'STATIONS.md'),documentText)
console.log(info)
