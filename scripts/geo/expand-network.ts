#!/usr/bin/env bun
/** 以首批站点索引为基准，合并不同投影下分别完成的城市批次。不修改原来的区域资料。 */
import { strict as assert } from 'node:assert'
import { copyFile, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import type { Line, Point } from '../../src/game/network'
import type { GeoTile } from '../../src/world/street-projection'
import platformData from './chongqing/platforms.json' with {type:'json'}

const work=resolve(process.argv[2])
const source=join(work,'base-21')
const output=join(work,'expanded')
const directory=join(output,'api')
const assetRoot=resolve(import.meta.dir,'../../public/world')
const read=(dir:string,file:string)=>Bun.file(join(dir,file)).json()
const initial=await read(source,'api/network.json') as Line[]
assert.equal(initial.length,21)
const tracks=await read(source,'api/tracks.json')
const {places,street,info}=await read(source,'api/places.json')
const photos=await read(assetRoot,'station-photos/index.json')
const platforms:Record<string,Record<string,string>>=platformData
const notes=(await Bun.file(join(source,'STATIONS.md')).text()).split('\n').filter(row=>/^\| (大连|沈阳|青岛) /.test(row))
assert.equal(notes.length,420)
await mkdir(join(directory,'places'),{recursive:true})
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex')

async function mergeLayer(api:string,folder:string){
  const prefix=join(api,folder)
  for(const name of new Bun.Glob('**/*.gz').scanSync({cwd:prefix})){
    const dest=join(directory,folder,name)
    const previous=join(source,'api',folder,name)
    const from=join(prefix,name)
    if(await Bun.file(previous).exists()){
      assert.equal(digest(gunzipSync(await Bun.file(previous).bytes())),digest(gunzipSync(await Bun.file(from).bytes())),folder+'/'+name+' 地理数据冲突')
      continue
    }
    await mkdir(join(dest,'..'),{recursive:true})
    await copyFile(from,dest)
  }
}

interface Survey {at:number[]; d:number[]; h:number[]; sections:[number,number][]}
function closeLoop(track:Survey){
  const {h,d,at}=track
  const stop=at.at(-1)!
  // 跨首尾的区间在地下。用相邻地下站之间的缓坡衔接首站标高，站台两端取水平切线。
  const ramp=at.at(-9)!
  const delta=h[0]-h.at(-1)!
  const sum=d.reduce(([x,z],v,i)=>[x+(i%2?0:v),z+(i%2?v:0)],[0,0])
  let correction=[0,0]
  for(let i=1;i<h.length;i++){
    const s=i*stop/(h.length-1)
    const u=Math.min(1,Math.max(0,(s-ramp)/(stop-ramp-150)))
    const weight=u*u*(3-2*u)
    h[i]+=Math.round(delta*weight)
    const next=sum.map(v=>Math.round(v*weight))
    d[2*i-2]+=correction[0]-next[0]
    d[2*i-1]+=correction[1]-next[1]
    correction=next
  }
  assert.equal(h[0],h.at(-1))
  // 起点同时也是终点，两侧单独做切线拟合会在站台中心形成夹角。统一首尾切线并向各自隧道渐变。
  const n=h.length-1
  const xy:Point[]=[[0,0]]
  for(let i=0;i<n;i++)xy.push([xy[i][0]+d[2*i],xy[i][1]+d[2*i+1]])
  const angle=Math.atan2(xy[7][1]-xy[n-7][1],xy[7][0]-xy[n-7][0])
  for(let i=0;i<=n;i++){
    const s=(i<n/2?i:i-n)*stop/n
    if(Math.abs(s)>240)continue
    const ratio=Math.max(0,(Math.abs(s)-88)/152)
    const blend=ratio*ratio*(3-2*ratio)
    const [x,z]=xy[i]
    xy[i]=[Math.round(x*blend+s*100*Math.cos(angle)*(1-blend)),
           Math.round(z*blend+s*100*Math.sin(angle)*(1-blend))]
  }
  for(let i=0;i<n;i++){
    d[2*i]=xy[i+1][0]-xy[i][0]
    d[2*i+1]=xy[i+1][1]-xy[i][1]
  }
}

interface Reference {key:string;index:number;name:string;region:string;uid:string;mc:Point}
interface Result {offset:number;type:string}
for(const region of ['dalian','cqdata']){
  const root=join(work,region)
  const api=join(root,'public/api')
  const rows=await read(api,'network.json') as Line[]
  const surveys=await read(api,'tracks.json')
  if(region==='cqdata'){
    const pools=await read(root,'river-survey.json')
    for(const [code,water] of Object.entries(pools))surveys[code].water=water
  }
  for(const line of rows){
    assert(!tracks[line.id])
    assert.equal(surveys[line.id].at.length,line.stations.length)
    if(line.loop)closeLoop(surveys[line.id])
    if(line.city==='cq'){
      for(const stop of line.stations){
        const type=platforms[line.id][stop.name]
        assert(type,stop.name+' 缺少站型')
        stop.right=/侧式|側式/.test(type) && !type.includes('岛')
        if(type.endsWith('地下'))stop.type='tunnel'
        if(type.endsWith('高架'))stop.type='elevated'
        if(type.endsWith('地面'))stop.type='ground'
      }
    }
    initial.push(line)
    tracks[line.id]=surveys[line.id]
  }
  for(const layer of ['cover','elevation','woodland','scenes'])await mergeLayer(api,layer)
  const offset=1+Math.max(...Object.values(places as Record<string,{point:number}>).map(area=>area.point))
  const refs=await read(root,'station-refs.json') as Reference[]
  const areas=await read(root,'areas-index.json')
  for(const ref of refs){
    const {index,name,uid,mc}=ref
    const point=offset+index
    const key=region==='dalian'?'dltram-'+name:ref.key
    assert(!places[key],key+' 站名重叠')
    const record=join(api,'places',index+'.gz')
    const doc=JSON.parse(gunzipSync(await Bun.file(record).bytes()).toString()) as {tiles:Record<string,GeoTile>;exits:unknown[]}
    for(const id of Object.keys(doc.tiles))assert(await Bun.file(join(assetRoot,'places',id+'.jpg')).exists(),key+' 站区底图 '+id)
    const count=Object.values(doc.tiles).reduce((n,tile)=>n+tile.b.length,0)
    await copyFile(record,join(directory,'places',point+'.gz'))
    const searches:Result[]=[]
    const queries:string[]=[]
    for(let i=1;i<=5;i++){
      const file=Bun.file(join(root,'google',index+'-'+i+'.json'))
      if(!await file.exists())continue
      const {query,results}=await file.json()
      queries.push(query)
      searches.push(...results)
    }
    searches.sort((a,b)=>a.offset-b.offset)
    const hit=searches.find(r=>r.offset<=210 && /^(subway_station|logical_transit_station|transit_station|light_rail_station|tram_stop)$/.test(r.type))
    const near=searches.find(r=>r.offset<=260)
    if(queries.length)info.searched++
    if(hit)info.verified++
    else if(near)info.surrounding++
    const raw=await read(root,'station-panos/'+index+'.json')
    const pano=raw.id?raw:undefined
    const still=photos.find((s:{point:number})=>s.point===point)
    if(pano){
      assert(!still)
      assert(await Bun.file(join(assetRoot,'street',pano.id+'.webp')).exists())
      info.available++
    }else{
      info.noPanorama++
      if(still){
        assert.equal(still.name,name)
        assert(await Bun.file(join(assetRoot,'station-photos',point+'.webp')).exists())
        info[still.kind]++
      }
    }
    const area=areas[ref.key]
    places[key]={point,uid,mc,roads:area.streets,marks:area.marks,exits:doc.exits.length,
      source:hit?'station':near?'nearby':'none',offset:hit?.offset,pano,still}
    const link=uid?`https://map.baidu.com/poi/${encodeURIComponent(name)}/@${mc[0]},${mc[1]},17z?uid=${uid}`:
      `https://map.baidu.com/search/${encodeURIComponent('大连'+name+'有轨电车')}/@${mc[0]},${mc[1]},18z`
    const query=queries[0]??ref.region+name+'地铁站'
    const google=`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`
    const status=hit?`轨道车站，差 ${hit.offset} m`:near?'仅附近地点':queries.length?'无可靠匹配':'查询未返回'
    const picture=pano?`${pano.date}，约 ${pano.meters} m`:still?`[${still.kind==='interior'?'站内':'站外'}照片 · ${still.date}](${still.source})`:'卫星底图与三维街区'
    const roads=area.streets.slice(0,3).join('、')||pano?.road||'—'
    const city=region==='dalian'?'大连有轨电车':ref.region
    notes.push(`| ${city} | [${name}](${link}) | [${status}](${google}) | ${roads} | ${doc.exits.length} | ${count} | ${picture} |`)
  }
}
info.count=Object.keys(places).length
assert.equal(info.count,737)
assert.equal(initial.length,39)
assert.equal(initial.reduce((sum,line)=>sum+line.stations.length,0),844)
for(const [name,value] of Object.entries({network:initial,tracks,places:{places,street,info}})){
  await Bun.write(join(directory,name+'.json'),JSON.stringify(value)+'\n')
}
const documentText=`# 四城车站周边核对表

共 ${info.count} 个独立站点。地铁换乘站按城市和站名合并，大连有轨电车与地铁的同名站牌分开定位。重庆环线的起点和终点共用重庆图书馆站。站名链接到百度地图，Google 地图列可重新执行地名搜索。地图链接需联网，游戏里的全景、照片和三维地表都使用本机资源。

Google 地图为 ${info.searched} 个站点返回了检索记录，其中 ${info.verified} 个在 210 米内匹配到轨道交通车站，${info.surrounding} 个只找到附近地点。其余结果没有用来定位。位置按地图数据估算，不代表测绘精度。

${info.available} 个站点有百度实拍全景，${info.exterior} 个有站外照片，${info.interior} 个有站内照片。其余 ${info.count-info.available-info.exterior-info.interior} 个仅提供三维鸟瞰。照片按拍摄日期标记。所有站点均有卫星底图与三维街区。出入口为 OpenStreetMap 标记的数量，0 表示没有可验证记录。有轨电车的露天站牌不计算地下出入口。楼体计入车站约 518 米范围内的建筑，相邻站区可能重叠。另有 ${info.localStreet} 个沿线全景点。沈阳 3 号线另收录[五张高架侧窗实拍](public/world/rail-views/SOURCE.md)，对应李达、铁西汽车工厂、马贝、中德大街和宁官附近的区间。

| 城市 | 百度地图 | Google 地图 | 周边道路 | 已定位出入口 | 楼体 | 实拍日期与距站距离 |
| --- | --- | --- | --- | ---: | ---: | --- |
${notes.join('\n')}
`
await Bun.write(join(output,'STATIONS.md'),documentText)
console.log(info)
