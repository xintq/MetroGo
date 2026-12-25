/** 把独立车场桥接回正线。岔尖位置来自 OSM 共用节点，支承在打包时避让道路和既有柱位。 */
import {strict as assert} from 'node:assert'
import {Vector3} from 'three'
import {mix,smooth} from '../../src/world/primitives'
import {crossingFrames,type CrossingRail} from '../../src/world/railway-bridges'
import {junctions,type Turnout} from '../../src/world/turnouts'
import type {CrossingSpace} from './crossing-space'

const encode=(p:Vector3)=>[Math.round(p.x*100),Math.round(p.y*100),Math.round(p.z*100)]

export function connectDepot(space:CrossingSpace,rail:CrossingRail){
  const plan=junctions.find(j=>j.way===rail.ways[0])
  if(!plan)return
  const track=space.primary
  assert.equal(track.line.id,plan.line)
  const frames=crossingFrames(rail)
  const mouth=plan.head?frames[0]:frames.at(-1)!
  const exits=[plan.main,plan.back].filter((v):v is number=>v!==undefined)
  const mono=rail.style==='beam'
  const distance=Math.max(...exits.map(v=>Math.abs(v-plan.near)))
  const direction=Math.sign(exits[0]-plan.near)
  const before=plan.first,after=plan.second
  const lead:Turnout={tracks:[],supports:[]}
  const axle=track.frame(track.distanceAt(plan.near))
  const heading=Math.sign(Math.cos(mouth.yaw-axle.yaw))
  const approachSign=plan.head?-1:1
  const endSlope=approachSign*Math.tan(mouth.pitch)
  const startSlope=direction*Math.tan(axle.pitch)
  const lane=(s:number,back:boolean)=>{
    const target=back?plan.back!:plan.main!
    const span=target-plan.near
    const ratio=(s-plan.near)/span
    const d=track.distanceAt(s)
    const f=track.frame(d)
    const gap=track.gap(d)
    // 按横断面排序，避免两幅线的 OSM 节点顺序相反时，支线在桥端交叉。
    const offset=rail.gap?(back?1:-1)*rail.gap*.5:0
    const start=mouth.local(-offset*heading,0)
    const left=(axle.x-start.x)*Math.cos(axle.yaw)+(start.z-axle.z)*Math.sin(axle.yaw)
    let across=mix(left,back?gap:0,smooth((ratio-.14)/.86))
    if(after!==undefined){
      const shoulder=gap*.5+offset
      across=s<=after?mix(left,shoulder,smooth((s-plan.near)/(after-plan.near))):
        mix(shoulder,back?gap:0,smooth((s-after)/(target-after)))
    }
    const p=f.local(-across,0)
    // 桥端延续引桥的坡度，用三次曲线收回正线纵坡，避免接触线在两段之间折断。
    const joinLength=mono?43:Math.min(50,.52*Math.abs(span))
    const along=Math.abs(s-plan.near)
    const u=Math.min(1,along/joinLength)
    p.y=f.y+(start.y-axle.y)*(1-smooth(u))+(endSlope-startSlope)*along*(1-u)**2
    const fraction=smooth(Math.abs(s-plan.near)/8)
    const tangent=axle.local(-left,0)
    p.x+=(start.x-tangent.x)*(1-fraction)
    p.z+=(start.z-tangent.z)*(1-fraction)
    return p
  }
  const segments:{a:Vector3;b:Vector3}[]=[]
  const add=(start:number,end:number,sample:(s:number,t:number)=>Vector3)=>{
    const steps=Math.ceil(Math.abs(end-start)/1.8)
    const points:Vector3[]=[]
    for(let i=0;i<=steps;i++){
      const t=i/steps
      const p=sample(mix(start,end,t),t)
      const previous=points.at(-1)
      if(previous)segments.push({a:previous,b:p})
      points.push(p)
    }
    return points.map(encode)
  }
  for(const back of [false,true]){
    const to=back?plan.back:plan.main
    if(to!==undefined)lead.tracks.push(add(plan.near,to,s=>lane(s,back)))
  }
  if(before!==undefined && after!==undefined){
    lead.cross=[false,true].map(back=>add(before,after,(s,t)=>lane(s,back).lerp(lane(s,!back),smooth(t))))
  }
  const gaps=Math.ceil(distance/(mono?24:29))
  const reference=plan.main===undefined
  let last=0
  for(let i=1;i<gaps;i++){
    const aim=distance*i/gaps
    let placed=false
    for(const delta of [0,-2,2,-4,4,-6,6,-8,8,-10,10]){
      const along=aim+delta
      if(along-last<14 || distance-along<13)continue
      const s=plan.near+direction*along
      const f=track.frame(track.distanceAt(s))
      const left=lane(s,reference)
      const right=plan.back!==undefined && !reference?lane(s,true):left
      const mid=left.clone().lerp(right,.5)
      const ground=space.ground.ground(mid.x,mid.z)
      if(!ground || ground.y>mid.y-4.19)continue
      const width=left.distanceTo(right)+(mono?2.54:3.58)
      const clear=(x:number,z:number,r:number,low:number,high:number)=>{
        const hits=space.obstacles(x,z,r,low,high)
        // 道岔自身承担汇入正线的荷载。正线的既有柱身在 reserveSupports 中单独列为公路柱。
        hits.delete('轨道')
        hits.delete('树木')
        return !hits.size
      }
      const top=mid.y-(mono?1.49:1.84)
      if(!clear(mid.x,mid.z,1.21,ground.y-.58,top-.84))continue
      let blocked=false
      for(let offset=-width*.5;offset<width*.5;offset+=.6){
        if(!clear(mid.x+offset*Math.cos(f.yaw),mid.z-offset*Math.sin(f.yaw),.88,top-.95,top-.07))blocked=true
      }
      if(blocked)continue
      let low=ground.y
      for(const x of [-1.17,1.17])for(const z of [-1.17,1.17]){
        low=Math.min(low,space.ground.ground(mid.x+x,mid.z+z)?.y??low)
      }
      lead.supports.push([Math.round(mid.x*100),Math.round(mid.y*100),Math.round(mid.z*100),
        Math.round(f.yaw*10000),Math.round(width*100),Math.round((low-.72)*100)])
      space.add({kind:'铁路桥',bottom:low-.72,top,radius:1.22,outline:[mid.x,mid.z]})
      placed=true
      last=along
      break
    }
    assert(placed,rail.name+' 接线缺少落墩位置 '+aim)
  }
  for(const {a,b} of segments){
    space.add({kind:'铁路桥',bottom:Math.min(a.y,b.y)-(mono?1.49:1.9),top:Math.max(a.y,b.y)+(mono?0:5.4),
      radius:mono?1.09:2.27,outline:[a.x,a.z,b.x,b.z]})
  }
  rail.turnout=lead
  rail.ends[plan.head?0:1]='switch'
  if(plan.line==='dl12')rail.ends[0]='bank'
  if(plan.line==='cq4')rail.ends[1]='tunnel'
}
