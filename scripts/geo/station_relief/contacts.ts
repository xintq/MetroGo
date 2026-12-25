#!/usr/bin/env bun
/** 输出整栋和各台地的真实接地点，以及每个交点相对周围三个地形顶点的权重。 */
import {ShapeUtils,Vector2} from 'three'
import {intersectTerrain} from '../terrain-intersection'
import {asPoints} from '../footings'
import type {GeoTile} from '../../../src/world/street-projection'

interface Input {
  tiles:Record<string,GeoTile>
  changed:Record<string,number[][]>
  movements:number[]
}

const {tiles,changed,movements}=JSON.parse(await Bun.stdin.text()) as Input
const ids=new Map<GeoTile,Map<number,number>>()
for(const [key,pairs] of Object.entries(changed)){
  ids.set(tiles[key],new Map(pairs.map(([vertex,index])=>[vertex,index])))
}
const overlap=intersectTerrain(tiles)
const heights:number[]=[],rows:number[]=[],cols:number[]=[],weights:number[]=[]
const buildings:number[]=[],limits:number[]=[]
function contact(row:number[],part:boolean){
  const vertices=asPoints(row)
  const faces=ShapeUtils.triangulateShape(vertices.map(p=>new Vector2(p.x,p.z)),[])
  const start=heights.length
  const samples=new Set<string>()
  let min=Infinity,max=-Infinity
  let fixedMin=Infinity,fixedMax=-Infinity
  for(const [a,b,c] of faces){
    overlap([vertices[a],vertices[b],vertices[c]],p=>{
      const key=Math.round(p.x*100000)+','+Math.round(p.z*100000)
      if(samples.has(key))return
      samples.add(key)
      const table=ids.get(p.tile)
      const count=weights.length
      let level=p.y
      for(let j=0;j<3;j++){
        const w=p.weights[j]
        const id=table?.get(p.corners[j].index)
        if(id===undefined || w<1e-8)continue
        rows.push(heights.length)
        cols.push(id)
        weights.push(w)
        level-=w*movements[id]
      }
      min=Math.min(min,level)
      max=Math.max(max,level)
      if(count!==weights.length)heights.push(level)
      else{
        fixedMin=Math.min(fixedMin,level)
        fixedMax=Math.max(fixedMax,level)
      }
    })
  }
  if(heights.length===start)return false
  if(Number.isFinite(fixedMin))heights.push(fixedMin,fixedMax)
  // 旧分段允许在住所内部重新平衡。整栋地坪则不应为了修正某个角而增大起伏。
  const limit=part?Math.max(6.6,max-min):max-min
  for(let i=start;i<heights.length;i++)buildings.push(limits.length)
  limits.push(limit+.01)
  return true
}
for(const tile of Object.values(tiles)){
  for(const [i,house] of tile.b.entries()){
    if(tile.surveyed?.[i]?.[1]==='school')continue
    if(!contact(house,false))continue
    for(const piece of tile.terraces?.[i]??[])contact(piece,true)
  }
}
process.stdout.write(JSON.stringify({heights,rows,cols,weights,buildings,limits}))
