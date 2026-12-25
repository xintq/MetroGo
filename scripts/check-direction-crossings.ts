#!/usr/bin/env bun
/** 用两股轨道分别和原地图求交的清单，反查只有返程经过的桥。交点数量与独立桥数分开统计。 */
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {join} from 'node:path'
import {fullTrip,lines} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track,trackStructure} from '../src/world/track'
import {edgeAt,type Road} from '../src/world/roads'
import {footbridges} from '../src/world/footbridges'
import {directionalContacts,roadLevels} from './geo/road-crossings'
import {railContacts} from './geo/rail-sites'

const root=process.env.METRO_DIR??'public/api'
type Shared=[string,number,number,number,number,number,number]
const shared=JSON.parse(gunzipSync(await Bun.file(join(import.meta.dir,'geo/crossing-nodes.json.gz')).bytes()).toString()) as Shared[]
const junctions=new Set<string>()
for(const [id,side,i,way,track,node,at] of shared){
  const hit=directionalContacts[id][side][i]
  assert(hit.way===way && hit.rail===track && hit.tags.railway && node>0)
  assert(hit.start-.06<=at && at<=hit.end+.06,id+' 共用节点不在该交点上')
  junctions.add([id,side,i].join('/'))
}
assert.equal(junctions.size,shared.length)
const walking=new Set(['cycleway','footway','pedestrian','steps','path'])
// 兰海高速两条匝道在模型中共用一段合流桥面。取整个路口核验，不用正线轴上最近的一条代替。
const branches:Record<number,number[]>={
  235468356:[1976],
  863183785:[762],
  1563192517:[3214,3215,3216],
  533420278:[3214,3215,3216],
}

function checkExtraRoad(track:Track,at:number,roads:Road[],way:number){
  const frame=track.frame(track.distanceAt(at),true)
  const indices=branches[way]
  assert(indices,track.line.id+' 返程新增未复核道路 '+way)
  let distance=Infinity,difference=Infinity
  const roadParts=[]
  for(const key of indices){
    const road=roads[key]
    assert(road.bridge && !road.retired,track.line.id+' 缺少下层公路桥 '+key)
    let offset=Infinity,drop=Infinity
    for(let i=1;i<road.points.length/5;i++){
      const a=edgeAt(road,i-1),b=edgeAt(road,i)
      const dx=b.x-a.x,dz=b.z-a.z
      const u=(frame.x-a.x)*dx+(frame.z-a.z)*dz
      const t=Math.max(0,Math.min(1,u/Math.max(.0001,dx*dx+dz*dz)))
      const gap=Math.hypot(frame.x-a.x-t*dx,frame.z-a.z-t*dz)
      if(gap>=offset)continue
      offset=gap
      drop=frame.y-a.y-t*(b.y-a.y)
    }
    assert(drop>6.85 && offset<road.width*.5+1.5,'返程下层匝道偏离交点 '+way+' '+key)
    roadParts.push({key,offset:+offset.toFixed(3),drop:+drop.toFixed(3)})
    distance=Math.min(distance,offset)
    difference=Math.min(difference,drop)
  }
  assert(distance<3.5 && difference>6.85)
  return {id:track.line.id,at,way,roadParts}
}

