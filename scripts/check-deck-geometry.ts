#!/usr/bin/env bun
/** 从游戏生成的实例矩阵和电车桥底三角形复查承轨面。
 * 沿车轮下方把每段折线裁到所有相邻梁片中，合并覆盖区间。
 * 这样能发现比取样步长更窄的接缝，也能检查相邻区块是否真正相接。 */
import {strict as assert} from 'node:assert'
import {InstancedMesh,Matrix4,Mesh,Texture,Vector3,type Group} from 'three'
import {fullTrip,lines} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track,surveyAt,type RailFrame} from '../src/world/track'
import {detachedRails} from '../src/world/tram-avenue'
import {Materials} from '../src/world/primitives'
import {BLOCK,buildRightOfWay,disposeRightOfWay} from '../src/world/infrastructure'

type Span=[number,number]
interface Survey {spans:Span[]}
interface Line {id:string;outwardSurvey:Survey;returnSurvey:Survey}
interface Shape {transform:Matrix4;triangle:boolean}
const audit=await Bun.file('docs/map-update/bridge-audit.json').json() as {lines:Line[]}
const requested=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const sections=process.argv.includes('--sections')
const materials=new Materials()
// 不创建图像或画布。网格、轨道位置、分块和实例的浮点精度与游戏相同。
const blank=new Texture()
materials.image=()=>blank
materials.surface=()=>materials.lit

function beams(block:Group,monorail:boolean){
  const result:Shape[]=[]
  const matrix=new Matrix4()
  const size=new Vector3()
  for(const mesh of block.children){
    if(!(mesh instanceof InstancedMesh) || mesh.geometry!==materials.box)continue
    for(let i=0;i<mesh.count;i++){
      mesh.getMatrixAt(i,matrix)
      size.setFromMatrixScale(matrix)
      const match=monorail
        ?Math.abs(size.y-1.469)<.0001 && Math.abs(size.x-.849)<.0001
        :Math.abs(size.y-.61)<.0001 && size.x>4.8
      if(match)result.push({transform:matrix.clone().invert(),triangle:false})
    }
  }
  return result
}

function tramDeck(block:Group){
  const result:Shape[]=[]
  const street=block.userData.tramSurface as Group
  const a=new Vector3(),b=new Vector3(),c=new Vector3(),up=new Vector3(0,1,0)
  for(const mesh of street.children){
    if(!(mesh instanceof Mesh) || mesh instanceof InstancedMesh)continue
    const independent=mesh.name==='电车铺装和防护边线'
    // 公路桥上方可能另有高架投影。只使用几何形状，避免依赖会随阴影改变的顶点色。
    if(!independent && mesh.material!==materials.textures.get('concrete-kerb'))continue
    const geometry=mesh.geometry
    const positions=geometry.getAttribute('position')
    const index=geometry.index
    if(!index)continue
    for(let i=0;i<index.count;i+=3){
      const x=index.getX(i),y=index.getX(i+1),z=index.getX(i+2)
      a.fromBufferAttribute(positions,x)
      b.fromBufferAttribute(positions,y)
      c.fromBufferAttribute(positions,z)
      // 独立电车桥取向下的底面，共用公路桥取横贯整幅道路的桥底面。
      if(independent && geometry.getAttribute('normal').getY(x)>-.97)continue
      const width=Math.max(a.distanceTo(b),a.distanceTo(c),b.distanceTo(c))
      if(width<(independent?10:20))continue
      const matrix=new Matrix4().makeBasis(b.sub(a),up,c.sub(a)).setPosition(a)
      if(Math.abs(matrix.determinant())<.01)continue
      result.push({transform:matrix.invert(),triangle:true})
    }
  }
  return result
}

