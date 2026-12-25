#!/usr/bin/env bun
/** 只对照已核对的 OSM 上下层。地面、墙脚、分段仍取自原模型，坡顶和坡脚共用水平的裙楼屋面。 */
import {strict as assert} from 'node:assert'
import {join,resolve} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {ShapeUtils,Vector2} from 'three'
import {buildingPlots,exteriorPlots} from '../../../src/world/building-plots'
import type {GeoTile} from '../../../src/world/street-projection'
import {withinOutline} from '../chongqing/clearance'
import {save} from '../level-tiles'

const root=resolve(process.env.METRO_DIR??'public/api')
const write=process.argv.includes('--write')
if(write)assert(![resolve('public/api'),resolve('dist/api')].includes(root),'只能对独立地图副本运行')
type Address=[map:string|number,tile:string,...indices:number[]]
interface Building {
  name:string
  podium:[way:number,area:number,level:number]
  towers:[way:number,area:number,height:number][]
  views:Address[]
}
const seafront='27445-12539',campus='14-13722-6269',mall='14-13727-6266',west='14-13725-6266'
// 地图给出前两组的 5 层裙楼及 34、35 层总层数。上部按每层 3.04 米估算。
// 后三组只标出了 layer=1 或 tower，保留行车图对上层体量的估算，用站区低楼高度和地基高差估算平台。
const sites:Building[]=[
  {name:'海事大学至万达广场',podium:[219696045,10030,26.80],
    towers:[[1058260237,1864,29*3.04],[1058260238,1863,29*3.04]],
    views:[['dl202',seafront,9,30,31],[457,campus,24,29,30],[458,campus,73,86,87]]},
  {name:'海创大厦 B 座',podium:[927498824,3947,33.75],towers:[[1583038356,2313,30*3.04]],
    views:[['dl202',seafront,29,50],[457,campus,28,42],[458,campus,85,99]]},
  {name:'兴工街商业楼',podium:[232460558,7885,39.90],towers:[[516442238,1006,24]],
    views:[['dl201','27450-12533',3,61],['dl202','27450-12533',5,113],[429,west,36,229],[446,west,6,98]]},
  {name:'大连商场',podium:[219136205,11590,35.40],towers:[[1148038783,2314,33]],
    views:[['dl201','27455-12533',4,42],[436,mall,31,179]]},
  {name:'大连火车站前塔楼',podium:[241788559,11780,30.80],towers:[[577494518,1351,27]],
    views:[['dl201','27455-12532',127,184],[436,mall,128,167]]},
]
const maps=new Map<string|number,MapData>()
type MapData={tiles:Record<string,GeoTile>}
const fileName=(id:string|number)=>join(root,typeof id==='string'?'scenes':'places',id+'.gz')
const results=[]
for(const site of sites)for(const [map,key,pad,...indices] of site.views){
  if(!maps.has(map))maps.set(map,JSON.parse(gunzipSync(await Bun.file(fileName(map)).bytes()).toString()))
  const tile=maps.get(map)!.tiles[key]
  const [way,square,level]=site.podium
  const label=map+' '+site.name
  const prior=[...buildingPlots(tile)]
  function setTop(index:number,source:number,area:number,target:number,usage:string){
    const row=tile.b[index]
    const contour:Vector2[]=[]
    for(let i=2;i<row.length;i+=2)contour.push(new Vector2(row[i],row[i+1]))
    assert(Math.abs(Math.abs(ShapeUtils.area(contour))/area-1)<.021,label+' 占地不符')
    if(index!==pad){
      const base=tile.b[pad].slice(2)
      for(const point of contour)assert(withinOutline(point.x,point.y,base,1.15),label+' 上层超出裙楼范围')
    }
    const parts=prior.filter(p=>p.index===index)
    const high=Math.max(...parts.map(p=>p.base)),low=Math.min(...parts.map(p=>p.base))
    const height=+(target-low).toFixed(2)
    assert(target-high>9.15 && target-high>=height*.54,label+' 高侧楼层不足')
    if(write){
      assert(!tile.surveyed?.[index])
      tile.b[index][1]=height
      ;(tile.surveyed??={})[index]=[source,usage]
      if(index!==pad)(tile.towerBases??={})[index]=[pad,level]
    }else{
      assert.deepEqual(tile.surveyed?.[index],[source,usage])
      assert.equal(row[1],height)
      if(index!==pad)assert.deepEqual(tile.towerBases?.[index],[pad,level])
    }
    return {way:source,groundFloor:[+low.toFixed(2),+high.toFixed(2)],roof:+target.toFixed(2)}
  }
  const podium=setTop(pad,way,square,level,'podium')
  const towers=site.towers.map(([source,area,height],i)=>setTop(indices[i],source,area,level+height,'tower'))
  const placed=[...exteriorPlots(tile)]
  for(const [i,index] of [pad,...indices].entries()){
    const expected=i===0?podium.roof:towers[i-1].roof
    const actual=placed.filter(p=>p.index===index)
    assert(actual.length && actual.every(p=>Math.abs(p.base+p.height-expected)<.001),label+' 屋面标高不符')
    if(index!==pad){
      assert.equal(actual.length,1,label+' 分层塔楼发生重复')
      assert(Math.abs(actual[0].base-podium.roof)<.001,label+' 塔楼未接到裙楼屋面')
      assert(Math.abs(actual[0].bottom-podium.roof+.21)<.001,label+' 塔楼柱脚未埋入裙楼屋面')
    }
  }
  results.push({name:site.name,map,podium,towers})
}
if(write)for(const [id,data] of maps)await save(fileName(id),new TextEncoder().encode(JSON.stringify(data)))
console.log('裙楼与上层建筑复核',sites.length,'处，',results.length,'组，',results.reduce((n,r)=>n+r.towers.length,0),'个上层轮廓')
if(process.argv.includes('--report'))await Bun.write('docs/station-relief/podiums.json',JSON.stringify(results,null,2)+'\n')
