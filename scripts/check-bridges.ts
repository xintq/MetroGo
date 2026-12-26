#!/usr/bin/env bun
/** 逐站、双方向按一米取样。独立地图清单见 geo/bridge-inventory.json.gz。
 * 用轨道里程与运营里程分段配准，避免把青岛 13 号线的里程差误认为高架遗漏。 */
import {strict as assert} from 'node:assert'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {join} from 'node:path'
import {cities,lines,fullTrip,lineTitle} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track,surveyAt,trackStructure,roofAt} from '../src/world/track'
import {dalianCrossings} from '../src/world/short-bridges'
import {pairedViews,returnStructure,skewEnds,staggeredTunnels,bishanCut} from '../src/world/paired-track'
import {groundAt,type GeoTile} from '../src/world/street-projection'
import {crossings,highwayContacts} from './geo/road-crossings'
import {observations} from './geo/bridge-observations'
import {roadDecks} from '../src/world/road-overpasses'
import {footbridges} from '../src/world/footbridges'
import {flyovers,lowerRails,railContacts} from './geo/rail-sites'
import {crossings as riverSpans} from '../src/world/river-city'

/** 下层复线用两股道的中点。另把地图上有名字的河道和水面标到高架上。 */
function landmarks(id:string,start:number,end:number,bridges:Uint8Array){
  const views:{name:string;kind:string;at:number}[]=[]
  for(const entry of pairedViews){
    if(entry.id===id && entry.at>=start && entry.at<end){
      views.push({name:entry.name,kind:entry.kind,at:entry.at})
    }
  }
  const contacts=railContacts(id)
  for(const site of lowerRails[id]??[]){
    const below=contacts.filter(hit=>hit.relation==='below' && site.ways.includes(hit.way))
    assert(below.length>0,site.name+' 缺少下层航迹')
    const at=Math.floor(below.reduce((total,row)=>total+row.at,0)/below.length)
    if(at>=start && at<end)views.push({name:site.name,kind:'跨铁路',at})
  }
  for(const bridge of riverSpans[id]??[]){
    const at=Math.floor((bridge.main[0]+bridge.main[1])*.5)
    const kind=['御临河大桥','后河','璧南河'].includes(bridge.name)?'跨河':'跨江'
    if(at>=start && at<end)views.push({name:bridge.name,kind,at})
  }
  for(const entry of crossings[id]){
    const {name,waterway,natural}=entry.tags
    if(!name || !(waterway==='river' || waterway==='canal' || natural==='water'))continue
    const at=Math.floor((entry.start+entry.end)*.5)
    if(at<start || at>=end || !bridges[at])continue
    if((riverSpans[id]??[]).some(c=>at>=c.from && at<c.to))continue
    if(views.some(s=>s.name===name && Math.abs(s.at-at)<120))continue
    const kind=waterway==='canal'?'跨渠':name.endsWith('水库')?'临水':'跨河'
    views.push({name,kind,at})
  }
  return views.sort((a,b)=>a.at-b.at)
}

/** 同一座桥的分幅和相邻匝道合为一次观察，避免几米内出现多个相同入口。 */
function bridgeViews(id:string,start:number,end:number){
  const stops:{name:string;kind:string;from:number;to:number}[]=[]
  const decks=new Set(Object.values(roadDecks[id]??{}).map(span=>span.way))
  for(const entry of highwayContacts(id)){
    if(!decks.has(entry.way) || entry.start<start || entry.start>=end)continue
    const name=entry.tags.name || (id==='dl202' && entry.start<1600?'马栏河跨线桥':'公路立交')
    const at=Math.floor(entry.start)
    const previous=stops.at(-1)
    if(previous && (previous.name===name || name==='公路立交' || previous.name==='公路立交') && at-previous.to<56){
      if(previous.name==='公路立交')previous.name=name
      previous.to=Math.max(previous.to,Math.floor(entry.end))
      continue
    }
    stops.push({name,kind:'公路桥',from:at,to:Math.floor(entry.end)})
  }
  for(const span of footbridges[id]??[]){
    if(span.at<start || span.at>=end)continue
    const at=Math.floor(span.at)
    stops.push({name:span.name,kind:'人行天桥',from:at,to:at})
  }
  for(const site of flyovers[id]??[]){
    const axes=railContacts(id).filter(e=>e.relation==='above' && site.ways.includes(e.way))
    for(const axis of axes){
      if(axis.at<start || axis.at>=end)continue
      const at=Math.floor(axis.at)
      const previous=stops.at(-1)
      if(previous && previous.name===site.name && at-previous.to<49){
        previous.to=at
      }else stops.push({name:site.name,kind:'铁路桥',from:at,to:at})
    }
  }
  return stops.sort((a,b)=>a.from-b.from)
}

