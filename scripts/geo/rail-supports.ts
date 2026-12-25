import {strict as assert} from 'node:assert'
import {crossingDepth,crossingFrames,type CrossingRail} from '../../src/world/railway-bridges'
import {roadPose} from '../../src/world/road-flow'
import {roadDecks} from '../../src/world/road-overpasses'
import {type RailFrame} from '../../src/world/track'
import {crossingAt,crossings,riverSupports} from '../../src/world/river-city'
import {RoadSpace,pierPhase,pierSites,regularPier} from '../../src/world/viaduct'
import type {CrossingSpace,CrossingScene} from './crossing-space'
import type {Course} from './rail-courses'

/** 除道路网自带立柱外，也保留新增的公路桥墩、本线实际正反两个方向的墩柱和承台位置。 */
export function reserveSupports(space:CrossingSpace,scene:CrossingScene,anchors:number[],lower?:CrossingRail[]){
  const id=space.primary.line.id
  for(const [key,deck] of Object.entries(roadDecks[id]??{})){
    const road=scene.roads[Number(key)]
    for(const [d,side,base] of deck.piers){
      const p=roadPose(road,d,side)
      space.add({kind:'公路柱',bottom:base,top:p.y,radius:1,outline:[p.x,p.z]})
    }
  }
  const main=new RoadSpace(scene.roads,scene.tiles,lower)
  for(const cross of crossings[id]??[]){
    for(const {at,frame,base} of riverSupports(space.primary,cross,main)){
      if(!anchors.some(s=>Math.abs(s-at)<630))continue
      space.add({kind:'公路柱',bottom:base,top:frame.y-2.27,radius:3.82,outline:[frame.x,frame.z]})
    }
  }
  for(const track of [space.primary,space.reverse]){
    const mono=track.line.kind==='monorail'
    const spacing=mono?24:28
    const phase=pierPhase(track,spacing)
    for(let d=phase-spacing*6;d<track.length+165;d+=spacing){
      if(!anchors.some(at=>Math.abs(track.chainage(d)-at)<630))continue
      if(!regularPier(track,d) || crossingAt(track,d))continue
      if(track.coveredStation && Math.abs(d-track.coveredStation.distance)<27)continue
      for(const site of pierSites(track,d,main,mono)){
        for(const x of site.columns){
          const p=site.frame.local(site.center+x,0)
          space.add({kind:'公路柱',bottom:-Infinity,top:p.y-1.26,radius:mono?1.52:1.67,outline:[p.x,p.z]})
        }
      }
    }
  }
}

interface SpanSite {
  index:number
  feet:number[]
  price:number
  penalty:number
  previous:number
}

export function pierSizes(rail:CrossingRail){
  const river=rail.style==='river' || rail.style==='shared'
  const mono=rail.style==='beam'
  return {river,mono,depth:crossingDepth(rail.style),cap:river?1.64:mono?.94:1.04,
    radius:river?1.445:mono?.79:.98,half:rail.gap*.5+(mono?1.09:1.68)}
}

function support(rail:CrossingRail,space:CrossingSpace,f:RailFrame,index:number){
  const {depth,cap,radius,half,river,mono}=pierSizes(rail)
  const head=f.y-depth
  const clear=(x:number)=>{
    const p=f.local(x,0)
    const soil=space.ground.ground(p.x,p.z)?.y
    if(soil===undefined || soil>head-cap-1.1)return
    if(!river && space.water(p.x,soil,p.z))return
    const hits=space.obstacles(p.x,p.z,radius+.19,soil-.58,head-cap+.07)
    hits.delete('树木')
    if(hits.size)return
    const ground=[soil]
    for(const dx of [-radius,radius])for(const dz of [-radius,radius]){
      const foot=f.local(x+dx,0,dz)
      ground.push(space.ground.ground(foot.x,foot.z)?.y??soil)
    }
    return Math.round((Math.min(...ground)-.82)*100)
  }
  const feet:number[]=[]
  const middle=clear(0)
  if(middle!==undefined)feet.push(0,middle)
  else{
    for(const side of [-1,1]){
      for(let offset=1.5;offset<=24;offset+=.75){
        const x=side*offset
        const base=clear(x)
        if(base===undefined)continue
        feet.push(x*100,base)
        break
      }
    }
    if(!feet.length)return
    if(feet.length===4 && Math.abs(feet[0])<Math.abs(feet[2]) && Math.abs(feet[0])<=555)feet.splice(2,2)
    if(feet.length===4 && Math.abs(feet[2])<=555)feet.splice(0,2)
    // 鱼胡路的出段梁沿着路边起坡，用加长的偏心盖梁把单柱退到路肩。
    const limit=mono && rail.gap===0?975:720
    if(feet.length===2 && Math.abs(feet[0])>limit)return
  }
  const left=Math.min(-half,feet[0]*.01-radius*1.3)
  const right=Math.max(half,feet[feet.length-2]*.01+radius*1.3)
  for(let x=left;x<=right;x+=.5){
    const p=f.local(x,0)
    const hits=space.obstacles(p.x,p.z,river?1.18:.93,head-cap,head+.1)
    hits.delete('树木')
    if(hits.size)return
  }
  let penalty=(right-left-half*2)*.138
  if(feet.length===4)penalty+=.52
  return {index,feet,penalty,price:Infinity,previous:-1}
}

