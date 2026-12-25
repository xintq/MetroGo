#!/usr/bin/env bun
/** 用 shoreline.py 的裁剪表生成地块。省略参数时检查游戏实际加载的数据。 */
import {strict as assert} from 'node:assert'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {gunzipSync,gzipSync} from 'node:zlib'
import {riverBanks} from '../../../src/world/river-city'
import {Track} from '../../../src/world/track'
import {Train} from '../../../src/game/train'
import {lines,fullTrip} from '../../../src/game/network'
import type {GeoTile} from '../../../src/world/street-projection'

const [input,output]=process.argv.slice(2)
const root=process.env.METRO_DIR??'public/api'
assert(!!input===!!output,'同时提供独立岸线表和输出目录')
if(output){
  assert(![root,'dist/api','public/api'].some(folder=>resolve(folder)===resolve(output)))
  mkdirSync(join(output,'scenes'),{recursive:true})
}
let changed=0,clipped=0,edges=0,total=0
for(const {id} of lines){
  const track=new Track(new Train('T01',fullTrip(id)))
  if(!track.rivers.length)continue
  const wet=riverBanks(track.rivers)
  const file=join(root,'scenes',id+'.gz')
  const scene=JSON.parse(gunzipSync(readFileSync(file)).toString()) as {tiles:Record<string,GeoTile>}
  if(input){
    const cuts=JSON.parse(readFileSync(join(input,id+'.json'),'utf8'))
    for(const [key,cut] of Object.entries(cuts))scene.tiles[key].shore=cut as GeoTile['shore']
  }
  for(const [key,tile] of Object.entries(scene.tiles)){
    const {shore,e,c}=tile
    const n=Math.round(Math.sqrt(e.length)),side=n-1
    const omitted=new Set(shore?.skip)
    const coords=Array.from({length:e.length},(_,i)=>{
      const u=(i%n)/side,v=Math.floor(i/n)/side
      return [(1-v)*(c[0]+u*(c[2]-c[0]))+v*(c[4]+u*(c[6]-c[4])),
        (1-v)*(c[1]+u*(c[3]-c[1]))+v*(c[5]+u*(c[7]-c[5]))]
    })
    for(let i=0;i<side*side*2;i++){
      if(omitted.has(i))continue
      const slot=Math.floor(i/2)
      const k=slot+Math.floor(slot/side)
      const a=coords[k+(i%2?n+1:0)],b=coords[k+1],d=coords[k+n]
      const x=(a[0]+b[0]+d[0])/3,z=(a[1]+b[1]+d[1])/3
      if(wet(x,-Infinity,z))throw Error(id+' '+key+' 水面中存在旧地形 '+i)
    }
    if(!shore)continue
    changed++
    const {points,indices}=shore
    assert.equal(points.length%5,0)
    assert.equal(indices.length%3,0)
    assert.equal(shore.edges.length%3,0)
    assert.equal(omitted.size,shore.skip.length)
    clipped+=omitted.size
    edges+=shore.edges.length/3
    for(let i=0;i<indices.length;i+=3){
      const a=indices[i]*5,b=indices[i+1]*5,d=indices[i+2]*5
      const x=(points[a]+points[b]+points[d])/3000
      const z=(points[a+2]+points[b+2]+points[d+2])/3000
      assert(Number.isFinite(x+z))
      if(wet(x,-Infinity,z)){
        const edge=[[.002,0],[-.002,0],[0,.002],[0,-.002]].some(([u,v])=>!wet(x+u,-Infinity,z+v))
        assert(edge,id+' 裁剪后水面仍有凸起 '+key+' '+x+' '+z)
      }
      total++
    }
  }
  if(output)writeFileSync(join(output,'scenes',id+'.gz'),gzipSync(JSON.stringify(scene),{level:6}),{flag:'wx'})
}
assert(changed>0 && clipped>0 && edges>0)
console.log('岸线地块、切除三角形、陆侧重铺三角形、岸线边',changed,clipped,total,edges)