type Span=[number,number,number[]]
interface Reference {
  length:number;matched:number;route:Span[];near:Span[];routeLayer:Span[];p95:number;ways:number
  banks:Span[];cuttings:Span[];covers:Span[];passages:Span[]
}
interface Direction {
  relation:number
  ways:number
  matched:number
  projected:number
  length:number
  outside:number[]
  supplemental:number[]
  unmatched:[number,number][]
  spans:Span[]
  structures:[number,number,number,'bridge'|'tunnel'|'cutting'|'embankment'][]
}

/** 对道路、水系和轨道交叉的二次核对独立于本线的桥标记。只保留经查证的结论。 */
const reviewed:Record<number,{result:string;note:string}>={
  232259056:{result:'道岔',note:'与正线共用 1658989948 节点'},
  241123374:{result:'道岔',note:'与正线共用 2488245360 节点'},
  241123371:{result:'道岔',note:'与正线共用 2156657390 节点'},
  1102219505:{result:'桥型待核实',note:'同一处季节性水沟两侧，影像不足以区分小桥和涵洞，沿用路堤'},
}

function checkSurface(id:string,ref:Reference,track:Track,reverse:Track){
  const edgeDifferences=[]
  const sites=[]
  for(const key of ['banks','cuttings','covers','passages'] as const){
    for(const [a,b,ways] of ref[key]){
      const soil=key==='banks' || key==='cuttings'
      const bad:number[]=[]
      for(let s=a;s<b;s++){
        const out=track.distanceAt(s+.5)
        const back=reverse.distanceAt(s+.5)
        if(soil){
          const backMode=returnStructure(id,s+.5)??'ground'
          if(track.environment(out)!=='ground' || reverse.environment(back)!==backMode)bad.push(s)
        }else{
          const protectedByRoof=roofAt(id,s+.5) || track.environment(out)==='tunnel'
          if(!protectedByRoof || !track.sheltered(out))bad.push(s)
          if(!reverse.sheltered(back) && !reverse.canopy(back,true))bad.push(s)
        }
      }
      if(bad.length){
        const touchesHead=bad[0]===a || bad.at(-1)===b-1
        const connected=bad.at(-1)!-bad[0]+1===bad.length
        assert(soil && bad.length<=4 && touchesHead && connected && bad.length<b-a,
          id+' 路堤、路堑、顶盖或站房与地图冲突 '+key+' '+a+'—'+b+' '+bad.slice(0,8))
        edgeDifferences.push({key,from:bad[0],to:bad.at(-1)!+1})
      }
      sites.push({key,from:a,to:b,ways})
    }
  }
  return {sites,edgeDifferences}
}
const inventory=join(import.meta.dir,'geo/bridge-inventory.json.gz')
const references=JSON.parse(gunzipSync(readFileSync(inventory)).toString()) as Record<string,Reference>
const pairs=JSON.parse(gunzipSync(readFileSync(join(import.meta.dir,'geo/bridge-directions.json.gz'))).toString()) as Record<string,[Direction,Direction]>
const api=process.env.METRO_DIR??'public/api'
assert.deepEqual(Object.keys(references).sort(),lines.map(l=>l.id).sort())
assert.deepEqual(Object.keys(pairs).sort(),Object.keys(references).sort())
assert.deepEqual(Object.keys(crossings).sort(),Object.keys(references).sort())
function runs(points:Uint8Array){
  const ranges:[number,number][]=[]
  let start=-1
  for(let i=0;i<=points.length;i++){
    if(points[i]){
      if(start<0)start=i
    }else if(start>=0){
      ranges.push([start,i])
      start=-1
    }
  }
  return ranges
}
const flagged=(spans:Span[],length:number)=>{
  const mask=new Uint8Array(length)
  for(const [a,b] of spans)mask.fill(1,a,b)
  return mask
}
const count=(ranges:[number,number][])=>ranges.reduce((n,[x,y])=>n+y-x,0)
const errors:string[]=[]
/** 成员端点和最近轨迹投影独立比对。配准差只能位于同一座桥的头尾，禁止中间缺孔。 */
function inspectDirection(id:string,ref:Direction,deck:Uint8Array,back:boolean){
  const label=id+(back?' 返程':' 正向')
  assert.equal(ref.projected,deck.length,label+' 地图投影不全')
  assert.equal(ref.matched+count(ref.unmatched),deck.length,label+' 邻近匹配里程错误')
  assert.deepEqual(ref.outside,id==='cq15'?(back?[1365014784,1492985163]:[1365014785,1492985164]):[])
  assert.deepEqual(ref.supplemental,back && id==='dl201'?[1206241363]:[])
  const spans=runs(deck)
  const edges:[number,number][]=[]
  for(const [a,b] of ref.spans){
    const hits=spans.filter(([x,y])=>x<b && y>a)
    if(hits.length!==1){
      errors.push(label+' 地图桥段无对应桥面或中间缺孔 '+a+'—'+b)
      continue
    }
    const [left,right]=hits[0]
    if(left>a)edges.push([a,left])
    if(right<b)edges.push([right,b])
    if(left-a>4 || b-right>4)errors.push(label+' 桥头偏差过大 '+[a,b,left,right])
  }
  return {
    relation:ref.relation,length:ref.length,ways:ref.ways,source:ref.spans,
    matched:ref.matched,projected:ref.projected,unmatched:ref.unmatched,
    outside:ref.outside,supplemental:ref.supplemental,spans,edges,
    mappedMeters:ref.spans.reduce((sum,[a,b])=>sum+b-a,0),deckMeters:count(spans),
  }
}

