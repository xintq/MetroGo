#!/usr/bin/env bun
/** 离线配对同一标高上的路缘和齐边墙，包括跨地块、跨道路编号的交界。 */
import {strict as assert} from 'node:assert'
import {mkdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {gzipSync,gunzipSync} from 'node:zlib'
import {NO_LEFT,NO_RIGHT,REPLACED,STREET_GRID,type StreetPlan} from '../../../src/world/road-plan'
import {at,streetSection,type Road} from '../../../src/world/roads'
import type {GeoTile} from '../../../src/world/street-projection'
import {streetScene} from './rendered'

interface End {
  key:string
  row:number
  edge:number
  bit:number
}

export function kerbEnds(roads:Road[],tiles:Record<string,GeoTile>){
  const flush=new Set<string>()
  const raised=new Map<string,End|null>()
  function record(point:string,flat:boolean,end:End){
    if(flat)flush.add(point)
    // 两片外挑路缘相接时没有外露的端面。在这里重复加面会闪烁。
    else raised.set(point,raised.has(point)?null:end)
  }
  for(const [row,road] of roads.entries()){
    if(road.retired||!road.street)continue
    const {flags,quayStart}=road.street
    const last=quayStart??road.points.length/5-1
    for(let i=0;i<=last;i++){
      const before=i>0?flags[i-1]:REPLACED
      const after=i<last?flags[i]:REPLACED
      const change=before^after
      if(!(change&(REPLACED|NO_LEFT|NO_RIGHT))||(before&after&REPLACED))continue
      const corner=streetSection(road,i)
      for(const side of [-1,1]){
        const mask=side<0?NO_LEFT:NO_RIGHT
        if(!(change&(mask|REPLACED)))continue
        const [x,y,z]=at(corner,corner.half*side)
        const point=[Math.round(x*STREET_GRID),Math.round(y*1000),Math.round(z*STREET_GRID)].join('/')
        const startBit=side<0?1:4
        if(!(before&REPLACED))record(point,!!(before&mask),{key:'',row,edge:i-1,bit:startBit*2})
        if(!(after&REPLACED))record(point,!!(after&mask),{key:'',row,edge:i,bit:startBit})
      }
    }
  }
  for(const [key,tile] of Object.entries(tiles)){
    const sheet=tile.junctions
    if(!sheet)continue
    const {points,sides}=sheet
    const openings=new Map<number,number>()
    for(const [edge,from,to] of [...sheet.walkCuts??[],...sheet.curbCuts??[]]){
      openings.set(edge,(from===0?1:0)|(to===10000?2:0))
    }
    for(let i=0;i<sides.length;i+=5){
      const edge=i/5
      const empty=sides[i+4]&2?3:openings.get(edge)??0
      for(let j=0;j<=1;j++){
        const p=7*sides[i+j],bit=j+1
        const point=[points[p],points[p+1],points[p+2]].join('/')
        record(point,!!(empty&bit),{key,row:0,edge,bit})
      }
    }
  }
  const straight=new Map<number,Map<number,number>>()
  const junctions=new Map<string,Map<number,number>>()
  let streets=0,corners=0
  for(const point of flush){
    const end=raised.get(point)
    if(!end)continue
    const {key,row,edge,bit}=end
    const entries=(key?junctions.get(key):straight.get(row))??new Map<number,number>()
    entries.set(edge,(entries.get(edge)??0)|bit)
    if(key){
      junctions.set(key,entries)
      corners++
    }else{
      straight.set(row,entries)
      streets++
    }
  }
  const runs:NonNullable<StreetPlan['kerbEnds']>=[]
  for(const [row,edges] of straight)for(const [edge,mask] of edges)runs.push([row,edge,mask])
  const patches=Object.fromEntries([...junctions].map(([key,entries])=>[key,[...entries]]))
  return {runs,patches,streets,corners}
}

if(import.meta.main){
  const [input,output,...lines]=process.argv.slice(2)
  const scenes=resolve(process.env.METRO_DIR??'public/api','scenes')
  const verify=output==='--verify'
  if(!verify)await mkdir(output)
  for(const id of lines){
    const {roads,tiles}=await streetScene(id,scenes,input)
    const file=id+'.gz'
    const plan=JSON.parse(gunzipSync(await Bun.file(join(input,file)).bytes()).toString()) as StreetPlan
    const {runs,patches,streets,corners}=kerbEnds(roads,tiles)
    if(verify){
      assert.deepEqual(plan.kerbEnds??[],runs,id+' 直路收边与实绘位置不符')
      for(const [key,sheet] of Object.entries(plan.tiles)){
        assert.deepEqual(sheet.kerbEnds??[],patches[key]??[],id+' 路口收边不符 '+key)
      }
    }else{
      assert(!plan.kerbEnds&&!Object.values(plan.tiles).some(sheet=>sheet.kerbEnds))
      if(runs.length)plan.kerbEnds=runs
      for(const [key,ends] of Object.entries(patches))plan.tiles[key].kerbEnds=ends
      await Bun.write(join(output,file),gzipSync(JSON.stringify(plan),{level:6}))
    }
    console.log(id,streets,'处直路收边',corners,'处街角收边')
  }
}
