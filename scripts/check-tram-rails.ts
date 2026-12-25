#!/usr/bin/env bun
/** 从提交给 WebGL 的顶点读出钢轨断面，逐块检查端点、轨距和方向。 */
import {strict as assert} from 'node:assert'
import {Color,Vector3,type BufferGeometry} from 'three'
import {fullTrip} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'
import {BLOCK} from '../src/world/infrastructure'
import {tramRails} from '../src/world/tram-rails'
import {intersections} from '../src/world/tram-way'
import {streetKey} from '../src/world/tram-street'
import {tramEnds} from '../src/world/tram-terminals'

function railHeads(geometry:BufferGeometry,meters:number){
  const positions=geometry.getAttribute('position')
  const normals=geometry.getAttribute('normal')
  const colors=geometry.getAttribute('color')
  const rail=new Color(0xa6a7a4)
  const centers:Vector3[]=[]
  const edges:Vector3[]=[]
  for(let i=0;i<positions.count;i+=2){
    if(normals.getY(i)<.95 || Math.abs(colors.getX(i)-rail.r)>1e-6)continue
    const a=new Vector3().fromBufferAttribute(positions,i)
    const b=new Vector3().fromBufferAttribute(positions,i+1)
    assert(Math.abs(a.distanceTo(b)-.068)<.0012,'轨头宽度异常')
    edges.push(a,b)
    centers.push(a.clone().lerp(b,.5))
  }
  const count=centers.length/4
  assert(Number.isInteger(count) && count>=meters/2+1)
  return {centers,edges,count}
}

function inspect(track:Track){
  let worstGauge=0,maxAngle=0,joints=0,sections=0
  const ends:Vector3[]=[]
  const previous:Vector3[]=[]
  const limits=tramEnds(track)
  let length=0
  for(let start=-BLOCK;start<limits.last.cut;start+=BLOCK){
    const from=Math.max(start,limits.first.cut)
    const to=Math.min(start+BLOCK,limits.last.cut)
    const {steel,deck}=tramRails(track,from,to-from,intersections[track.line.id])
    length+=to-from
    const {centers,edges,count}=railHeads(steel,to-from)
    for(let rail=0;rail<4;rail++){
      const first=rail*count,last=first+count-1
      if(ends.length>=8){
        for(let i=0;i<2;i++)assert(ends[rail*2+i].equals(edges[first*2+i]),'街区交界断轨 '+start)
        joints++
      }
      ends[rail*2]=edges[last*2]
      ends[rail*2+1]=edges[last*2+1]
      for(let i=first;i<last;i++){
        const segment=centers[i+1].clone().sub(centers[i])
        assert(segment.length()>.15 && segment.length()<3.1)
        if(previous[rail])maxAngle=Math.max(maxAngle,segment.angleTo(previous[rail]))
        previous[rail]=segment
        if(rail%2===0){
          worstGauge=Math.max(worstGauge,Math.abs(centers[i].distanceTo(centers[i+count])-1.435))
          sections++
        }
      }
    }
    steel.dispose()
    deck.dispose()
  }
  assert.equal(length,limits.last.cut-limits.first.cut)
  const geographic=new Track(new Train('T02',fullTrip(track.line.id)),true)
  let stationShift=0
  for(const stop of track.stops){
    const measured=geographic.frame(stop.at-track.trainLength*.5)
    const reverse=track.line.id==='dl202' && track.stops[0].at>track.stops.at(-1)!.at
    const smooth=track.frame(stop.distance-track.trainLength*.5,reverse)
    stationShift=Math.max(stationShift,Math.hypot(measured.x-smooth.x,measured.z-smooth.z))
  }
  const entry={key:streetKey(track),length,joints,sections,worstGauge,stationShift,maxTurnDegrees:maxAngle*180/Math.PI}
  console.log(JSON.stringify(entry))
  assert(worstGauge<.001 && stationShift<.005 && maxAngle<.035)
  return entry
}

const report=[]
for(const id of ['dl201','dl202'])for(const reverse of [false,true]){
  const route=fullTrip(id)
  if(reverse)[route.from,route.to]=[route.to,route.from]
  report.push(inspect(new Track(new Train('T01',route))))
}
if(process.argv.includes('--report'))await Bun.write('docs/tram-rails.json',JSON.stringify(report,null,2)+'\n')