function confirmEnds(id:string,ref:Direction){
  for(const end of [...(skewEnds[id]??[]),...(staggeredTunnels[id]??[])]){
    const row=ref.structures.find(([way])=>way===end.way)
    assert(row && row[3]==='bridge',id+' 缺少对向股道桥头的测绘记录 '+end.way)
    const begins='start' in end?end.start:end.exit
    assert(Math.abs(row[begins?1:2]-end.back)<=.06,id+' 桥头与测绘位置不符 '+end.back)
  }
  if(id==='cqbt'){
    const cut=ref.structures.find(([way])=>way===1496754691)
    assert.deepEqual(cut,[1496754691,...bishanCut,'cutting'])
  }
}
const audit=[]
const total={lines:0,sections:0,meters:0,directions:0,mapped:0,mappedSpans:0,gameSpans:0,
  returnSpans:0,returnDeckMeters:0,returnMapped:0,returnMappedSpans:0,returnEdges:0,returnBoundaryMeters:0,
  returnMatched:0,returnProjected:0,differentSections:0,differentMeters:0,
  forwardProjectedMapped:0,forwardProjectedEdges:0,forwardProjectedBoundaryMeters:0,
  boundaryMeters:0,groundProbes:0,unmatched:0,missing:0,crossingRecords:0,additionalSpans:0,
  banks:0,cuttings:0,covers:0,passages:0,earthworkEdgeMeters:0,deckMeters:0,sectionsWithBridge:0}
