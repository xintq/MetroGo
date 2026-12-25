#!/usr/bin/env bun
/** 从游戏实绘的三角网重取补路断面。每个接头另查两端的原图编号、坡面和渐隐进度。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {Group,Mesh,Vector2} from 'three'
import {lines} from '../src/game/network'
import {Materials,release,smooth} from '../src/world/primitives'
import {buildStreets,streetSection,type Edge} from '../src/world/roads'
import {REPLACED} from '../src/world/road-plan'
import {groundAt} from '../src/world/street-projection'
import {cacheStreets,streetScene} from './geo/road_surface/rendered'
import {pavedSection} from './geo/road_surface/fade-contacts'
import catalog from './geo/road_surface/fringe-routes.json'

interface Piece {
  kind:'link'|'paired'|'aisle'|'junction'
  way:number
  road:number
  side?:number
  target?:number
  other?:number
  node?:number
  first:number
  added:number
  meters:number
  tiles:[key:string,start:number,stop:number][]
}
interface RecordSet {line:string;tiles:string[];sections:Piece[]}
interface Point {
  road:number;index:number;side:number;x:number;y:number;z:number
  expected:number;alpha:number;error:number
}

// 先将少量待核对的采样点按 8 米分格，绘制一块、检查一块。保留上层路和下层路各自的取样高度。
class Samples {
  bins=new Map<number,Point[]>()
  points:Point[]=[]
  add(road:number,index:number,a:Edge,b:Edge,t:number,side:number){
    const position=(v:Edge,axis:'x'|'z')=>v[axis]+side*v.half*(axis==='x'?v.rightX:v.rightZ)
    const x=(1-t)*position(a,'x')+t*position(b,'x')
    const z=(1-t)*position(a,'z')+t*position(b,'z')
    const y=a.y+t*(b.y-a.y)
    const expected=(1-t)*smooth(a.coverage??1)+t*smooth(b.coverage??1)
    const sample={road,index,side,x,y,z,expected,alpha:0,error:Infinity}
    const id=Math.floor(x/8)*1_000_000+Math.floor(z/8)
    const bin=this.bins.get(id)??[]
    bin.push(sample)
    this.bins.set(id,bin)
    this.points.push(sample)
  }
  check(group:Group){
    const a=new Vector2(),b=new Vector2(),c=new Vector2()
    for(const obj of group.children){
      if(!(obj instanceof Mesh) || obj.name!=='沿线实景路网')continue
      const xyz=obj.geometry.getAttribute('position')
      const coverage=obj.geometry.getAttribute('coverage')
      const indices=obj.geometry.index!.array
      for(let j=0;j<indices.length;j+=3){
        const i0=indices[j],i1=indices[j+1],i2=indices[j+2]
        a.set(xyz.getX(i0),xyz.getZ(i0))
        b.set(xyz.getX(i1),xyz.getZ(i1))
        c.set(xyz.getX(i2),xyz.getZ(i2))
        const x1=Math.floor(Math.min(a.x,b.x,c.x)/8),x2=Math.floor(Math.max(a.x,b.x,c.x)/8)
        const z1=Math.floor(Math.min(a.y,b.y,c.y)/8),z2=Math.floor(Math.max(a.y,b.y,c.y)/8)
        const area=b.sub(a).cross(c.sub(a))
        if(Math.abs(area)<1e-8)continue
        for(let x=x1;x<=x2;x++)for(let z=z1;z<=z2;z++){
          const bin=this.bins.get(x*1_000_000+z)
          if(!bin)continue
          for(const probe of bin){
            const dx=probe.x-a.x,dz=probe.z-a.y
            const u=(dx*c.y-dz*c.x)/area,v=(dz*b.x-dx*b.y)/area,w=1-u-v
            if(Math.min(u,v,w)<-.00001)continue
            const y=w*xyz.getY(i0)+u*xyz.getY(i1)+v*xyz.getY(i2)
            const error=Math.abs(probe.y-y)
            if(error>=probe.error)continue
            probe.error=error
            probe.alpha=coverage?w*smooth(coverage.getX(i0))+u*smooth(coverage.getX(i1))+v*smooth(coverage.getX(i2)):1
          }
        }
      }
    }
  }
}

const api=process.env.METRO_DIR??'public/api'
const plans=process.env.METRO_PAVING??join(api,'paving')
const source=process.env.METRO_FRINGE??'docs/road-network/fringe-sections.json'
const sections:Record<string,RecordSet>=await Bun.file(source).json()
const selected=process.argv.slice(2).filter(arg=>!arg.startsWith('--'))
const report=process.argv.includes('--report')
const routes=lines.filter(line=>line.stations.some(stop=>stop.type!=='tunnel')).map(line=>line.id).sort()
assert(!report || !selected.length,'完整报告须核对全部地图')
assert.deepEqual(Object.keys(catalog).sort(),routes)
assert.deepEqual(Object.keys(sections).sort(),routes)
const records=[]
const assets=new Set<string>()
const ways=new Set<number>()
for(const id of selected.length?selected:routes){
  const {roads,tiles}=await streetScene(id,join(api,'scenes'),plans)
  const original=catalog[id as keyof typeof catalog]
  const list=sections[id]
  const links=list.sections.filter(row=>row.kind==='link')
  const pairs=list.sections.filter(row=>row.kind==='paired')
  const aisles=list.sections.filter(row=>row.kind==='aisle')
  const junctions=list.sections.filter(row=>row.kind==='junction')
  assert.equal(list.line,id)
  assert.deepEqual(list.tiles,original.tiles)
  for(const key of list.tiles){
    assert(tiles[key],id+' 补入的路段缺少地形 '+key)
    assets.add(key)
  }
  assert.deepEqual(links.map(row=>[row.road,row.target,row.way]),original.links)
  assert.deepEqual(pairs.filter(r=>r.target!==undefined).map(r=>[r.road,r.side,r.target,r.way]),original.pairs)
  assert.deepEqual(pairs.filter(r=>r.target===undefined).map(r=>[r.road,r.way]),id==='dl3'?[[2548,1167972394]]:[])
  assert.deepEqual(aisles.map(r=>[r.road,r.way]),id==='dl3'?[[2237,426706241]]:[])
  assert.deepEqual(junctions.map(r=>[r.road,r.side,r.way,r.target,r.other,r.node]),original.junctions)
  assert.equal(links.length+pairs.length+aisles.length+junctions.length,list.sections.length)
  if('approach' in original){
    // 大堤路四股路在同一断面出图。只用虚线做检查会漏掉整条车道在分岔前变绿的情况。
    const ends=pairs.map(({road,side})=>{
      const piece=roads[road]
      const count=piece.points.length/5
      const first=side===-1
      const tip=pavedSection(piece,first?0:count-1)
      assert.equal(tip.coverage,0,'出图断面必须已完全隐去')
      let prior=0
      for(let j=1;j<count;j++){
        const section=pavedSection(piece,first?j:count-1-j)
        const alpha=section.coverage??1
        const meters=Math.abs(section.distance-tip.distance)
        assert(alpha>=prior && Math.abs(alpha-Math.min(1,meters/83))<.035,'四股路的淡出里程不一致')
        prior=alpha
        if(meters>88)break
      }
      assert.equal(prior,1,'匝道口仍在淡出范围内')
      return tip
    })
    assert.equal(ends.length,4)
    const [a,b]=ends
    const dx=b.x-a.x,dz=b.z-a.z
    for(const point of ends.slice(2)){
      const offset=Math.abs((point.x-a.x)*dz-(point.z-a.z)*dx)/Math.hypot(dx,dz)
      assert(offset<.02,'主路和匝道的出图断面错开了 '+offset)
    }
  }
  const stats={
    tiles:list.tiles.length,links:links.length,pairs:pairs.length,aisles:aisles.length,junctions:junctions.length,meters:0,
    segments:0,samples:0,turns:0,turnSamples:0,joinY:0,joinAlpha:0,grade:0,fill:0,cut:0,missing:0,transparent:0,
  }
  const probes=new Samples()
  const visited=new Set<string>()
  for(const row of list.sections){
    const road=roads[row.road]
    ways.add(row.way)
    const label=[id,row.road,row.way].join('/')
    assert(!road.retired && !road.underpass && !road.bridge,label+' 接线类型不符')
    assert(row.added>0 && row.first>=0 && row.first+row.added<road.points.length/5,label+' 路段越界')
    let next=0
    for(const [key,first,stop] of row.tiles){
      assert.equal(first,next,label+' 地块交接处缺段')
      assert(stop>first && tiles[key],label+' 无相应地块')
      for(let j=first;j<stop;j++){
        const index=row.first+j
        const token=row.road+'/'+index
        assert(!visited.has(token),label+' 断面重复')
        visited.add(token)
        const owners=tiles[key].ways?.filter(([number,begin,end])=>row.road===number && index>=begin && index<end)
        assert.equal(owners?.length,1,label+' 道路分块缺漏或重复')
        const a=streetSection(road,index),b=streetSection(road,index+1)
        const from=pavedSection(road,index),to=pavedSection(road,index+1)
        const length=Math.hypot(a.x-b.x,a.z-b.z)
        const ground=groundAt(tiles[key],(a.x+b.x)*.5,(a.z+b.z)*.5)
        assert(ground!==undefined && length>.09,label+' 断面缺少地面或过短')
        const fill=(a.y+b.y)*.5-ground
        stats.fill=Math.max(stats.fill,fill)
        stats.cut=Math.max(stats.cut,-fill)
        stats.grade=Math.max(stats.grade,Math.abs(a.y-b.y)/length)
        stats.segments++
        for(const lateral of [-.6,0,.6]){
          probes.add(row.road,index,from,to,.5,lateral)
          if(j===0 || j===stop-1 || j===first){
            probes.add(row.road,index,from,to,.05,lateral)
            probes.add(row.road,index,from,to,.95,lateral)
          }
        }
      }
      next=stop
    }
    assert.equal(next,row.added)
    const start=streetSection(road,row.first)
    const end=streetSection(road,row.first+row.added)
    assert(Math.abs(end.distance-start.distance-row.meters)<.021,label+' 延伸里程不符')
    stats.meters+=row.meters
    if(row.kind==='junction'){
      const tip=row.side===-1?start:end
      const other=roads[row.target!]
      assert(!other.retired && !other.underpass && !other.bridge && row.node!>0,label+' 岔口没有地面接路')
      assert(!((road.street!.outside??0)&(row.side===-1?1:2)),label+' 接路处仍按出图端处理')
      let nearest=Infinity
      for(let j=1;j<other.points.length/5;j++){
        const a=streetSection(other,j-1),b=streetSection(other,j)
        const dx=b.x-a.x,dz=b.z-a.z
        const along=((tip.x-a.x)*dx+(tip.z-a.z)*dz)/(dx*dx+dz*dz)
        const t=Math.max(0,Math.min(1,along))
        nearest=Math.min(nearest,Math.hypot(tip.x-a.x-dx*t,tip.z-a.z-dz*t))
      }
      assert(nearest<.225,label+' 岔口没有对准共用节点')
    }
    if(row.kind==='link'){
      const other=roads[row.target!]
      assert(!other.retired && !((road.street!.outside??0)&2) && !((other.street!.outside??0)&1),label+' 仍有断头')
      const across=streetSection(other,0)
      assert.equal(end.x,across.x)
      assert.equal(end.z,across.z)
      stats.joinY=Math.max(stats.joinY,Math.abs(end.y-across.y))
      stats.joinAlpha=Math.max(stats.joinAlpha,Math.abs(smooth(end.coverage??1)-smooth(across.coverage??1)))
      for(const lateral of [-.6,0,.6])probes.add(row.target!,0,pavedSection(other,0),pavedSection(other,1),.05,lateral)
    }
  }
  stats.samples=probes.points.length
  // 旧路口也可能与新加入的出图臂相接。逐段复核未进入渐隐区的整幅主路和弯道。
  for(const [row,road] of roads.entries()){
    if(road.retired || road.underpass || !road.street)continue
    for(let i=0;i<road.points.length/5-1;i++){
      if(!(road.street.flags[i]&REPLACED))continue
      const start=pavedSection(road,i),end=pavedSection(road,i+1)
      if(Math.min(start.coverage??1,end.coverage??1)<.905)continue
      stats.turns++
      for(const lateral of [-.65,0,.65])probes.add(row,i,start,end,.5,lateral)
    }
  }
  stats.turnSamples=probes.points.length-stats.samples
  const materials=new Materials()
  cacheStreets(materials,roads)
  if(probes.points.length)for(const tile of Object.values(tiles)){
    const group=new Group()
    buildStreets(group,materials,tile,roads,false,false,true)
    probes.check(group)
    release(group)
  }
  materials.dispose()
  for(const probe of probes.points){
    if(probe.error>=2.4){
      if(stats.missing++<4)console.error(id,'路面断面疑似缺失',JSON.stringify(probe))
    }else if(probe.expected>.98 && probe.alpha<.75){
      if(stats.transparent++<4)console.error(id,'实色路段中出现透明断面',JSON.stringify(probe))
    }
  }
  stats.meters=+stats.meters.toFixed(2)
  for(const field of ['joinY','joinAlpha','grade','cut','fill'] as const)stats[field]=+stats[field].toFixed(6)
  console.log(id,JSON.stringify(stats))
  records.push({id,...stats})
}
const totals={
  maps:records.length,ways:ways.size,textures:assets.size,
  links:0,pairs:0,aisles:0,junctions:0,tiles:0,meters:0,segments:0,samples:0,turns:0,turnSamples:0,missing:0,transparent:0,
  joinY:0,joinAlpha:0,grade:0,fill:0,cut:0,
}
for(const row of records){
  for(const field of ['links','pairs','aisles','junctions','tiles','meters','segments','samples','turns','turnSamples','missing','transparent'] as const){
    totals[field]+=row[field]
  }
  for(const field of ['joinY','joinAlpha','grade','fill','cut'] as const)totals[field]=Math.max(totals[field],row[field])
}
totals.meters=+totals.meters.toFixed(2)
console.log(JSON.stringify(totals))
assert.equal(totals.missing+totals.transparent,0)
assert(totals.joinY<=.01 && totals.joinAlpha<.008 && totals.grade<=.2,'接头、渐隐或坡度异常')
if(report)await Bun.write('docs/road-network/fringe.json',JSON.stringify({totals,records},null,2)+'\n')
