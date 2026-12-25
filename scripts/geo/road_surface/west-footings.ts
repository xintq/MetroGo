#!/usr/bin/env bun
/** 仅对补入的楼栋计算地基。保留原始楼号、地形、道路、站台和车流排班。 */
import {strict as assert} from 'node:assert'
import {join,resolve} from 'node:path'
import {cp,mkdir} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {gzipSync,gunzipSync} from 'node:zlib'
import {asPoints,makeTerraces,measurePlot,rangeCm} from '../footings'
import {intersectTerrain} from '../terrain-intersection'
import type {GeoTile} from '../../../src/world/street-projection'

interface SourceView {
  name:string
  original:number
  added:number
  excludedTrees:number
  offsets:Record<string,number>
  originalSHA256:string
}
interface SourceIndex {
  stats:Record<string,number>
  views:Record<string,SourceView>
  roof:Record<string,unknown>[]
}

const args=process.argv.slice(2)
assert.equal(args.length,3,'用法  west-footings.ts 基础地图目录 新楼轮廓目录 新输出目录')
const [api,source,dest]=args.map(name=>resolve(name))
const sha=(data:Uint8Array)=>new Bun.CryptoHasher('sha256').update(data).digest('hex')
const read=async<T>(file:string):Promise<T>=>JSON.parse(gunzipSync(await Bun.file(file).bytes()).toString())
const atlas=await read<SourceIndex>(join(source,'footprints.json.gz'))
await mkdir(dest)
for(const name of ['places','scenes'])await mkdir(join(dest,name))
if(existsSync(join(source,'woodland')))await cp(join(source,'woodland'),join(dest,'woodland'),{recursive:true})
const views=[]
for(const [id,entry] of Object.entries(atlas.views)){
  if(!entry.added)continue
  const area=id==='qd13'?'scenes':'places'
  const relative=join(area,id+'.gz')
  const base=await Bun.file(join(api,relative)).bytes()
  assert.equal(sha(base),entry.originalSHA256,id+' 基础地图不同，请重新筛选楼栋')
  const original=JSON.parse(gunzipSync(base).toString()) as {tiles:Record<string,GeoTile>}
  const data=await read<{tiles:Record<string,GeoTile>;westAtlas?:Record<string,number>}>(join(source,relative))
  assert(!data.westAtlas)
  data.westAtlas=entry.offsets
  const overlap=intersectTerrain(data.tiles)
  let stepped=0,parts=0,contacts=0,added=0,maxSpread=0,maxWall=0,maxHeight=0
  for(const [name,tile] of Object.entries(data.tiles)){
    const old=original.tiles[name]
    const first=entry.offsets[name]??tile.b.length
    assert.equal(first,old.b.length)
    assert.deepEqual(tile.b.slice(0,first),old.b)
    assert.deepEqual(tile.footings,old.footings)
    assert.deepEqual(tile.terraces,old.terraces)
    if(first===tile.b.length)continue
    const levels=tile.footings??=[]
    assert.equal(levels.length,first*2)
    for(let i=first;i<tile.b.length;i++){
      const label=[id,name,i].join(' ')
      const house=tile.b[i]
      const plot=measurePlot(asPoints(house),overlap)
      assert(plot.contacts && plot.area>0 && Number.isFinite(plot.max),label+' 占地没有有效地形')
      assert(Math.abs(plot.coverage-plot.area)<.002,label+' 占地未完整覆盖 '+(plot.area-plot.coverage))
      levels.push(...rangeCm(plot))
      maxSpread=Math.max(maxSpread,plot.max-plot.min)
      maxHeight=Math.max(maxHeight,house[1])
      let pieces=makeTerraces(plot,house[1],overlap)
      if(pieces.some(row=>row.max-row.min>5.1)){
        // 西海岸沿街厂房的长边可超过百米。超过 5.1 米高差就试算斜切，避免整面高墙悬在低侧街面。
        const alternative=makeTerraces(plot,house[1],overlap,0,true,5.1)
        const worst=(rows:typeof pieces)=>Math.max(...rows.map(p=>p.max-p.min))
        if(worst(alternative)<worst(pieces))pieces=alternative
      }
      assert(Math.abs(pieces.reduce((n,r)=>n+r.area,0)-plot.area)<.002,label+' 错层未封闭')
      if(tile.roofFinish?.[i]==='bands' || tile.roofFinish?.[i]==='array'){
        assert(pieces.length===1 && plot.max-plot.min<2.1,label+' 实拍大屋面仍被坡面分开')
      }
      for(const row of pieces){
        assert(row.contacts && Math.abs(row.coverage-row.area)<.002,label+' 台地没有落地')
        maxWall=Math.max(maxWall,row.max-row.min)
        contacts+=row.contacts
      }
      parts+=pieces.length
      added++
      if(pieces.length<2)continue
      const terraces=tile.terraces??={}
      terraces[i]=pieces.map(row=>[...rangeCm(row),...row.points.flatMap(point=>[point.x,point.z])])
      stepped++
    }
  }
  assert.equal(added,entry.added)
  const result=gzipSync(JSON.stringify(data),{level:6})
  await Bun.write(join(dest,relative),result)
  views.push({id,name:entry.name,original:entry.original,added,stepped,parts,contacts,
    excludedTrees:entry.excludedTrees,maxSpread:+maxSpread.toFixed(3),maxWall:+maxWall.toFixed(3),
    maxHeight,sha256:sha(result)})
  console.log(id,added,'栋',stepped,'处拆层',contacts,'个接地点',maxWall.toFixed(3),'米最大基础高差')
}
await Bun.write(join(dest,'western-blocks.json'),JSON.stringify({
  source:'GlobalBuildingAtlas e115_n40_e120_n35',line:'qd13',selection:atlas.stats,roof:atlas.roof,views,
},null,2)+'\n')