for(const line of lines){
  const id=line.id
  const ref=references[id]
  const [outwardSource,returnSource]=pairs[id]
  confirmEnds(id,returnSource)
  assert.notEqual(outwardSource.relation,returnSource.relation)
  const supplemental=id==='dl13'?dalianCrossings:[]
  for(const span of supplemental){
    const crossing=crossings[id].find(c=>c.way===span.way && c.tags.name===span.road)
    assert(crossing && Math.abs(crossing.start-span.at)<.6,span.road+' 公路位置与参考中心线不符')
  }
  const route=fullTrip(id)
  const forward=new Track(new Train('T01',route))
  const backward=new Track(new Train('T02',{...route,from:route.to,to:0}))
  const surface=checkSurface(id,ref,forward,backward)
  for(const item of surface.sites)total[item.key]++
  for(const row of surface.edgeDifferences)total.earthworkEdgeMeters+=row.to-row.from
  const length=ref.length
  assert.equal(length,surveyAt(id,line.stations.length-1))
  assert.equal(ref.matched,length,'地图关系未完全对齐 '+id)
  const underground=line.stations.every(s=>s.type==='tunnel')
  let tiles:GeoTile[]=[]
  if(!underground){
    const src=gunzipSync(readFileSync(join(api,'scenes',id+'.gz')))
    tiles=Object.values(JSON.parse(src.toString()).tiles)
  }
  let last:GeoTile|undefined
  const ground=(x:number,z:number)=>{
    const direct=last && groundAt(last,x,z)
    if(direct!==undefined)return direct
    for(const tile of tiles){
      const y=groundAt(tile,x,z)
      if(y===undefined)continue
      last=tile
      return y
    }
  }
  const osm=flagged(ref.route,length)
  const neighbors=flagged(ref.near,length)
  const bridges=new Uint8Array(length)
  const returnBridges=new Uint8Array(length)
  const different=new Uint8Array(length)
  const discrepancy=new Uint8Array(length)
  const adjacent=new Uint8Array(length)
  const masked=new Uint8Array(length)
  const summary=[]
  let probes=0,unmatched=0
  for(let index=0;index<line.stations.length-1;index++){
    const a=surveyAt(id,index),b=surveyAt(id,index+1)
    const start=line.stations[index],end=line.stations[index+1]
    let mapped=0,elevated=0,tunnel=0,minAbove=Infinity,lowAt=0
    let returnElevated=0,returnTunnel=0,changes=0
    const portions:[number,number][]=[]
    const tunnels:[number,number][]=[]
    const returnPortions:[number,number][]=[]
    const returnTunnels:[number,number][]=[]
    for(let s=a;s<b;s++){
      const at=s+.5
      const meters=start.at+(at-a)*(end.at-start.at)/(b-a)
      const outward=meters-forward.trainLength*.5
      const inward=backward.length-meters-backward.trainLength*.5
      if(Math.abs(forward.distanceAt(at)-outward)>1e-5 || Math.abs(backward.distanceAt(at)-inward)>1e-5){
        throw Error(id+' 试驾里程不符 '+s)
      }
      if(Math.abs(forward.chainage(outward)-at)>1e-5 || Math.abs(backward.chainage(inward)-at)>1e-5){
        throw Error(id+' 反算里程不符 '+s)
      }
      const mode=forward.environment(outward)
      const reverse=backward.environment(inward)
      if(mode!==backward.environment(inward,true) || reverse!==forward.environment(outward,true)){
        throw Error(id+' '+s+' 米同一物理股道随行车方向改变')
      }
      if(mode!==reverse){
        if(returnStructure(id,at)!==reverse)throw Error(id+' '+s+' 米缺少方向差异依据')
        const evidence=returnSource.structures.some(([,a,b,kind])=>
          at>=a-.06 && at<b+.06 && (reverse==='elevated'?kind==='bridge':
            reverse==='tunnel'?kind==='tunnel':kind==='cutting' || kind==='embankment'))
        // 斜交梁末端可能直接接无附加标签的地面轨道。这时须由明确的桥尾里程佐证。
        const shoulder=reverse==='ground' && skewEnds[id]?.some(end=>!end.start && at>=end.back && at<end.forward)
        if(!evidence && !shoulder)throw Error(id+' '+at+' 对向结构缺少地图成员依据 '+reverse)
        different[s]=1
        changes++
      }
      const built=mode==='elevated'
      const backBuilt=reverse==='elevated'
      bridges[s]=Number(built)
      returnBridges[s]=Number(backBuilt)
      if(backBuilt){
        returnElevated++
        if(returnPortions.at(-1)?.[1]===s)returnPortions.at(-1)![1]++
        else returnPortions.push([s,s+1])
      }
      if(reverse==='tunnel'){
        returnTunnel++
        if(returnTunnels.at(-1)?.[1]===s)returnTunnels.at(-1)![1]++
        else returnTunnels.push([s,s+1])
      }
      mapped+=osm[s]
      if(osm[s] && !built)discrepancy[s]=1
      if(neighbors[s] && !osm[s] && !built)adjacent[s]=1
      // 站房缓冲区不能遮盖相邻的高架，哪怕某个断点只有一米。
      if((!built && trackStructure(id,at)==='elevated') ||
        (!backBuilt && trackStructure(id,at,true)==='elevated'))masked[s]=1
      if(mode==='tunnel'){
        tunnel++
        if(tunnels.at(-1)?.[1]===s)tunnels.at(-1)![1]++
        else tunnels.push([s,s+1])
      }
      if(built){
        elevated++
        if(portions.at(-1)?.[1]===s)portions.at(-1)![1]++
        else portions.push([s,s+1])
      }
      if(!built && !backBuilt)continue
      for(const [track,d,onBridge] of [[forward,outward,built],[backward,inward,backBuilt]] as const){
        if(!onBridge)continue
        const frame=track.frame(d)
        const gap=track.gap(d)
        const offsets=track.divided(d)?[-2.13,0,2.13]:[0,-gap*.5,-gap]
        for(const lateral of offsets){
          const x=frame.x+Math.cos(frame.yaw)*lateral,z=frame.z-Math.sin(frame.yaw)*lateral
          const soil=ground(x,z)
          if(soil===undefined){unmatched++;continue}
          probes++
          const above=frame.y-soil
          if(above<minAbove){
            minAbove=above
            lowAt=s
          }
        }
      }
    }
    const ids=ref.route.filter(([x,y])=>x<b && y>a).flatMap(r=>r[2])
    const sights=landmarks(id,a,b,bridges)
    const notes=observations[id]?.filter(item=>item.at>=a && item.at<b)
    for(const view of sights){
      assert(bridges[view.at] && returnBridges[view.at],view.name+' 的观察点必须位于双向高架上')
    }
    if(changes)total.differentSections++
    total.differentMeters+=changes
    summary.push({from:start.name,to:end.name,start:a,end:b,tunnel,elevated,mapped,portions,tunnels,
      ...(notes?.length?{observations:notes}:{}),
      ...(changes?{returnTrip:{elevated:returnElevated,tunnel:returnTunnel,portions:returnPortions,tunnels:returnTunnels,changes}}:{}),
      ...(sights.length?{sights}:{}),
      ...(ids.length?{osmWays:[...new Set(ids)]}:{}),
      ...(Number.isFinite(minAbove)?{minAbove:+minAbove.toFixed(2),lowAt}:{})})
  }
  const diffs=runs(discrepancy)
  const spans=runs(bridges)
  const outwardSurvey=inspectDirection(id,outwardSource,bridges,false)
  const returnSurvey=inspectDirection(id,returnSource,returnBridges,true)
  // 仅当差异紧挨同一处桥头时计作地理配准偏差。桥中间即使缺一米也必须报错。
  const gaps=diffs.filter(([from,to])=>{
    const atStart=ref.route.some(([a])=>from===a) && spans.some(([a])=>to===a)
    const atEnd=ref.route.some(([,b])=>to===b) && spans.some(([,b])=>from===b)
    return to-from>5 || !(atStart || atEnd)
  })
  const near=runs(adjacent).filter(([a,b])=>b-a>12)
  const hidden=runs(masked)
  if(gaps.length)errors.push(id+' 高架未覆盖 '+JSON.stringify(gaps))
  for(const [a,b] of ref.route){
    if(!spans.some(([x,y])=>a<y && b>x))errors.push(id+' 整段桥梁缺失 '+a+'—'+b)
  }
  for(const span of supplemental){
    if(!spans.some(([x,y])=>x<=span.from && y>=span.to))errors.push(id+' 遗漏跨路短桥 '+span.road)
  }
  // 另从道路侧核对未标桥的交叉，保留疑点。电车在市街有正常的平交口。
  const reviewedContacts=crossings[id].filter(({start,tags})=>{
    if(line.kind==='tram' || tags.bridge || tags.tunnel || tags.location==='underground')return false
    const at=Math.floor(start)
    if(bridges[at] || trackStructure(id,start)!=='ground')return false
    return !!(tags.highway || tags.waterway || tags.natural==='water' || (tags.railway && !tags.service))
  }).map(entry=>({...entry,...reviewed[entry.way]}))
  const unresolved=reviewedContacts.filter(entry=>!entry.result || entry.result==='桥型待核实')
  if(reviewedContacts.some(entry=>!entry.result))errors.push(id+' 发现新的无桥标志的地面交点')
  if(near.length && !(id==='cq3' && near.length===1 && near[0][0]===53348 && near[0][1]===53554)){
    errors.push(id+' 附近有待复核的独立桥段 '+JSON.stringify(near))
  }
  if(hidden.length)errors.push(id+' 站台覆盖桥段 '+JSON.stringify(hidden))
  if(unmatched)errors.push(id+' 高架地形无采样值 '+unmatched)
  const record={id,city:cities[line.city],code:line.city,title:lineTitle(line),color:line.color,length,ways:ref.ways,matched:ref.matched,offset95:ref.p95,
    source:ref.route,spans,edges:diffs,adjacent:near,layers:ref.routeLayer,probes,sections:summary,
    outwardSurvey,returnSurvey,different:runs(different),
    crossingRecords:crossings[id].length,supplemental,reviewedContacts,unresolved,surface}
  audit.push(record)
  total.lines++
  total.sections+=summary.length
  total.meters+=length
  total.directions+=2
  total.mapped+=summary.reduce((n,item)=>n+item.mapped,0)
  total.mappedSpans+=ref.route.length
  total.gameSpans+=spans.length
  total.deckMeters+=count(spans)
  total.returnDeckMeters+=returnSurvey.deckMeters
  total.returnSpans+=returnSurvey.spans.length
  total.returnMapped+=returnSurvey.mappedMeters
  total.returnMappedSpans+=returnSurvey.source.length
  total.returnEdges+=returnSurvey.edges.length
  total.returnBoundaryMeters+=count(returnSurvey.edges)
  total.returnMatched+=returnSurvey.matched
  total.returnProjected+=returnSurvey.projected
  total.forwardProjectedMapped+=outwardSurvey.mappedMeters
  total.forwardProjectedEdges+=outwardSurvey.edges.length
  total.forwardProjectedBoundaryMeters+=count(outwardSurvey.edges)
  total.sectionsWithBridge+=summary.filter(row=>row.elevated>0).length
  total.crossingRecords+=crossings[id].length
  total.additionalSpans+=supplemental.length
  total.boundaryMeters+=count(diffs)-count(gaps)
  total.groundProbes+=probes
  total.unmatched+=unmatched
  total.missing+=gaps.length
  const low=summary.filter(row=>row.minAbove!==undefined && row.minAbove<1.6).map(row=>[row.lowAt,row.minAbove])
  console.log(id,summary.length,'区间',length,'米',ref.route.length,spans.length,'处桥段',
    '边界差',count(diffs),'邻线',JSON.stringify(near),'低净空',JSON.stringify(low))
}
console.log(JSON.stringify(total))
assert.equal(total.sections,805)
assert.equal(total.lines,39)
assert.deepEqual(errors,[])
if(process.argv.includes('--report')){
  const dir='docs/map-update'
  mkdirSync(dir,{recursive:true})
  const result={source:'© OpenStreetMap 贡献者 · OpenStreetMap France 2026-12-19',total,lines:audit}
  writeFileSync(join(dir,'bridge-audit.json'),JSON.stringify(result,null,2)+'\n')
  const guide=audit.map(({id,city,code,title,color,edges,sections,supplemental,outwardSurvey,returnSurvey})=>{
    // 核查页按运营关系端点逐股显示，不能用最近轨道匹配的单向 edges 代替。
    const heads=[outwardSurvey,returnSurvey].flatMap((direction,side)=>
      direction.edges.map(([a,b])=>{
        const starts=direction.spans.some(([x])=>x===b)
        const ends=direction.spans.some(([,y])=>y===a)
        assert(starts!==ends,id+' 应当只有一端邻接模拟桥面 '+[a,b])
        assert(sections.some(section=>a>=section.start && b<=section.end),id+' 桥头差值跨越了车站')
        return {back:side===1,marked:starts?a:b,modeled:starts?b:a}
      }))
    return {
      id,city,code,title,color,edges,
      ...(supplemental.length?{supplemental:supplemental.map(({road,from,to})=>({road,from,to}))}:{}),
      sections:sections.map(({from,to,start,end,elevated,tunnel,portions,tunnels,osmWays,sights,returnTrip,observations})=>{
        const endpoints=heads.filter(({marked,modeled})=>Math.min(marked,modeled)>=start && Math.max(marked,modeled)<=end)
        return {
          from,to,start,end,elevated,tunnel,portions,tunnels,osmWays,sights,returnTrip,observations,
          under:bridgeViews(id,start,end),
          ...(endpoints.length?{heads:endpoints}:{}),
        }
      }),
    }
  })
  writeFileSync(join(api,'bridge-guide.json'),JSON.stringify({source:result.source,total,lines:guide})+'\n')
  // 按站间一行导出。两方向共用从线路首站起算的测绘轴，可直接筛选桥头和洞口不同的位置。
  const heading=[
    '城市','线路','线路代码','区间序号','正向出发站','正向到达站','起点米','终点米','区间测绘米',
    '正向高架米','正向地面米','正向隧道米','正向高架起止米','正向隧道起止米',
    '返程高架米','返程地面米','返程隧道米','返程高架起止米','返程隧道起止米',
    '两方向结构不同米数','地图正向标桥米','地图返程标桥米','补核与说明','沿途观察点',
    '正向试驾','返程试驾','正向地图关系','返程地图关系',
  ]
  const list:(string|number)[][]=[heading]
  const roadRange=(ranges:[number,number][])=>ranges.map(([a,b])=>a+'–'+b).join('、')
  const relation=(n:number)=>'https://www.openstreetmap.org/relation/'+n
  for(const item of audit){
    const {id,city,title,outwardSurvey,returnSurvey}=item
    const drive=(from:number,to:number)=>'http://127.0.0.1:5188/?practice=section&line='+id+'&from='+from+'&to='+to
    for(const [i,row] of item.sections.entries()){
      const {from,to,start,end}=row
      const meters=end-start
      const values=(trip:typeof row|NonNullable<typeof row.returnTrip>)=>{
        const {elevated,tunnel,portions,tunnels}=trip
        assert.equal(count(portions),elevated)
        assert.equal(count(tunnels),tunnel)
        assert(meters>=elevated+tunnel)
        return [elevated,meters-elevated-tunnel,tunnel,roadRange(portions),roadRange(tunnels)]
      }
      const marked=(spans:Span[])=>spans.reduce((sum,[a,b])=>sum+Math.max(0,Math.min(end,b)-Math.max(start,a)),0)
      const notes:string[]=[]
      if(row.returnTrip)notes.push('两股轨道的桥头、洞口或路堑位置有别，共 '+row.returnTrip.changes+' 米')
      for(const obs of row.observations??[])notes.push((obs.review?'待核实，':'')+obs.note.replace(/。$/,''))
      if(id==='dl202' && start<=8912 && end>8912)notes.push('37 米短桥仅有正向标注，返程亦保留')
      if(id==='dl202' && start===5971)notes.push('黑石礁出站后依次为 834 米主桥和 21 米短桥')
      if(id==='dl202' && start===7404)notes.push('学苑广场出站后还要经过 744 米高架才回到地面')
      if(id==='dl201' && start<5315 && end>4429)notes.push('返程另核对相接的街面轨道 1206241363')
      if(id==='cqloop' && (from==='海峡路' || to==='海峡路'))notes.push('海峡路按封闭地面站及路堑模拟')
      if(id==='cqbt' && i===0)notes.push('返程两段桥之间设露天路堑')
      if(id==='cq15' && to==='井口')notes.push('不计游戏终点以外的桥')
      for(const span of item.supplemental){
        if(span.from<start || span.from>=end)continue
        if(row.observations?.some(p=>p.name===span.road))continue
        notes.push(span.road+'短桥 '+(span.to-span.from)+' 米，按桥下实拍及影像模拟')
      }
      const sights=[...(row.sights??[]),...bridgeViews(id,start,end),...row.observations??[]].map(s=>s.name)
      list.push([city,title,id,i+1,from,to,start,end,meters,...values(row),...values(row.returnTrip??row),
        row.returnTrip?.changes??0,marked(outwardSurvey.source),marked(returnSurvey.source),
        [...new Set(notes)].join('。'),[...new Set(sights)].join('、'),drive(i,i+1),drive(i+1,i),
        relation(outwardSurvey.relation),relation(returnSurvey.relation)])
    }
  }
  assert.equal(list.length,total.sections+1)
  const csv=list.map(row=>{
    assert.equal(row.length,heading.length)
    return row.map(value=>typeof value==='number'?String(value):'"'+value.replaceAll('"','""')+'"').join(',')
  }).join('\r\n')
  const table='\ufeff'+csv+'\r\n'
  writeFileSync(join(dir,'sections.csv'),table)
  writeFileSync(join(api,'bridge-sections.csv'),table)
}
