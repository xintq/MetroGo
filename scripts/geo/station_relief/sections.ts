#!/usr/bin/env bun
/** 以两股轨道的中点为起点，从行车三角网提取横断面和真实相交的楼栋，另供核查页按线加载。 */
import {strict as assert} from 'node:assert'
import {join,resolve} from 'node:path'
import {gunzipSync,gzipSync} from 'node:zlib'
import {mkdir} from 'node:fs/promises'
import {lines,fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track,surveyAt} from '../../../src/world/track'
import {exteriorPlots} from '../../../src/world/building-plots'
import {housingFloor} from '../../../src/world/roof-courts'
import {riverBanks} from '../../../src/world/river-city'
import {groundAt,type GeoTile} from '../../../src/world/street-projection'
import {Terrain} from '../chongqing/clearance'
import {stationSlices} from './frames'

const root=resolve(process.env.METRO_DIR??'public/api')
const output=process.argv[2]
if(output)await mkdir(output,{recursive:true})
const right=[...Array.from({length:24},(_,i)=>i+1),...Array.from({length:18},(_,i)=>26+i*2),
             ...Array.from({length:28},(_,i)=>65+i*5)]
const x=[...right.map(n=>-n).reverse(),0,...right]
const dm=(value:number)=>Math.round(value*10)
const ticks=x.map(dm)
const edgeAudit={cuts:0,additional:0,betweenTicks:0,probes:0,minDecimetres:Infinity,homes:0,decks:0}
interface SectionPart{
  coords:number[]
  height:number
  base:number
  station?:GeoTile['crossingStation']
  kind?:2|3|4|5
}
let visits=0,sections=0,totalBytes=0
for(const line of lines){
  if(line.stations.every(stop=>stop.type==='tunnel'))continue
  const scene=await Bun.file(join(root,'scenes',line.id+'.gz')).bytes()
  const {tiles}=JSON.parse(gunzipSync(scene).toString()) as {tiles:Record<string,GeoTile>}
  const track=new Track(new Train('T01',fullTrip(line.id)))
  const terrain=new Terrain(tiles)
  const raw=new Map(Object.values(tiles).map(tile=>[tile,{...tile,slopes:undefined}]))
  const buildings:{x:number;z:number;radius:number;plot:SectionPart}[]=[]
  const water=track.rivers.length?riverBanks(track.rivers):undefined
  function addBuilding(plot:SectionPart){
    const {coords}=plot
    let x=0,z=0,radius=0
    for(let i=0;i<coords.length;i+=2){
      x+=coords[i]*2/coords.length
      z+=coords[i+1]*2/coords.length
    }
    for(let i=0;i<coords.length;i+=2)radius=Math.max(radius,Math.hypot(coords[i]-x,coords[i+1]-z))
    buildings.push({x,z,radius,plot})
  }
  for(const tile of Object.values(tiles)){
    for(const plot of exteriorPlots(tile,water)){
      const usage=tile.surveyed?.[plot.index]?.[1]
      if(usage==='carpark')addBuilding({...plot,kind:4})
      else if(usage==='tower')addBuilding({...plot,kind:5})
      else addBuilding(plot)
    }
    for(const court of tile.courts??[]){
      addBuilding({coords:court.outline,base:court.top-court.thickness,height:court.thickness,kind:3})
      for(const tower of court.towers){
        addBuilding({coords:tower.outline,base:court.top,height:tower.storeys*housingFloor,kind:2})
      }
    }
  }
  const stationRows:Record<number,object[]>={}
  for(const [index,stop] of line.stations.entries()){
    if(stop.type==='tunnel')continue
    const center=surveyAt(line.id,index)
    const station=track.frame(track.distanceAt(center))
    const local=buildings.filter(p=>Math.hypot(p.x-station.x,p.z-station.z)<780+p.radius)
    const rows:object[]=[]
    for(const {d,frame,gap,mid,c,s} of stationSlices(track,index)){
      function readGround(value:number){
        const px=mid.x+value*c,pz=mid.z-value*s
        const current=terrain.ground(px,pz)
        assert(current,line.id+' '+stop.name+' 断面缺少近景地表')
        const previous=groundAt(raw.get(current.parcel.tile)!,px,pz)
        assert(previous!==undefined)
        return [dm(current.y-frame.y),dm(previous-frame.y)]
      }
      const after:number[]=[],before:number[]=[]
      for(const value of x){
        const [now,was]=readGround(value)
        after.push(now)
        before.push(was)
      }
      const roofs:number[][]=[]
      for(const item of local){
        if(Math.abs((item.x-mid.x)*s+(item.z-mid.z)*c)>item.radius)continue
        const {coords,base,height}=item.plot
        const hits:number[]=[]
        for(let i=0,j=coords.length-2;i<coords.length;j=i,i+=2){
          const ax=coords[j]-mid.x,az=coords[j+1]-mid.z
          const bx=coords[i]-mid.x,bz=coords[i+1]-mid.z
          const from=ax*s+az*c,to=bx*s+bz*c
          if((from<0)===(to<0))continue
          const t=from/(from-to)
          hits.push((ax+t*(bx-ax))*c-(az+t*(bz-az))*s)
        }
        hits.sort((a,b)=>a-b)
        for(let i=0;i+1<hits.length;i+=2){
          const a=Math.max(-200,hits[i]),b=Math.min(200,hits[i+1])
          if(b-a<=.4)continue
          const record=[dm(a),dm(b),dm(base-frame.y),dm(height)]
          if(item.plot.station){
            // 架空站房和江边路之间是透空层。只画断面真正切到的支柱。
            record.push(1)
            const {axis,columns}=item.plot.station
            const [x,z,turn]=axis
            const extent=Math.abs(Math.sin(turn-frame.yaw))*.98+Math.abs(Math.cos(turn-frame.yaw))*.915
            for(const [meter] of columns)for(const side of [-4.6,8.35]){
              const px=x+Math.cos(turn)*side-Math.sin(turn)*meter-mid.x
              const pz=z-Math.sin(turn)*side-Math.cos(turn)*meter-mid.z
              if(Math.abs(px*s+pz*c)>extent)continue
              const lateral=px*c-pz*s
              if(lateral>=a && lateral<=b)record.push(dm(lateral))
            }
          }else if(item.plot.kind){
            record.push(item.plot.kind)
            if(item.plot.kind===2)edgeAudit.homes++
            if(item.plot.kind===3)edgeAudit.decks++
          }
          roofs.push(record)
        }
      }
      // 远景的固定刻度相隔 5 米，可能跨过整段窄楼或把墙外的陡坡连到首层之上。
      // 在楼角、柱位及缺少内点的窄段补测。横向和高度都保存为分米。
      const extra=new Set<number>()
      for(const [a,b,,,open,...posts] of roofs){
        extra.add(a)
        extra.add(b)
        if(open)for(const post of posts)extra.add(post)
        if(!ticks.some(v=>a<v && v<b)){
          extra.add(Math.round((a+b)*.5))
          edgeAudit.betweenTicks++
        }
      }
      const edges:number[][]=[]
      if(roofs.length){
        const levels=new Map(ticks.map((v,i)=>[v,after[i]]))
        for(const lateral of [...extra].sort((a,b)=>a-b)){
          if(levels.has(lateral))continue
          const [now,was]=readGround(lateral/10)
          edges.push([lateral,now,was])
          levels.set(lateral,now)
        }
        for(const [a,b,base] of roofs){
          let interior=false
          for(const [lateral,level] of levels){
            if(lateral<a || lateral>b)continue
            interior ||= lateral>a && lateral<b
            assert(level<base,line.id+' '+stop.name+' 断面墙角与地面相交 '+[d,lateral,level,base])
            edgeAudit.minDecimetres=Math.min(edgeAudit.minDecimetres,base-level)
            edgeAudit.probes++
          }
          assert(interior && levels.has(a) && levels.has(b),'断面楼基缺少测点')
          edgeAudit.cuts++
        }
        edgeAudit.additional+=edges.length
      }
      rows.push({d,after,before,roofs,gap:dm(gap),edges:edges.length?edges:undefined})
    }
    assert(rows.length>0,stop.name+' 缺少断面')
    stationRows[index]=rows
    visits++
    sections+=rows.length
  }
  const resource=line.id+'.gz'
  const text=JSON.stringify({x,stationRows})
  const file=join(output??join(root,'ground-sections'),resource)
  if(output)await Bun.write(file,gzipSync(text,{level:8}))
  const bytes=await Bun.file(file).bytes()
  assert(gunzipSync(bytes).toString()===text,line.id+' 地形横断面需要更新')
  totalBytes+=bytes.length
}
assert.equal(visits,238)
console.log('站旁地形横断面',JSON.stringify({visits,sections,totalBytes}))
console.log('断面两端和楼内取样',JSON.stringify(edgeAudit))
