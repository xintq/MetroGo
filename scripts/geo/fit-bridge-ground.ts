#!/usr/bin/env bun
/** 用实际桥面和独立公路的投影裁切地形。仅调整相交三角形，不抬高轨道，也不改建隧道。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {resolve,join} from 'node:path'
import {lines,fullTrip} from '../../src/game/network'
import {Train} from '../../src/game/train'
import {Track} from '../../src/world/track'
import {cross} from '../../src/world/terrain-grid'
import {avenueSection,detachedRails,dividedRoad} from '../../src/world/tram-avenue'
import type {GeoTile} from '../../src/world/street-projection'
import {intersectTerrain} from './terrain-intersection'
import {stitch,adjustTrees,save} from './level-tiles'

const write=process.argv.includes('--fit')
const selection=new Set(process.argv.slice(3).filter(arg=>arg!=='--fit'))
const root=resolve(process.argv[2]??'')
assert(process.argv[2],'需要输入游戏 api 目录')
if(write)assert(root!==resolve('public/api') && root!==resolve('dist/api'),'只能修改独立工作副本')
interface Position {x:number;y:number;z:number}
let tested=0,probes=0,changed=0,totalTrees=0
let minimum=Infinity
for(const line of lines){
  if(line.stations.every(s=>s.type==='tunnel') || line.id==='dl201')continue
  if(selection.size && !selection.has(line.id))continue
  const src=join(root,'scenes',line.id+'.gz')
  const scene=JSON.parse(gunzipSync(await Bun.file(src).bytes()).toString()) as {tiles:Record<string,GeoTile>}
  const {tiles}=scene
  const offsets=new Map<GeoTile,Float32Array>()
  const tracks=[false,true].map(flip=>{
    const route=fullTrip(line.id)
    if(flip)[route.from,route.to]=[route.to,route.from]
    return new Track(new Train('T01',route))
  })

  function inspect(adjust:boolean){
    const overlap=intersectTerrain(tiles)
    let excess=-Infinity,lowest=Infinity,badAt=0,contacts=0,uncovered=0
    function triangle(a:Position,b:Position,c:Position,gap:number,at:number){
      const size=cross(a,b,c)
      if(Math.abs(size)<.00001)return
      const area=overlap([a,b,c],p=>{
        const top=(a.y*cross(b,c,p)+b.y*cross(c,a,p)+c.y*cross(a,b,p))/size
        const space=top-p.y
        contacts++
        if(gap>1)lowest=Math.min(lowest,space)
        if(gap-space>excess){excess=gap-space;badAt=at}
        if(!adjust || space>=gap) return
        const {tile,corners,weights}=p
        if(!offsets.has(tile))offsets.set(tile,new Float32Array(tile.e.length))
        const values=offsets.get(tile)!
        const amount=(gap+.118-space)/(weights[0]**2+weights[1]**2+weights[2]**2)
        for(let i=0;i<3;i++){
          const index=corners[i].index
          values[index]=Math.max(values[index],amount*weights[i])
        }
      })
      if(Math.abs(size)*.5-area>.0001)uncovered++
    }
    for(const track of tracks){
      const tram=line.kind==='tram'
      const radius=tram?3.22:line.kind==='monorail'?1.33:2.48
      const gap=tram?1.59:line.kind==='monorail'?1.74:2.06
      for(let d=Math.floor(-track.trainLength/8)*4;d<track.length;d+=4){
        const at=track.chainage(d+2)
        const lowBeam=line.kind==='monorail' && track.environment(d+2)==='ground' && !!track.cutting(d+2)
        if(!lowBeam && track.environment(d+2)!=='elevated')continue
        const frame=track.frame(d+2)
        const half=track.span(d+2)*.54+.15
        // 两轨分离时，两趟各自覆盖单线梁，不能把山脊与邻线洞口一起压平。
        // 单轨洞口的明挖槽另需让出两梁之间的连续混凝土底板和两侧挡墙。
        const edge=lowBeam?2.59:radius
        const depth=lowBeam?2.05:gap
        const left=track.divided(d+2)?-edge:-track.gap(d+2)-edge
        const a=frame.local(left,0,-half),b=frame.local(edge,0,-half)
        const c=frame.local(left,0,half),e=frame.local(edge,0,half)
        triangle(a,b,c,depth,at)
        triangle(c,b,e,depth,at)
      }
      if(!tram)continue
      const edge=(d:number)=>{
        const road=avenueSection(track,d)
        const point=(side:number)=>({x:road.x+side*road.rightX*road.half,y:road.y,z:road.z+side*road.rightZ*road.half})
        return [point(-1),point(1)]
      }
      for(let d=0;d<track.length;d+=2){
        const at=track.chainage(d+1)
        if(!dividedRoad(at))continue
        const [l,r]=edge(d),[a,b]=edge(d+2)
        triangle(l,r,a,.08,at)
        triangle(a,r,b,.08,at)
        if(!detachedRails(at) || track.environment(d+1)==='elevated')continue
        const previous=track.frame(d),next=track.frame(d+2)
        const p=previous.local(-7.52,0),q=previous.local(3.02,0)
        const u=next.local(-7.52,0),v=next.local(3.02,0)
        triangle(p,q,u,.28,at)
        triangle(u,q,v,.28,at)
      }
    }
    return {excess,lowest,badAt,contacts,uncovered}
  }

  const before=inspect(write)
  assert.equal(before.uncovered,0,line.id+' 桥面未完全落在地形范围内')
  const original=new Map(Object.values(tiles).map(tile=>[tile,tile.e.slice()]))
  let after=before
  if(write && offsets.size){
    for(const [tile,changes] of offsets)for(let i=0;i<changes.length;i++){
      tile.e[i]-=Math.round(changes[i]*5)
    }
    stitch(tiles)
    after=inspect(false)
    const touched=new Set<GeoTile>()
    let depth=0,vertices=0
    for(const tile of Object.values(tiles)){
      const old=original.get(tile)!
      tile.e.forEach((value,i)=>{
        if(value===old[i])return
        vertices++
        touched.add(tile)
        depth=Math.max(depth,(old[i]-value)*.2)
      })
    }
    const trees=await adjustTrees(tiles,root,touched)
    assert.equal(trees.uncovered,0)
    await save(src,new TextEncoder().encode(JSON.stringify(scene)))
    console.log(line.id,JSON.stringify({vertices,depth,trees:trees.changed,initial:before.lowest,final:after.lowest,
      location:before.badAt,tiles:touched.size}))
    changed+=vertices
    totalTrees+=trees.changed
  }
  assert(after.excess<.00001,line.id+' 轨道或路面被地表挡住 '+JSON.stringify(after))
  tested++
  probes+=after.contacts
  minimum=Math.min(minimum,after.lowest)
}
assert.equal(tested,selection.size || 25,'请提供有露天高架的有效线路')
console.log(JSON.stringify({tested,probes,minimum,changed,totalTrees}))
