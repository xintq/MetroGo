#!/usr/bin/env bun
/** 用生产版地基高度检查原始轮廓、分栋面积、三角形交点、首层净空和地基最浅埋深。 */
import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { ShapeUtils,Vector2 } from 'three'
import { buildingPlots } from '../src/world/building-plots.ts'
import type { GeoTile } from '../src/world/street-projection.ts'
import { intersectTerrain } from './geo/terrain-intersection.ts'
import { asPoints,measurePlot } from './geo/footings.ts'

const root=process.env.METRO_DIR??'public/api'
const report=[]
const summarize=()=>({buildings:0,stepped:0,sharedRoofs:0,parts:0,contacts:0,above:0,gaps:0,missing:0,badArea:0})
let minimum=Infinity,depth=Infinity
for(const dir of ['scenes','places']){
  const files=[...new Bun.Glob('*.gz').scanSync(join(root,dir))].sort()
  const total=summarize()
  for(const file of files) {
    const {tiles}=JSON.parse(gunzipSync(await Bun.file(join(root,dir,file)).bytes()).toString()) as {tiles:Record<string,GeoTile>}
    const overlap=intersectTerrain(tiles)
    const stats=summarize()
    for(const [key,tile] of Object.entries(tiles)){
      stats.buildings+=tile.b.length
      stats.stepped+=Object.keys(tile.terraces??{}).length
      assert.equal(tile.footings?.length??0,tile.b.length*2,file+' '+key+' 地基数据数量')
      const filled=new Float64Array(tile.b.length)
      const roofs=new Map<number,number>()
      for(const {index,coords,height,base,bottom,outline} of buildingPlots(tile)){
        if(outline){
          const top=base+height
          const previous=roofs.get(index)??top
          assert(Math.abs(previous-top)<.00001 && height>=9.15 && height<=tile.b[index][1],
            file+' '+key+' #'+index+' 高层楼的檐线未对齐')
          roofs.set(index,top)
        }
        const points=[]
        for(let i=0;i<coords.length;i+=2)points.push({x:coords[i],z:coords[i+1]})
        const plot=measurePlot(points,overlap)
        assert(Number.isFinite(base) && Number.isFinite(bottom) && height>0)
        if(plot.max>base-.19){
          stats.above++
          console.error(dir,file,key,index,'首层与地面净距不足',base-plot.max)
        }
        if(plot.min<bottom+.37){
          stats.gaps++
          console.error(dir,file,key,index,'楼脚最小埋深不足',plot.min-bottom)
        }
        if(plot.contacts===0 || Math.abs(plot.coverage-plot.area)>.002)stats.missing++
        minimum=Math.min(minimum,base-plot.max)
        depth=Math.min(depth,plot.min-bottom)
        stats.contacts+=plot.contacts
        stats.parts++
        filled[index]+=plot.area
      }
      stats.sharedRoofs+=roofs.size
      for(const [index,entry] of tile.b.entries()){
        const area=Math.abs(ShapeUtils.area(asPoints(entry).map(p=>new Vector2(p.x,p.z))))
        if(Math.abs(area-filled[index])>.002)stats.badArea++
      }
    }
    for(const key of Object.keys(total) as (keyof typeof total)[])total[key]+=stats[key]
    if(dir==='scenes')console.log(file,JSON.stringify(stats))
    report.push({dir,region:file.slice(0,-3),...stats})
  }
  console.log(dir,files.length,JSON.stringify(total))
  assert.equal(total.above+total.gaps+total.missing+total.badArea,0)
}
console.log('首层最小净空和地基最小埋深',minimum.toFixed(3),depth.toFixed(3))
if(process.argv.includes('--report'))await Bun.write('docs/building-audit.json',JSON.stringify(report,null,2)+'\n')
