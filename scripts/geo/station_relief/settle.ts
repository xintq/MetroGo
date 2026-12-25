#!/usr/bin/env bun
/** 仅对独立地图副本运行。坡地和路面的真实交线决定最后几厘米的让位量。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {join} from 'node:path'
import {requireMapCopy} from './map-copy'
import {groundAt,terrainHeight,type GeoTile} from '../../../src/world/street-projection'
import {type Road} from '../../../src/world/roads'
import {roadContacts} from '../road-contact'
import {adjustTrees,save} from '../level-tiles'
import {asPoints,measurePlot} from '../footings'
import {intersectTerrain} from '../terrain-intersection'

interface District {
  tiles:Record<string,GeoTile>
  roads?:Road[]
  exits?:[string,number,number,number][]
  elevation?:number
}

function clearRoads(tiles:District['tiles'],roads:Road[]){
  const nodes=new Map<GeoTile,{values:Int16Array;keys:Float64Array}>()
  const ceilings=new Map<number,number>()
  for(const [key,tile] of Object.entries(tiles)){
    if(!tile.slopes)continue
    const [x,y]=key.split('-').map(Number)
    const {cells,divisions:n}=tile.slopes
    const side=Math.round(Math.sqrt(tile.e.length))-1
    const width=side*n
    const values=new Int16Array((width+1)**2)
    const keys=new Float64Array(values.length)
    for(const [cell,deltas] of Object.entries(cells)){
      const left=Number(cell)%side*n,top=Math.floor(Number(cell)/side)*n
      for(let j=0;j<=n;j++)for(let i=0;i<=n;i++){
        const index=(top+j)*(width+1)+left+i
        keys[index]=(x*1024+(left+i)*1024/width)*2**26+y*1024+(top+j)*1024/width
        values[index]=deltas[j*(n+1)+i]
      }
    }
    nodes.set(tile,{values,keys})
  }
  const before=roadContacts(tiles,roads,({tile,corners,weights},clearance)=>{
    if(clearance>=.061)return
    const grid=nodes.get(tile)
    if(!grid)return
    // 仅撤回该三角形的正向增量，旧路床、岸线和相邻的下坡地面均不会被再次下挖。
    const rise=corners.map(v=>Math.max(0,grid.values[v.index]))
    const available=rise.reduce((sum,h,k)=>sum+h*weights[k],0)
    if(available<=0)return
    const ratio=Math.max(0,1-(.082-clearance)*100/available)
    for(const [i,p] of corners.entries()){
      if(!rise[i] || weights[i]<1e-10)continue
      const key=grid.keys[p.index]
      ceilings.set(key,Math.min(ceilings.get(key)??Infinity,Math.floor(ratio*rise[i])))
    }
  })
  assert.equal(before.missing,0)
  if(ceilings.size){
    for(const [tile,{keys}] of nodes){
      const {cells,divisions:n}=tile.slopes!
      const side=Math.round(Math.sqrt(tile.e.length))-1
      for(const [cell,deltas] of Object.entries(cells)){
        const left=Number(cell)%side*n,top=Math.floor(Number(cell)/side)*n
        for(let j=0;j<=n;j++)for(let i=0;i<=n;i++){
          const level=ceilings.get(keys[(top+j)*(side*n+1)+left+i])
          if(level!==undefined)deltas[j*(n+1)+i]=level
        }
      }
    }
  }
  const final=ceilings.size?roadContacts(tiles,roads):before
  assert.equal(final.buried,0,'坡面遮挡道路 '+JSON.stringify([final.min,final.buried]))
  return {adjusted:ceilings.size,min:+final.min.toFixed(5)}
}

const [folder,...only]=process.argv.slice(2)
assert(folder,'缺少独立地图目录')
requireMapCopy(folder)
const round=(x:number)=>Math.round(x*100)/100
for(const group of ['scenes','places']){
  const files=[...new Bun.Glob('*.gz').scanSync(join(folder,group))].sort()
  for(const name of files){
    if(only.length && !only.includes(name.slice(0,-3)))continue
    const file=join(folder,group,name)
    const district:District=JSON.parse(gunzipSync(await Bun.file(file).bytes()).toString())
    const {tiles,roads}=district
    const changed=new Set(Object.values(tiles).filter(tile=>tile.slopes))
    if(!changed.size)continue
    const lanes=roads?clearRoads(tiles,roads):undefined
    const at=(x:number,z:number)=>terrainHeight(tiles,x,z)
    if(!roads){
      district.elevation=round(at(0,0))
      for(const exit of district.exits??[])exit[2]=round(at(exit[1],exit[3]))
    }
    const terrain=!roads?intersectTerrain(tiles):undefined
    for(const tile of Object.values(tiles)){
      for(const [index,house] of tile.b.entries()){
        const count=(house.length-2)*.5
        let x=0,z=0
        for(let j=2;j<house.length;j+=2){
          x+=house[j]/count
          z+=house[j+1]/count
        }
        house[0]=round(groundAt(tile,x,z)??at(x,z))
        // 桥头开挖后，最低点可以出现在墙边或轮廓内的地形折线上。
        // 仅向下延伸露出的基础，原先的首层、分栋和屋顶标高均不动。
        if(terrain && tile.footings){
          const parts=tile.terraces?.[index]
          for(const row of parts??[house]){
            const plot=measurePlot(asPoints(row),terrain)
            assert(plot.contacts && Number.isFinite(plot.min),name+' 楼脚下缺少地形')
            const low=parts?row[0]:tile.footings[index*2]
            if(plot.min>=low*.01-.009)continue
            const foot=Math.floor(plot.min*100)
            if(parts)row[0]=foot
            tile.footings[index*2]=Math.min(tile.footings[index*2],foot)
          }
        }
      }
      if(!roads)for(const edge of tile.r){
        edge[2]=round(at(edge[1],edge[3])+.39)
        edge[5]=round(at(edge[4],edge[6])+.39)
      }
    }
    const trees=await adjustTrees(tiles,folder,changed)
    assert.equal(trees.uncovered,0,name+' 树木缺少地面')
    await save(file,new TextEncoder().encode(JSON.stringify(district)))
    console.log(name,changed.size,trees.changed,lanes??'站区')
  }
}