const localA=new Vector3(),localB=new Vector3()
function clip(a:Vector3,b:Vector3,shape:Shape):Span|undefined{
  const {transform,triangle}=shape
  localA.copy(a).applyMatrix4(transform)
  localB.copy(b).applyMatrix4(transform)
  let start=0,end=1
  // 半空间内的点取非负值。矩阵把桥梁还原为单位立方体，或把电车桥底变为单位直角三角形。
  function keep(u:number,v:number){
    if(u<0 && v<0)return false
    if(u<0)start=Math.max(start,u/(u-v))
    if(v<0)end=Math.min(end,u/(u-v))
    return start<=end
  }
  if(triangle){
    if(!keep(localA.x,localB.x) || !keep(localA.z,localB.z))return
    if(!keep(1-localA.x-localA.z,1-localB.x-localB.z))return
    if(!keep(.12+localA.y,.12+localB.y) || !keep(.12-localA.y,.12-localB.y))return
  }else{
    if(!keep(.5+localA.z,.5+localB.z) || !keep(.5-localA.z,.5-localB.z))return
    if(!keep(.5+localA.x,.5+localB.x) || !keep(.5-localA.x,.5-localB.x))return
    if(!keep(.5+localA.y,.5+localB.y) || !keep(.5-localA.y,.5-localB.y))return
  }
  return [start,end]
}

function inspect(track:Track,record:Line){
  const id=track.line.id
  const monorail=track.line.kind==='monorail',tram=track.line.kind==='tram'
  const cache=new Map<number,Shape[]>()
  let blocks=0,pieces=0,seams=0,segments=0,meters=0
  function piecesAt(index:number){
    const cached=cache.get(index)
    if(cached)return cached
    const block=buildRightOfWay(materials,track,index*BLOCK,sections)
    const result=tram?tramDeck(block):beams(block,monorail)
    cache.set(index,result)
    blocks++
    pieces+=result.length
    disposeRightOfWay(block)
    return result
  }
  const ends:number[]=[]
  const gaps:{at:number;length:number;offset:number;back:boolean}[]=[]
  const wheel=monorail?.19:.7175
  const offsets=monorail || tram?[-wheel,0,wheel]:[-1.6,-wheel,0,wheel,1.6]
  function endpoint(meter:number){
    if(!tram)return track.distanceAt(meter)
    const joint=track.tramBridgeEnds.find(d=>Math.round(track.chainage(d))===meter)
    assert(joint!==undefined,id+' 里程表中找不到电车桥台 '+meter)
    return joint
  }
  for(const opposite of [false,true]){
    const back=track.isReturn(opposite)
    const spans=back?record.returnSurvey.spans:record.outwardSurvey.spans
    for(const [from,to] of spans){
      const a=endpoint(from),b=endpoint(to)
      const start=Math.min(a,b),end=Math.max(a,b)
      const shared=tram && !detachedRails((from+to)*.5)
      const depth=monorail?-.741:shared?-.068:tram?-.875:-.63
      const section=(frame:RailFrame)=>offsets.map(x=>{
        const point=frame.local(x,depth)
        // 合用桥的底板从路面竖直下移，其余梁片沿轨道横截面的法线定位。
        if(shared)point.y-=.79
        return point
      })
      if(tram){
        // 还要排除桥底多铺到了街道下方的情况。桥台外一毫米处不能再碰到梁底。
        for(const tip of [start-.001,end+.001]){
          const index=Math.floor(tip/BLOCK)
          const nearby=[...piecesAt(index-1),...piecesAt(index),...piecesAt(index+1)]
          for(const pt of section(track.frame(tip,opposite))){
            assert(!nearby.some(piece=>clip(pt,pt,piece)),id+' 桥底越过桥台 '+track.chainage(tip))
          }
        }
      }
      meters+=to-from
      const misses:Span[][]=offsets.map(()=>[])
      let previous=section(track.frame(start,opposite))
      for(let d=start;d<end;){
        const index=Math.floor(d/BLOCK)
        const limit=(index+1)*BLOCK
        const next=Math.min(end,limit,d+.5)
        const points=section(track.frame(next,opposite))
        const piecesHere=piecesAt(index)
        const nearStart=d<index*BLOCK+3,nearEnd=next>limit-3
        const candidates=nearStart?[...piecesAt(index-1),...piecesHere]:
          nearEnd?[...piecesHere,...piecesAt(index+1)]:piecesHere
        if(next===limit && next<end)seams++
        for(let j=0;j<points.length;j++){
          const spans:Span[]=[]
          for(const shape of candidates){
            const section=clip(previous[j],points[j],shape)
            if(section)spans.push(section)
          }
          let filled=0
          const miss=(u:number,v:number)=>{
            if(v-u<1e-7)return
            const left=d+(next-d)*u,right=d+(next-d)*v
            const last=misses[j].at(-1)
            if(last && Math.abs(left-last[1])<1e-6)last[1]=right
            else misses[j].push([left,right])
          }
          for(const [u,v] of spans.sort((s,t)=>s[0]-t[0])){
            miss(filled,u)
            filled=Math.max(filled,v)
          }
          miss(filled,1)
          segments++
        }
        previous=points
        d=next
      }
      for(const [j,sections] of misses.entries()){
        for(const [left,right] of sections){
          const length=right-left
          // 端点由双精度坐标写入单精度顶点。只允许电车桥最末端一毫米内的舍入差。
          const edge=Math.abs(left-start)<1e-6 || Math.abs(right-end)<1e-6
          if(tram && edge && length<=.001)ends.push(+length.toFixed(7))
          else gaps.push({at:+track.chainage(left).toFixed(4),length:+length.toFixed(6),offset:offsets[j],back})
        }
      }
    }
  }
  const row={id,from:track.stops[0].index,to:track.stops.at(-1)!.index,reverse:track.isReturn(),
    blocks,pieces,meters,seams,segments,ends,gaps}
  console.log(id,row.from,row.to,blocks,pieces,meters,seams,segments,ends.length,gaps.length,JSON.stringify(gaps.slice(0,5)))
  return row
}