export function distribute(rail:CrossingRail,space:CrossingSpace){
  const frames=crossingFrames(rail)
  const {river,mono,radius,depth}=pierSizes(rail)
  const station=(index:number):SpanSite=>({index,feet:[],price:Infinity,penalty:0,previous:-1})
  const stations=[station(0)]
  stations[0].price=0
  for(const [index,frame] of frames.entries()){
    const item=support(rail,space,frame,index)
    if(item)stations.push(item)
  }
  stations.push(station(frames.length-1))
  const ideal=river?62:mono?24:32
  for(let i=1;i<stations.length;i++){
    const current=stations[i]
    for(let j=i-1;j>=0;j--){
      const prior=stations[j]
      const distance=(current.index-prior.index)*3
      const edge=!j || i===stations.length-1
      if(distance<ideal*.44 && !edge)continue
      const target=edge?3:ideal
      const cost=prior.price+current.penalty+.68+(Math.abs(distance-target)/(edge?4:ideal*.37))**2
      if(cost>=current.price)continue
      current.previous=j
      current.price=cost
    }
  }
  for(let i=stations.at(-1)!.previous;i>0;i=stations[i].previous){
    const {index,feet}=stations[i]
    rail.piers.unshift([index,...feet])
    for(let j=0;j<feet.length;j+=2){
      const f=frames[index],p=f.local(feet[j]*.01,0)
      space.add({kind:'铁路桥',bottom:feet[j+1]*.01,top:f.y-depth,radius,outline:[p.x,p.z]})
    }
  }
  for(let i=1;i<frames.length;i++){
    const a=frames[i-1],b=frames[i]
    const half=rail.gap*.5+(mono?1.08:2.33)
    const high=mono?0:rail.style==='shared'?7.7:6.19
    space.add({kind:'铁路桥',bottom:Math.min(a.y,b.y)-depth,top:Math.max(a.y,b.y)+high,radius:half,
      outline:[a.x,a.z,b.x,b.z]})
  }
}

/** 两端若实际接山，先在接触坡面处收口，不让桥梁藏进山体。 */
export function gradeCourse(space:CrossingSpace,course:Course){
  const {nodes,site,hits,style,gap,section}=course
  const rail:CrossingRail={name:site.name,ways:site.ways,at:hits.map(e=>e.at),style,gap:Math.round(gap*100)/100,
    points:[],piers:[],ends:['open','open']}
  if(course.companion){
    rail.name='刘家坪东站支线返程引桥'
    rail.ways=[site.companion!]
  }
  if(site.underProfile)rail.lower=true
  const frames=course.trackSection()
  const soil=(i:number)=>{
    const f=frames[i]
    let high=-Infinity
    for(const offset of [-section,0,section]){
      const p=f.local(offset,0)
      const floor=space.ground.ground(p.x,p.z)?.y
      if(floor===undefined)return Infinity
      high=Math.max(high,floor)
    }
    return high
  }
  let start=0,end=nodes.length-1
  const center=nodes.findIndex(p=>p.s>=0)
  // 桥台的一段压入接线路堤。下层引桥在不够容纳盖梁和立柱的地方转为桥台。
  const limit=crossingDepth(style)+(site.underProfile?1.95:0)
  for(let i=center;i>=0;i--){
    if(soil(i)<nodes[i].y-limit)continue
    rail.ends[0]='bank'
    start=i+1
    break
  }
  for(let i=center;i<nodes.length;i++){
    if(soil(i)<nodes[i].y-limit)continue
    rail.ends[1]='bank'
    end=i-1
    break
  }
  if(style==='shared')rail.ends=['tunnel','tunnel']
  assert(start<center && end>center,site.name+' 接坡进入交叉处')
  if(course.platform){
    const [a,b]=course.platform
    assert(nodes[start].s<a && nodes[end].s>b,rail.name+' 接坡未延伸到站台')
    rail.platform=[nodes.findIndex(p=>p.s>=a)-start,nodes.findIndex(p=>p.s>=b)-start]
  }
  for(let i=start;i<=end;i++){
    const p=nodes[i]
    rail.points.push([Math.round(p.x*100),Math.round(p.y*100),Math.round(p.z*100)])
  }
  return rail
}
