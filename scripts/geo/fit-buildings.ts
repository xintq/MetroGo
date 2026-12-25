#!/usr/bin/env bun
/** 仅对工作副本执行。先校正路床，再按完整地表计算地基和坡地错层。 */
import { strict as assert } from 'node:assert'
import { join,resolve } from 'node:path'
import { rename } from 'node:fs/promises'
import { gzipSync,gunzipSync } from 'node:zlib'
import { type GeoTile } from '../../src/world/street-projection.ts'
import { fullTrip } from '../../src/game/network.ts'
import { Train } from '../../src/game/train.ts'
import { Track } from '../../src/world/track.ts'
import { stationVicinity } from './station_relief/vicinity.ts'
import { intersectTerrain } from './terrain-intersection.ts'
import { asPoints,measurePlot,makeTerraces,rangeCm } from './footings.ts'

const root=resolve(process.argv[2]??'')
const selected=process.argv.slice(3).filter(option=>!option.startsWith('--'))
const slopesOnly=process.argv.includes('--slopes')
const outer=process.argv.includes('--outer')
assert(process.argv[2] && root!==resolve('public/api') && root!==resolve('dist/api'),'请传入独立工作副本的 api 目录')
for(const dir of ['scenes','places']){
  const files=[...new Bun.Glob('*.gz').scanSync(join(root,dir))].sort()
  let buildings=0,stepped=0,parts=0
  for(const file of files){
    if(selected.length && !selected.includes(file.slice(0,-3)))continue
    const name=join(root,dir,file)
    const data=JSON.parse(gunzipSync(await Bun.file(name).bytes()).toString()) as {tiles:Record<string,GeoTile>}
    if(slopesOnly && !Object.values(data.tiles).some(tile=>tile.slopes))continue
    const overlap=intersectTerrain(data.tiles)
    const near=slopesOnly && dir==='scenes'
      ?stationVicinity(new Track(new Train('T01',fullTrip(file.slice(0,-3)))),outer)
      :({x,z}:{x:number;z:number})=>Math.hypot(x,z)<520
    let split=0
    for(const [key,tile] of Object.entries(data.tiles)){
      const previous=tile.terraces
      delete tile.terraces
      if(!tile.b.length)continue
      tile.footings=[]
      for(const [i,house] of tile.b.entries()){
        const plot=measurePlot(asPoints(house),overlap)
        const label=`${dir}/${file} ${key} #${i}`
        assert(plot.contacts && plot.area>0,label+' 无有效轮廓')
        assert(Math.abs(plot.coverage-plot.area)<.002,label+' 占地未覆盖 '+(plot.area-plot.coverage))
        tile.footings.push(...rangeCm(plot))
        buildings++
        let pieces=makeTerraces(plot,house[1],overlap)
        // 已有的坡地楼可能沿庭院或退台分段。新地面上复量原分界，保留低侧外露较少的方案。
        const old=previous?.[i]
        const steepSite=slopesOnly && pieces.some(p=>p.max-p.min>8) && plot.points.some(near)
        if(steepSite || plot.adjusted && pieces.some(p=>p.max-p.min>5.1)){
          const cost=(set:typeof pieces)=>{
            const worst=Math.max(...set.map(p=>p.max-p.min))
            const mean=set.reduce((v,p)=>v+p.area*(p.max-p.min),0)/plot.area
            return .68*worst+.32*mean+.12*set.length
          }
          if(old){
            const restored=old.map(row=>measurePlot(asPoints(row),overlap))
            const previousPlan=restored.flatMap(section=>{
              if(section.max-section.min<=7.5)return [section]
              return makeTerraces(section,house[1],overlap)
            })
            if(cost(previousPlan)<cost(pieces))pieces=previousPlan
          }
          // 仍有超过两层楼的高差才寻找斜切方案。也单独尝试修补最陡的一小段，
          // 避免为了削低一个楼角把整栋楼切成许多窄条。
          if(pieces.some(p=>p.max-p.min>8)){
            const oblique=makeTerraces(plot,house[1],overlap,0,true)
            const local=pieces.flatMap(piece=>piece.max-piece.min>8
              ?makeTerraces(piece,house[1],overlap,0,true):[piece])
            for(const plan of [oblique,local]){
              if(cost(plan)<cost(pieces))pieces=plan
            }
          }
        }
        parts+=pieces.length
        if(pieces.length<2)continue
        if(!tile.terraces)tile.terraces={}
        tile.terraces[i]=pieces.map(piece=>[...rangeCm(piece),...piece.points.flatMap(p=>[p.x,p.z])])
        stepped++
        split++
      }
    }
    await Bun.write(name+'.next',gzipSync(JSON.stringify(data),{level:6}))
    await rename(name+'.next',name)
    if(dir==='scenes')console.log(file,'错层楼',split)
  }
  console.log(dir,{buildings,stepped,parts})
}
