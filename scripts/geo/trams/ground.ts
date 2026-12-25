#!/usr/bin/env bun
/** 201、202 路地面无需透明洞口。用正反向街道原网格与地形的交叠多边形检验净空。 */
import {strict as assert} from 'node:assert'
import {join,resolve} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {tramRoadSurface} from '../../../src/world/tram-way'
import {tramEnds} from '../../../src/world/tram-terminals'
import type {GeoTile} from '../../../src/world/street-projection'
import {cross} from '../../../src/world/terrain-grid'
import {intersectTerrain} from '../terrain-intersection'
import {adjustTrees,save,stitch} from '../level-tiles'

const fit=process.argv.indexOf('--fit')
const root=resolve(fit>=0?process.argv[fit+1]:process.env.METRO_DIR??'public/api')
if(fit>=0)assert(![resolve('public/api'),resolve('dist/api')].includes(root),'只能对独立副本执行 --fit')
const report=[]
for(const id of ['dl201','dl202']){
  const file=join(root,'scenes',id+'.gz')
  const scene=JSON.parse(gunzipSync(await Bun.file(file).bytes()).toString()) as {tiles:Record<string,GeoTile>}
  const {tiles}=scene
  const offsets=new Map<GeoTile,Float32Array>()
  function inspect(adjust:boolean){
    const intersect=intersectTerrain(tiles)
    let minimum=Infinity,contacts=0,faces=0,missed=0
    const test=(xyz:number[],indices:number[])=>{
      const vertex=(i:number)=>({x:xyz[i*3],y:xyz[i*3+1],z:xyz[i*3+2]})
      for(let i=0;i<indices.length;i+=3){
        const a=vertex(indices[i]),b=vertex(indices[i+1]),c=vertex(indices[i+2])
        const size=cross(a,b,c)
        if(Math.abs(size)<.00001)continue
        faces++
        const area=intersect([a,b,c],p=>{
          const road=(a.y*cross(b,c,p)+b.y*cross(c,a,p)+c.y*cross(a,b,p))/size
          const gap=road-p.y
          minimum=Math.min(minimum,gap)
          contacts++
          if(!adjust || gap>=.045)return
          const {tile,corners,weights}=p
          if(!offsets.has(tile))offsets.set(tile,new Float32Array(tile.e.length))
          const values=offsets.get(tile)!
          const depth=(.16-gap)/(weights[0]**2+weights[1]**2+weights[2]**2)
          for(let k=0;k<3;k++){
            const index=corners[k].index
            values[index]=Math.max(values[index],depth*weights[k])
          }
        })
        if(Math.abs(size)*.5-area>.0001)missed++
      }
    }
    for(const reverse of [false,true]){
      const trip=fullTrip(id)
      if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
      const track=new Track(new Train('T01',trip))
      // 电车街在两端最后一个实绘断面收口。站外弯道按开挖后地形单独验收。
      const limits=tramEnds(track)
      const first=limits.first.cut,end=limits.last.cut
      for(let d=first;d<end;d+=84){
        const road=tramRoadSurface(track,d,Math.min(84,end-d))
        test(road.xyz,road.indices)
        test(road.kerb,road.walls)
        test(road.approaches.xyz,road.approaches.indices)
      }
    }
    return {id,faces,contacts,missed,minimum:+minimum.toFixed(5)}
  }
  const before=inspect(fit>=0)
  let result=before
  if(offsets.size){
    const copy=new Map(Object.values(tiles).map(tile=>[tile,tile.e.slice()]))
    for(const [tile,changes] of offsets)for(let i=0;i<changes.length;i++)tile.e[i]-=Math.round(changes[i]*5)
    stitch(tiles)
    const touched=new Set<GeoTile>()
    let changed=0,depth=0
    for(const [tile,prior] of copy){
      for(const [i,y] of tile.e.entries()){
        if(y===prior[i])continue
        touched.add(tile)
        changed++
        depth=Math.max(depth,(prior[i]-y)*.2)
      }
    }
    result=inspect(false)
    assert.equal(result.missed,0,JSON.stringify(result))
    assert(result.minimum>=.045,JSON.stringify(result))
    const trees=await adjustTrees(tiles,root,touched)
    assert.equal(trees.uncovered,0)
    await save(file,new TextEncoder().encode(JSON.stringify(scene)))
    console.log(id,{changed,depth,trees,prior:before.minimum})
  }
  report.push(result)
  console.log(JSON.stringify(result))
  assert.equal(result.missed,0)
  assert(result.minimum>=.045)
}
if(process.argv.includes('--report'))await Bun.write('docs/map-update/tram-ground.json',JSON.stringify(report,null,2)+'\n')
