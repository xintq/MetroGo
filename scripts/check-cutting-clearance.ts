#!/usr/bin/env bun
/** 直接读取运行时的裁剪纹理和实际墙板。路堑地面高于轨面是正常的，墙内须被裁掉。 */
import {strict as assert} from 'node:assert'
import {InstancedMesh,Matrix4,Vector3} from 'three'
import {fullTrip} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'
import {regularPier,RoadSpace} from '../src/world/viaduct'
import {BLOCK,buildRightOfWay,disposeRightOfWay} from '../src/world/infrastructure'
import {Materials} from '../src/world/primitives'
import {TrackClearance} from '../src/world/clearance'
import {crossingScene} from './geo/crossing-space'

type Range=[number,number]
const root=process.env.METRO_DIR??'public/api'
const records=await Bun.file(root+'/tracks.json').json() as Record<string,{cuttings?:Range[]}>
const materials=new Materials()
materials.surface=()=>materials.lit

function faceChecks(track:Track,space:RoadSpace,[a,b]:Range){
  const first=track.distanceAt(a),last=track.distanceAt(b)
  const start=Math.min(first,last),end=Math.max(first,last)
  assert.equal(track.environment(start-.01),'tunnel')
  assert.equal(track.environment(end+.01),'tunnel')
  const walls:Matrix4[]=[]
  const matrix=new Matrix4()
  const size=new Vector3()
  let caps=0,margin=Infinity
  for(let block=BLOCK*Math.floor(start/BLOCK);block<=end;block+=BLOCK){
    const group=buildRightOfWay(materials,track,block,true)
    for(const mesh of group.children){
      if(!(mesh instanceof InstancedMesh) || mesh.geometry!==materials.box)continue
      for(let i=0;i<mesh.count;i++){
        mesh.getMatrixAt(i,matrix)
        size.setFromMatrixScale(matrix)
        if(Math.abs(size.x-.61)<.001 && size.y>5.95 && size.y<7.12)walls.push(matrix.clone().invert())
        if(Math.abs(size.x-.84)>.001 || Math.abs(size.y-.19)>.001)continue
        caps++
        for(const z of [-.5,0,.5]){
          const top=new Vector3(0,0,z).applyMatrix4(matrix)
          const clear=top.y-space.elevation(top.x,top.z)
          assert(clear>0,'向家岗挡墙压顶低于土坡 '+clear)
          margin=Math.min(margin,clear)
        }
      }
    }
    disposeRightOfWay(group)
  }
  assert(caps===walls.length && walls.length>=58 && walls.length%2===0)
  const tmp=new Vector3()
  let faces=0,maxGrade=0
  for(let d=start-200;d<end+350;d+=.25){
    const f=track.frame(d),next=track.frame(d+.25)
    const grade=Math.abs(f.y-next.y)/Math.hypot(f.x-next.x,f.z-next.z)
    assert(grade<.039,'向家岗洞口纵坡异常 '+grade)
    maxGrade=Math.max(grade,maxGrade)
    if(d<=start+2 || d>=end-2)continue
    assert(!regularPier(track,d),'路堑内不应设正线高架墩')
    const gap=track.gap(d)
    const deck=track.deckFrame(d)
    for(const side of [-1,1]){
      const center=deck.local(-gap/2+side*(gap/2+3.61),1.5)
      assert(!space.occupied(center.x,center.z,deck.y,.4),'地面道路侵入路堑')
      assert(walls.some(inverse=>{
        tmp.copy(center).applyMatrix4(inverse)
        return Math.max(Math.abs(tmp.x),Math.abs(tmp.y),Math.abs(tmp.z))<.50001
      }),'向家岗挡墙中断 '+track.chainage(d))
      faces++
    }
  }
  return {walls:walls.length,faces,minMargin:+margin.toFixed(3),maxGrade:+maxGrade.toFixed(6)}
}

const summary={cuts:0,directions:0,samples:0,clipped:0,intrusions:0}
const rows=[]
for(const [id,record] of Object.entries(records)){
  if(!record.cuttings?.length)continue
  const scene=crossingScene(id)
  const space=new RoadSpace(scene.roads,scene.tiles)
  for(const range of record.cuttings){
    const [a,b]=range
    summary.cuts++
    for(const back of [false,true]){
      const trip=fullTrip(id)
      if(back)[trip.from,trip.to]=[trip.to,trip.from]
      const track=new Track(new Train('T01',trip))
      const mask=new TrackClearance(track)
      const edge=track.line.kind==='monorail'?2.425:3.305
      let samples=0,clipped=0,low=Infinity,high=-Infinity
      for(let at=a+.1;at<b;at+=.25){
        const d=track.distanceAt(at)
        if(track.divided(d) || track.environment(d)!=='ground')continue
        assert(track.cutting(d))
        mask.align(d)
        const frame=track.deckFrame(d)
        const gap=track.gap(d)
        for(const side of [-1,1])for(const offset of [.01,edge-.33,edge-.01,edge]){
          const point=frame.local(-gap/2+side*(gap/2+offset),0)
          const y=space.elevation(point.x,point.z)
          const height=y-frame.y
          assert(Number.isFinite(y) && height<5.4,id+' 地表高度异常 '+at)
          low=Math.min(low,height)
          high=Math.max(high,height)
          samples++
          if(height<-.23)continue
          clipped++
          if(!mask.excludes(point.x,y,point.z)){
            summary.intrusions++
            throw Error(id+' 挡墙内侧出现地表 '+at+' 米，侧向偏移 '+side*offset)
          }
        }
      }
      mask.dispose()
      assert(samples>0)
      summary.directions++
      summary.samples+=samples
      summary.clipped+=clipped
      const paired=id==='cq6'?faceChecks(track,space,range):undefined
      if(paired)assert.equal(clipped,3904)
      rows.push({id,range,back,samples,clipped,low:+low.toFixed(3),high:+high.toFixed(3),paired})
    }
  }
}
assert.deepEqual([summary.cuts,summary.directions,summary.intrusions],[25,50,0])
if(process.argv.includes('--report')){
  await Bun.write('docs/map-update/cutting-clearance.json',JSON.stringify({summary,rows},null,2)+'\n')
}
console.log(JSON.stringify(summary))