function counters(){
  return {contacts:0,onBridge:0,roads:0,upperRoad:0,lowerRoad:0,sameLayer:0,construction:0,
    upperWalk:0,lowerWalk:0,rail:0,shared:0,upperRail:0,lowerRail:0,otherRail:0,undergroundRail:0,
    structure:0,outlines:0,outlineSamples:0,outlineEnds:0,slopes:0,water:0,nearBoundary:0,unconfirmed:0}
}
const summary=counters()
const report=[]
const extraRoads:ReturnType<typeof checkExtraRoad>[]=[]
const extraRail:{id:string;at:number;way:number;relation:'above'|'below'}[]=[]
const uncertainties:{id:string;back:boolean;way:number;start:number;end:number}[]=[]
const directions=[0,0]
const knownRoutes=lines.map(line=>line.id).sort()
assert.deepEqual(Object.keys(directionalContacts).sort(),knownRoutes)
for(const line of lines){
  const id=line.id
  const track=new Track(new Train('T01',fullTrip(id)))
  const surveyed=railContacts(id)
  const sets=directionalContacts[id]
  const hasBridge=sets.some(rows=>rows.some(row=>row.tags.highway && row.tags.bridge && row.tags.bridge!=='no'))
  const roads:Road[]=hasBridge?JSON.parse(gunzipSync(await Bun.file(join(root,'scenes',id+'.gz')).bytes()).toString()).roads:[]
  const levels=hasBridge?roadLevels(id,roads):[]
  const compared=sets.map((rows,side)=>{
    const tally=counters()
    const back=side===1
    directions[side]+=rows.length
    for(const [index,entry] of rows.entries()){
      const {start,end,tags,way,railLayer}=entry
      const at=(start+end)*.5
      const kind=trackStructure(id,at,back)
      const deck=kind==='elevated'
      const nearby=deck || trackStructure(id,at-4,back)==='elevated' || trackStructure(id,at+4,back)==='elevated'
      const flag=tags.bridge && tags.bridge!=='no'
      const above=Number(tags.layer??1)>Number(railLayer??0)
      const same=Number(tags.layer??1)===Number(railLayer??0)
      const below=Number(tags.layer)<0 || tags.tunnel && tags.tunnel!=='no' || tags.location==='underground'
      const label=[id,back?'返':'正',start,end,way].join(' ')
      if(entry.railClass==='bridge')assert(nearby,label+' 有桥标注但没有对应高架')
      tally.contacts++
      if(deck)tally.onBridge++
      if(tags.highway){
        tally.roads++
        if(!flag){
          if(!below && line.kind!=='tram')assert(kind!=='ground',label+' 未核实地面交叉')
          continue
        }
        if(tags.highway==='construction'){
          tally.construction++
          continue
        }
        if(walking.has(tags.highway)){
          if(above){
            const independent=footbridges[id]?.some(span=>span.way===way)
            const pavement=id==='cq2' && [1417570349,1417570351].includes(way)
            assert(independent || pavement,label+' 缺少跨线天桥')
            tally.upperWalk++
          }else{
            assert(deck,label+' 下层步道上方缺少铁路桥')
            tally.lowerWalk++
          }
          continue
        }
        const road=levels.find(r=>r.way===way && r.upper===above && r.sameLayer===same)
        if(!road){
          assert(back && !above && !same && deck,label+' 机动车桥缺少结构')
          extraRoads.push(checkExtraRoad(track,at,roads,way))
        }
        if(above)tally.upperRoad++
        else if(same)tally.sameLayer++
        else tally.lowerRoad++
      }else if(tags.railway){
        tally.rail++
        if(junctions.has([id,side,index].join('/'))){
          tally.shared++
        }else if(flag){
          const bridge=surveyed.find(item=>item.way===way && item.relation===(above?'above':'below'))
          assert(bridge,label+' 缺少分层铁路桥')
          if(bridge.returnRail){
            assert(back && bridge.at===start && bridge.relation!=='junction')
            extraRail.push({id,at,way,relation:bridge.relation})
          }
          if(above)tally.upperRail++
          else tally.lowerRail++
        }else if(below)tally.undergroundRail++
        else{
          assert(deck,label+' 另有铁路交叉，需查明是否平交')
          tally.otherRail++
        }
      }else if(tags.man_made){
        tally.structure++
        if(tags.man_made==='bridge'){
          // 同一桥梁轮廓会分别与两股轨道相交。点状接触也要核对，不能只查区间总长度。
          assert(deck,label+' 桥梁轮廓中点缺少高架')
          tally.outlines++
          for(let m=Math.ceil(start-.5);m+.5<end;m++){
            tally.outlineSamples++
            if(trackStructure(id,m+.5,back)==='elevated')continue
            // 南纪门轨道大桥的轮廓比返程梁端多出 0.8 米，已计入桥头边界差。
            assert(back && id==='cq10' && way===1297385297 && m===6060 && end===6060.8,
              label+' 轮廓内桥面断开 '+m)
            tally.outlineEnds++
          }
        }else{
          assert(tags.man_made==='embankment' && back && id==='cq6' && way===555489372,
            label+' 未复查的边坡或构筑物')
          assert(kind==='ground' && track.cutting(track.distanceAt(at)),label+' 向家岗边坡应位于路堑内')
          tally.slopes++
        }
      }else{
        tally.water++
        if(kind!=='ground')continue
        if(nearby){
          assert(way===232155946 && end-start<.2,label+' 水岸跨过桥尾')
          tally.nearBoundary++
        }else{
          assert(way===1102219505 && id==='dl3',label+' 新的跨水点待核实')
          uncertainties.push({id,back,way,start,end})
          tally.unconfirmed++
        }
      }
    }
    assert.equal(tally.contacts,tally.roads+tally.rail+tally.water+tally.structure)
    assert.equal(tally.rail,tally.shared+tally.upperRail+tally.lowerRail+tally.otherRail+tally.undergroundRail)
    for(const key of Object.keys(summary) as (keyof typeof summary)[])summary[key]+=tally[key]
    return tally
  })
  report.push({id,forward:compared[0],reverse:compared[1]})
}
assert.deepEqual(directions,[2368,2299])
assert.deepEqual([summary.outlines,summary.outlineSamples,summary.outlineEnds,summary.slopes],[44,24547,1,1])
assert.deepEqual([summary.rail,summary.shared,summary.upperRail,summary.lowerRail],[549,249,65,34])
assert.deepEqual([summary.upperRoad,summary.lowerRoad,summary.sameLayer,summary.upperWalk],[141,241,4,14])
assert.deepEqual([extraRoads.length,extraRail.length,uncertainties.length],[4,7,2])
if(process.argv.includes('--report')){
  const data={directions,summary,extraRoads,extraRail,uncertainties,lines:report}
  await Bun.write('docs/map-update/direction-crossings.json',JSON.stringify(data,null,2)+'\n')
}
console.log(JSON.stringify({directions,summary}))