function portion(survey:Survey,start:number,end:number):Survey{
  return {spans:survey.spans.filter(([a,b])=>b>start && a<end).map(([a,b])=>[Math.max(a,start),Math.min(b,end)])}
}
const report=[]
for(const line of lines){
  if(requested.length && !requested.includes(line.id))continue
  const record=audit.lines.find(item=>item.id===line.id)!
  if(!record.outwardSurvey.spans.length && !record.returnSurvey.spans.length)continue
  const last=line.stations.length-1
  for(let i=0;i<last;i+=sections?1:last){
    const to=sections?i+1:last
    const start=surveyAt(line.id,i),end=surveyAt(line.id,to)
    const selected={id:line.id,outwardSurvey:portion(record.outwardSurvey,start,end),returnSurvey:portion(record.returnSurvey,start,end)}
    if(!selected.outwardSurvey.spans.length && !selected.returnSurvey.spans.length)continue
    for(const reverse of [false,true]){
      const trip={...fullTrip(line.id),from:i,to}
      if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
      report.push(inspect(new Track(new Train('T01',trip)),selected))
    }
  }
}
materials.dispose()
blank.dispose()
assert(report.length>0)
const summary={lines:new Set(report.map(item=>item.id)).size,drives:report.length,
  blocks:0,pieces:0,meters:0,seams:0,segments:0,gaps:0,largestRounding:0}
for(const row of report){
  for(const key of ['blocks','pieces','meters','seams','segments'] as const)summary[key]+=row[key]
  summary.gaps+=row.gaps.length
  summary.largestRounding=Math.max(summary.largestRounding,...row.ends)
}
console.log(JSON.stringify(summary))
assert.equal(summary.gaps,0)
if(!requested.length){
  assert.deepEqual([summary.lines,summary.drives,summary.meters],[25,sections?466:50,2*(412109+412027)])
  if(process.argv.includes('--report')){
    const file=sections?'section-geometry':'deck-geometry'
    await Bun.write('docs/map-update/'+file+'.json',JSON.stringify({summary,report},null,2)+'\n')
  }
}
