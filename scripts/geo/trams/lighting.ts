#!/usr/bin/env bun
/** 旧路网的灯杆有时只剩上半截。按双向走行范围检查整根灯杆及灯臂，在新路缘另选落点。 */
import {strict as assert} from 'node:assert'
import {readFileSync,writeFileSync} from 'node:fs'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {fullTrip} from '../../../src/game/network'
import {edgeAt} from '../../../src/world/roads'
import {NO_OVERHEAD} from '../../../src/world/viaduct'
import {avenueSection,detachedRails} from '../../../src/world/tram-avenue'
import {bridgeCamera} from '../../../src/world/tram-bridge'
import {roadPoint} from '../../../src/world/tram-street'
import {SpatialGrid} from '../chongqing/clearance'
import {TramSpace} from '../tram-space'

interface Zone {x:number;y:number;z:number;radius:number;kind:'road'|'track'|'camera'}
const results:Record<string,{omit:number[][];posts:number[][];fences:number[][]}>={}
for(const id of ['dl201','dl202']){
  const areas=new SpatialGrid<Zone>()
  const route=fullTrip(id)
  const forward=new Track(new Train('T01',route))
  const reverse=new Track(new Train('T02',{...route,from:route.to,to:0}))
  const space=new TramSpace(forward)
  const mark=(zone:Zone)=>areas.insert(zone,zone.x,zone.z,zone.x,zone.z,zone.radius+8)
  for(const track of [forward,reverse]){
    for(let d=-360;d<track.length+360;d++){
      const section=avenueSection(track,d)
      const frame=track.frame(d)
      const mid=frame.local(-track.gap(d)*.5,0)
      mark({...mid,radius:5.68,kind:'track'})
      mark({x:section.x,y:section.y,z:section.z,radius:section.half+2.86,kind:'road'})
      const view=bridgeCamera(track,d)
      if(!view)continue
      const eye=frame.local(view.x,view.height,-view.lead)
      const focus=frame.local(view.focus,view.elevation,view.tail)
      for(const t of [0,.16,.32,.5,.66]){
        const p=eye.clone().lerp(focus,t)
        mark({...p,radius:1.04,kind:'camera'})
      }
    }
  }
  const conflict=(x:number,y:number,z:number,reach:number,height:number,replacement=false)=>{
    for(const zone of areas.at(x,z)??[]){
      if(replacement && zone.kind==='road')continue
      if(y>zone.y+6.6 || y+height<zone.y-1.6)continue
      if((x-zone.x)**2+(z-zone.z)**2<(zone.radius+reach)**2)return true
    }
    return false
  }
  const omit:number[][]=[],posts:number[][]=[],fences:number[][]=[]
  let total=0
  for(const [key,road] of space.scene.roads.entries()){
    if(road.rank<3 && !road.bridge)continue
    for(let i=1;i<road.points.length/5;i++){
      const a=edgeAt(road,i-1),b=edgeAt(road,i)
      if(a.junction || b.junction)continue
      // 同一段旧护栏和立柱一起取消。只裁掉中央部分会留下孤立的短杆和反光块。
      if([a,b].some(edge=>[-1,1].some(side=>{
        const k=side*(edge.half+.14)
        return conflict(edge.x+edge.rightX*k,edge.y,edge.z+edge.rightZ*k,1.15,.88,true) ||
          areas.at(edge.x,edge.z)?.some(zone=>zone.kind==='road' && Math.abs(zone.y-edge.y)<4 &&
            Math.hypot(edge.x+edge.rightX*k-zone.x,edge.z+edge.rightZ*k-zone.z)<zone.radius+1.5)
      }))){
        const previous=fences.at(-1)
        if(previous && previous[0]===key && previous[2]===i-1)previous[2]=i
        else fences.push([key,i,i])
      }
      if(road.rank<3 || ((road.points[i*5+4]|road.points[i*5-1])&NO_OVERHEAD))continue
      const over=(n:number,phase:number)=>Math.floor((a.distance+phase)/n)!==Math.floor((b.distance+phase)/n)
      const sign=!!road.name && over(635,391)
      if(!over(41,8) && !sign)continue
      total++
      const x=b.x+(b.half+.28)*b.rightX,z=b.z+(b.half+.28)*b.rightZ
      if(conflict(x,b.y,z,sign?6.28:3.32,9.24))omit.push([key,i])
    }
  }
  if(id==='dl202'){
    // 让灯杆立在连续步道内侧，避免挡住路口、行人和桥上临街一侧的外景机位。
    for(let at=5350;at<8680;at+=20){
      if(!detachedRails(at) || Math.abs(at-7362)<27)continue
      // 学苑广场人行天桥覆盖 7390 米处灯臂。沿同一侧路缘顺延，避开桥身和梯口。
      const site=at===7390?7396:at
      const d=site-forward.chainage(0)
      const section=avenueSection(forward,d)
      const side=at%40===10?-1:1
      const p=roadPoint(section,side,10.367)
      if(conflict(p.x,p.y,p.z,2.4,8.52,true))continue
      const item=space.blocked({...p,y:p.y+.25},.44,8.29)
      if(item && item!=='路面' && item!=='路灯')continue
      posts.push([site,side])
    }
  }
  results[id]={omit,posts,fences}
  console.log(id,'核对',total,'个灯杆及路牌，避开',omit.length,'处，沿新路缘补设',posts.length,'盏')
}
const raw=JSON.stringify(results)+'\n'
if(process.argv[2])writeFileSync(process.argv[2],raw,{flag:'wx'})
else assert.equal(readFileSync('src/world/tram-lighting.json','utf8'),raw)
