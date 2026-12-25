#!/usr/bin/env bun
/** 仅汇总同一次烘焙和验证的完整结果。发布目录的文件还需另行做逐字节检查。 */
import {strict as assert} from 'node:assert'
import {mkdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {cities,lines} from '../../../src/game/network'
import type {StreetPlan} from '../../../src/world/road-plan'
import {bankSignature} from './bank-signature'

const source=resolve(process.argv[2])
const output=resolve(process.argv[3])
const exposed=lines.filter(line=>line.stations.some(stop=>stop.type!=='tunnel'))
const canopyFile=Bun.file(join(source,'street-canopies.json'))
const crowns:Record<string,unknown[]>=await canopyFile.exists()?await canopyFile.json():{}
const grounds=await Bun.file(join(source,'end-checks/destinations.json')).json()
const sitesAtEnds=await Bun.file(join(source,'driving-destinations.json')).json()
const terminals=await Bun.file(join(source,'driving-terminals.json')).json()
const approaches=await Bun.file(join(import.meta.dir,'approach-levels.json')).json()
assert.equal(grounds.scanned,exposed.length)
const records=[]
const portalTerrain:Record<string,unknown>={}
const waters:Record<string,unknown>={}
interface Crossbeam {road:number;index:number;width:number;cover:number;headroom:number|null}
const crossbeams:Record<string,Crossbeam[]>={}
const junctionNodes:Record<string,number[][]>={}
const totals:Record<string,number>={}
const maxima:Record<string,number>={}
const minima:Record<string,number>={}
const csv=[['城市','线路','标识','实际道路','中心线段','路口及弯道组','短接线','路面三角形','机动车道','重算前纵坡超过20%的段','重算后纵坡超过20%的段','最大断面纵坡(%)','最小上下路面高差(m)','缺口','台阶','车道干涉','实体洞门覆盖端点','受限端点','停车标志','尽端标志','压缩字节数','车道中心和轮迹段','轮迹缺口','轮迹台阶']]
csv[0].push('停车场','球场','路端接道','施工提示','不安排车流的尽端桥面','街道间步道','共用铺装的步道','路缘降坡段')
csv[0].push('洞口道路调坡组','站房和轨道构件','隧道衬砌面','构件干涉','过弯姿态','前后轴接地点','车身外角','未接地','悬出路缘','按弯道变速的车道','只允许微型车的车道','无可通行车型的车道')
csv[0].push('洞口边坡覆盖端数','洞口坡面','翼墙面','廊道面','廊道桥墩','全部坡面植株','退让楼角','洞口地形干涉')
csv[0].push('相邻纵坡对数','原纵坡相差超过10个百分点','现纵坡相差超过10个百分点')
csv[0].push('洞内车行面及车辆限界相交检查','洞内车行干涉')
csv[0].push('桥缘封底段','路口桥缘收边段','调低的路堑压顶段','三维侧墙净空比对','侧墙干涉')
csv[0].push('原图共点复核组','共点错层或缺面','共点最大实绘层差(m)','封闭廊道跨段','洞内道路构件复核','构件侵入洞内')
csv[0].push('跨道路编号直行接缝','接缝原坡差超过10个百分点','接缝现坡差超过10个百分点')
csv[0].push('跨洞公路门架和偏心墩','承托的桥位','跨洞公路支座构件','未绘制的支座构件','支座与道路干涉')
csv[0].push('并行路间连续放坡段','路间放坡长度(m)','路间坡面三角形')
csv[0].push('露天双向轨道扫过面','露天轨道周边构件复核','构件侵入露天行车空间')
csv[0].push('连续车流路线','贯通车流的接缝','有实际排班的接缝')
csv[0].push('路端边坡段','路端边坡面积(㎡)','路端坡面三角形','有原图用途的端点','路缘托臂标志')
csv[0].push('路端坡地植株','回车场','回车环','路边停车位','庭院斜接','贯通标线的接缝')
csv[0].push('桥台前墙','挡墙脚延伸','桥台及墙脚着地复核点','未落地复核点','跨编号渐隐路段')
csv[0].push('侵入隧道的桥台或墙脚','因净空保留原墙脚的段数')
csv[0].push('只共用端点的相邻路缘','按主路边界退让的砂石顶点','尽端半圆分段数')
csv[0].push('码头与接岸道路','补砌护岸处数','护岸三角面','沿岸接坡总长(m)')
csv[0].push('引桥接岸边坡','引桥接岸土坡面','引桥接岸护面')
csv[0].push('有水面数据的范围','路面与水面交片','交片顶点复核','码头板面比对','涉水干涉','步道开口收边段')
csv[0].push('路堤放坡段','路堤放坡长度(m)','路堤放坡面积(㎡)','路堤坡面三角形','路堤植株')
csv[0].push('跨街区共用断面','坡脚边段','坡脚裁切区间','悬空坡脚','坡肩边段','坡肩裁切区间','未压入铺装的坡肩')
csv[0].push('直路收边','街角收边','普通路缘局部降缘','路端停车位','其中平行车位','停放小客车')
csv[0].push('场地接坡面积(㎡)','场地接坡三角面','场地坡脚边段','场地坡脚裁切区间','场地与道路交片比对','场地边坡干涉')
csv[0].push('其中高差不足2.8米的路堤段','重新接回的分隔带路缘')
csv[0].push('实绘门式墩盖梁','下方有公路的盖梁','盖梁侵限')
csv[0].push('已收窄的实绘断面','收窄后中线在铺装外的最大距离(mm)','收窄断面缺面')
for(const {id,name,city} of exposed){
  const bake=await Bun.file(join(source,'reports',id+'.json')).json()
  const check=await Bun.file(join(source,'checks',id+'.json')).json()
  const vehicles=await Bun.file(join(source,'bodies',id+'.json')).json()
  const landform=await Bun.file(join(source,'portal-terrain',id+'.json')).json()
  const portal=await Bun.file(join(source,'portal-checks',id+'.json')).json()
  assert.equal(portal.id,id)
  const wraps=landform.sections as {mouths:number;supports:number;coveredSpans:number}[]
  const medians=landform.medians as {length:number;faces:number}[]
  const endBanks=landform.endBanks as {row:number;end:number;way:number;area:number;faces:number;plants:number}[]
  const shore=(landform.shore??[]) as {faces:number;length:number;water:number;base:number}[]
  const landings=(landform.landings??[]) as {soil:number;walls:number;way:number;pier:number;tile:string}[]
  const landingSoil=landings.reduce((sum,row)=>sum+row.soil,0)
  const landingWalls=landings.reduce((sum,row)=>sum+row.walls,0)
  const shoreFaces=shore.reduce((sum,row)=>sum+row.faces,0)
  assert(shoreFaces+landingWalls<=portal.walls && shore.every(row=>row.base<row.water),id+' 护岸没有延伸至水下')
  const frameCount=wraps.reduce((sum,row)=>sum+row.supports,0)
  const verges=landform.verges??{runs:0,length:0,area:0,faces:0,plants:0}
  assert.equal(wraps.length+medians.length+endBanks.length+shore.length+landings.length+verges.runs>0,
    portal.tiles>0,id+' 洞口或路间地形分块缺失')
  const medianFaces=medians.reduce((sum,row)=>sum+row.faces,0)
  const endBankFaces=endBanks.reduce((sum,row)=>sum+row.faces,0)
  const fill=portal.siteFill
  assert.equal(fill.faces,landform.siteBanks?.faces??0,id+' 车场、步道与路端接坡面数不符')
  assert.equal(fill.edges,landform.siteBanks?.edges??0,id+' 场地坡脚没有完整接回')
  assert.equal(fill.conflicts,0,id+' 场地接坡干涉')
  assert(medianFaces+endBankFaces+landingSoil+verges.faces+fill.faces<=portal.soil,id+' 路间、路堤或尽端放坡未完整导出')
  assert(portal.piers>=frameCount && portal.piers<=2*frameCount,id+' 跨路支座未正确导出')
  portalTerrain[id]={...landform,checks:portal}
  const members=id==='dl201'||id==='dl202'?null:await Bun.file(join(source,'members',id+'.json')).json()
  const obstacles=members?members.conflicts+members.crossings:0
  assert.equal(vehicles.id,id)
  assert(vehicles.clockError<1e-6,id+' 车流时间轴与位置不符')
  if(members){
    assert.equal(members.id,id)
    assert.equal(members.faces,check.separation.faces)
    assert(members.quantity>0 && members.sites>0)
  }
  const file=Bun.file(join(source,'paving',id+'.gz'))
  const bytes=await file.bytes()
  const plan=JSON.parse(new TextDecoder().decode(Bun.gunzipSync(bytes))) as StreetPlan
  const {faces:vergeFaces,plants:vergePlants,strips,meshSHA256}=bankSignature(plan)
  const feet=portal.vergeFeet??{strips:0,seams:0,edges:0,intervals:0,uncovered:0,exposed:0,shoulders:0,shoulderIntervals:0,loose:0}
  assert.equal(meshSHA256,feet.meshSHA256,id+' 游戏路堤的顶点、索引或植株与离线复核不同')
  assert.equal(strips,feet.strips)
  assert.equal(strips-feet.seams,verges.runs,id+' 路堤地块共边不完整')
  assert.equal(feet.uncovered+feet.exposed+feet.loose,0,id+' 路堤存在未接地的边')
  assert.equal(vergeFaces,verges.faces,id+' 地块共边处的高路堤面数不符')
  assert.equal(vergePlants,verges.plants,id+' 路堤植被漏绘或重复')
  const water=check.water
  const pieces=water.pieces as {faces:number;vertices:number;minimum:number}[]
  if(water.regions)waters[id]=water
  assert.equal(!!water.dock,!!plan.quays?.length,id+' 码头接线和顶板复核不一致')
  assert.equal(water.failures,0,id+' 发现涉水路面异常')
  for(const entry of landings){
    assert(plan.quays?.some(q=>q.way===entry.way && q.tile===entry.tile && q.pier===entry.pier),id+' 引桥和坡脚未匹配')
  }
  const areas=plan.endAreas??[]
  const {profile,separation,terrain,edges,columns,railworks,traffic}=check
  const foundation=sitesAtEnds[id].foundations
  assert.equal(foundation.abutments,edges.foundations.abutments,id+' 桥台前墙没有完整绘制')
  assert.equal(foundation.feet,edges.foundations.wallFeet,id+' 墙脚延伸没有完整绘制')
  assert.equal((foundation.abutments+foundation.feet)*7,edges.foundations.vertices)
  const traces=check.wheelContact.traces
  const {links,coverage,supports,sites,continuous,cutting}=bake
  assert.equal(check.line,id)
  assert.equal(bake.geometry.line,id)
  assert.equal(profile.roads,bake.roads-bake.removed.length)
  assert.equal(profile.segments,continuous.segments)
  assert.equal(profile.junctionNodes.count,bake.junctionNodes.length,id+' 地图共点未完整复核')
  assert.equal(profile.junctionNodes.failed,0,id+' 真实路口在实绘铺装中未接通')
  assert.equal(profile.trim.failed,0,id+' 收窄路肩后的中心线超出实铺断面')
  assert.equal(portal.fixtures,0,id+' 桥墩或道路设施侵入隧道')
  assert.equal(columns.bents.count,supports.bents,id+' 跨洞公路支座缺失')
  const beams=columns.crossbeams
  const beamRecords:Crossbeam[]=beams.records
  assert.equal(beamRecords.length,beams.count,id+' 实绘盖梁数量不符')
  assert.equal(beams.count*9,plan.frames?.length??0,id+' 盖梁遗漏')
  assert.equal(beams.count,supports.frames??0,id+' 门式墩和盖梁数不一致')
  assert.equal(beams.failures,0,id+' 发现侵限盖梁')
  const clearBelow=beamRecords.flatMap(beam=>beam.headroom===null?[]:[beam.headroom])
  assert(beamRecords.every(beam=>beam.cover>=.12 && beam.cover<=.88),id+' 盖梁与上层桥面不匹配')
  assert(clearBelow.every(height=>height>=4.2),id+' 盖梁下方车辆净空不足')
  if(beamRecords.length)crossbeams[id]=beamRecords
  junctionNodes[id]=bake.junctionNodes
  assert.equal(traces.segments,(traffic.samples-traffic.lanes)*3,id+' 轮迹断面之间没有全部接通')
  assert.equal(traces.missing+traces.steps+traces.sharp,0,id+' 车道中心或两侧轮迹不连续')
  assert.equal(separation.faces,bake.geometry.triangles)
  assert.equal(bake.portals+bake.sheltered.length,bake.originalMouths)
  assert.equal(bake.sourceEndpoints,bake.turns+bake.outer+bake.loops+bake.connected+
    bake.originalMouths+bake.removed.length*2+bake.unmatched.length)
  const faults=check.failures+coverage.profileOffset+coverage.missing.length+links.missing.length+
    links.steps.length+links.continuous.missing+links.continuous.steps+links.continuous.sharp+
    bake.shortStacks.length+bake.unmatched.length+bake.low.length+cutting.missed+supports.blockedGirders.length+
    obstacles+vehicles.uncovered+vehicles.unsupported+portal.failures
  assert.equal(faults,0,id+' 仍有道路问题，停止生成报告')
  const lots=sites.lots
  const adjusted=Object.values(sites.trees.adjusted) as number[]
  const places=grounds.details[id]?.counts
  const locations=sitesAtEnds[id].places as {treeSetbacks:number}[]
  const walks:{marked?:number;faces?:number}[]=sitesAtEnds[id].connections??[]
  const tips=terminals.lines[id]
  const tipIds=new Set(tips.references.map((entry:number[])=>entry.slice(0,3).join('/')))
  for(const area of areas){
    const key=[area.row,area.end,area.way]
    assert(tipIds.has(key.join('/')))
    if(area.role==='parking'){
      assert(id==='cq18' && area.way===1083078605 && area.spaces===42)
    }else{
      const source=[...key,area.node,area.role].join('/')
      assert(tips.uses.some((row:(string|number)[])=>row.join('/')===source),id+' 回车场不在原图节点上')
    }
  }
  for(const entry of tips.uses){
    assert(tipIds.has(entry.slice(0,3).join('/')) && entry[3]>0 && entry[4],id+' 路端用途缺少原图依据')
  }
  for(const {row,end,way,area,faces} of endBanks){
    assert(tipIds.has([row,end,way].join('/')) && area>0 && faces>0,id+' 路堤末端未对应实测路缘')
  }
  assert.equal(tips.references.length,bake.turns,id+' 真实路端没有全部对应到地图')
  assert.equal(tips.outer,bake.outer)
  assert(tips.maxDrift<.15 && (!tips.outer || tips.nearestOuter>730))
  assert.equal(places?.grounds??0,locations.length)
  assert.equal(places?.streetPaths??0,walks.filter(row=>row.faces).length)
  assert.equal(places?.streetPathFaces??0,walks.reduce((sum,row)=>sum+(row.faces??0),0))
  const bays=Object.values(plan.sites??{}).flatMap(site=>site.grounds??[]).filter(area=>area.kind==='parking')
  if(id==='dl12')assert(plan.medianReturns?.some(([row,i])=>row===278&&i===115),'新城大街分隔带路缘提前终止')
  assert.equal(places?.bays??0,bays.reduce((sum,area)=>sum+(area.bays?.length??0),0))
  assert.equal(places?.parked??0,bays.reduce((sum,area)=>sum+(area.parked?.length??0),0))
  const countEnds=(mask:number)=>Number(!!(mask&1))+Number(!!(mask&2))
  const kerbEnds=plan.kerbEnds?.reduce((sum,[,,mask])=>sum+countEnds(mask)+countEnds(mask>>2),0)??0
  const cornerEnds=Object.values(plan.tiles).reduce((sum,tile)=>
    sum+(tile.kerbEnds??[]).reduce((n,[,mask])=>n+countEnds(mask),0),0)
  const counts={
    roads:profile.roads,segments:profile.segments,centerIntervals:profile.pieces,roadMeters:profile.length,
    kilometersWithGrade:profile.kilometersWithGrade,patches:bake.geometry.joins,rebuiltSegments:bake.clipped,
    inputOver20:profile.previousOver20,outputOver20:profile.over20,terrainReferences:bake.reference,
    gradePairs:profile.gradePairs,priorAbrupt:profile.priorAbrupt,abrupt:profile.abrupt,
    junctionNodes:profile.junctionNodes.count,nodeConflicts:profile.junctionNodes.failed,
    throughJoins:profile.continuations.count,priorJoinAbrupt:profile.continuations.priorAbrupt,
    joinAbrupt:profile.continuations.abrupt,
    mappedConnections:links.connections,connectorSegments:links.continuous.segments,connectorIntervals:links.continuous.pieces,
    closedGaps:bake.joinedGaps,outerEndpoints:bake.outer,turnarounds:bake.turns,loops:bake.loops/2,
    removedFragments:bake.removed.length,duplicateReturns:bake.duplicateReturns.length,
    entranceEnds:bake.originalMouths,modeledEnds:bake.portals,sharedPortals:bake.shared,
    compactPortals:bake.recessed,constrainedEnds:bake.sheltered.length,layerCrossings:bake.stacks,
    triangles:separation.faces,coincident:separation.overlaps,degenerate:separation.degenerate,
    missing:profile.missing+links.continuous.missing,steps:profile.steps+links.continuous.steps,
    corridorFaces:separation.corridorFaces,railAndTramConflicts:separation.rail+separation.tramStreet,
    groundFaces:terrain.triangles,cutFaces:terrain.newFaces,buried:terrain.buried,inverted:terrain.inverted,
    edges:edges.faces,roadFixtures:columns.count,railMembers:railworks.structures,bankFaces:railworks.soilFaces,
    parkingSigns:check.signs.parkingSigns,deadEndSigns:check.signs.deadEndSigns,signConflicts:check.signs.conflicts,
    constructionSigns:check.signs.constructionSigns??0,closedSpurs:bake.closedSpurs?.length??0,
    linkedWalks:places?.streetPaths??0,walkSurfaces:walks.filter(row=>row.marked).length,
    curbCuts:sitesAtEnds[id].curbCuts??0,
    moves:supports.moved+supports.girderMoves,frames:supports.frames??0,spanned:supports.spanned,
    crossbeams:beams.count,beamsAboveRoad:clearBelow.length,beamConflicts:beams.failures,
    trimmedSections:profile.trim.count,trimFailures:profile.trim.failed,
    bridgeReturns:supports.bridgeReturns,junctionReturns:supports.junctionReturns,cappedWalls:cutting.capped,
    wallPairs:edges.wallPairs,wallConflicts:edges.wallConflicts,
    tunnelBents:columns.bents.count,bentSites:supports.bentSites.length,bentMembers:columns.bents.members,
    missingBentMembers:columns.bents.missing,bentConflicts:columns.bents.conflicts,
    sweptFaces:columns.railVolume.faces,outdoorFixtures:columns.railVolume.tested,
    outdoorFixtureConflicts:columns.railVolume.conflicts,
    edgeAndPierConflicts:edges.intrusions+edges.wallConflicts+columns.piers+columns.fixtures+railworks.obstacles+railworks.soil,
    approachConstraints:approaches[id]?.length??0,stationAndTrackMembers:members?.quantity??0,
    portalMouths:wraps.reduce((sum,row)=>sum+row.mouths,0),portalTiles:portal.tiles,
    hillsideFaces:portal.soil-medianFaces-endBankFaces-landingSoil-vergeFaces-fill.faces,
    siteBankFaces:fill.faces,siteBankArea:fill.area??0,siteBankEdges:fill.edges,
    siteBankIntervals:fill.intervals??0,siteBankPairs:fill.contacts??0,siteBankConflicts:fill.conflicts,
    kerbEnds,cornerEnds,partialCurbs:Object.values(plan.tiles).reduce((n,tile)=>n+(tile.curbCuts?.length??0),0),
    medianReturns:plan.medianReturns?.length??0,
    lotBays:places?.bays??0,parallelBays:places?.parallel??0,parked:places?.parked??0,
    vergeRuns:verges.runs,lowBanks:verges.lowBanks??0,vergeMeters:verges.length,vergeArea:verges.area,vergeFaces,vergePlants,
    vergeSeams:feet.seams,vergeEdges:feet.edges,vergeIntervals:feet.intervals,
    vergeExposed:feet.uncovered+feet.exposed,vergeShoulders:feet.shoulders,
    vergeShoulderIntervals:feet.shoulderIntervals,vergeLoose:feet.loose,
    wingFaces:portal.walls-shoreFaces-landingWalls,galleryFaces:portal.casing,
    landings:landings.length,landingSoil,landingWalls,
    quayRoads:plan.quays?.length??0,shoreBanks:shore.length,shoreFaces,
    shoreMeters:+shore.reduce((sum,row)=>sum+row.length,0).toFixed(2),
    waterRegions:water.regions,waterFaces:pieces.reduce((sum,r)=>sum+r.faces,0),
    waterVertices:pieces.reduce((sum,r)=>sum+r.vertices,0),quayPairs:water.dock?.pairs??0,
    waterConflicts:water.failures,
    walkGates:Object.values(plan.tiles).reduce((sum,tile)=>sum+(tile.walkCuts?.length??0),0),
    medianRuns:medians.length,medianMeters:+medians.reduce((sum,row)=>sum+row.length,0).toFixed(2),medianFaces,
    endBankRuns:endBanks.length,endBankArea:+endBanks.reduce((sum,row)=>sum+row.area,0).toFixed(2),endBankFaces,
    endNodeUses:tips.uses.length,mountedSigns:check.signs.mounted,
    endPlants:endBanks.reduce((n,r)=>n+r.plants,0),turningCircles:areas.filter(r=>r.role==='turning_circle').length,
    turningLoops:areas.filter(r=>r.role==='turning_loop').length,
    parkingSpaces:areas.reduce((n,r)=>n+(r.role==='parking'?r.spaces:0),0),
    courtGates:plan.courtTies?.length??0,paintedJoins:plan.stripes?.filter(r=>r[3]>0).length??0,
    abutments:foundation.abutments,wallFeet:foundation.feet,footingSamples:edges.foundations.vertices,
    footingGaps:edges.foundations.gaps,continuedFades:plan.fadeRoutes?.length??0,
    footingIntrusions:edges.foundations.tunnel,protectedFeet:foundation.exposed-foundation.feet,
    sharedCorners:supports.sharedCorners??0,gravelCorners:supports.gravelCorners??0,
    galleryFrames:frameCount,galleryPiers:portal.piers,galleryMembers:portal.supports,
    coveredSpans:wraps.reduce((sum,row)=>sum+row.coveredSpans,0),
    slopePlants:portal.plants,portalFacadeCuts:landform.facades.length,
    portalRoadTests:portal.roadTests,portalRailTests:portal.railTests,portalRoofTests:portal.roofTests,
    tunnelRoadTests:portal.tunnelTests,tunnelRoadConflicts:portal.tunnel,portalConflicts:portal.failures,
    tunnelFixtureTests:portal.fixtureTests,tunnelFixtureConflicts:portal.fixtures,
    memberCandidates:members?.near??0,liningFaces:members?.lining??0,memberConflicts:obstacles,
    lanesBeforeTramTransfer:vehicles.lanes,vehiclePoses:vehicles.poses,axlePoints:vehicles.contacts,
    bodyCorners:vehicles.corners,unsupportedAxles:vehicles.unsupported,overhangingCorners:vehicles.uncovered,
    adjustedTurns:vehicles.turned,compactLanes:vehicles.compact,variableSpeeds:vehicles.limited,
    singleLaneRestrictions:vehicles.unused,
    flowRoutes:vehicles.flowRoutes,flowJoins:vehicles.flowJoins,activeJoins:vehicles.activeJoins,
    lanes:traffic.lanes,laneProfiles:traffic.samples,objects:traffic.objects,blockedLanes:traffic.blocked,
    contactProbes:check.wheelContact.points,unsupported:check.wheelContact.missing,
    wheelSegments:traces.segments,wheelIntervals:traces.pieces,wheelGaps:traces.missing,wheelSteps:traces.steps,
    buildingsSetBack:lots.buildings??0,omittedSections:lots.absorbed?.length??0,retractedAprons:lots.aprons??0,
    treesInspected:sites.trees.checked,canopySetbacks:crowns[id]?.length??0,
    treesExcluded:adjusted.reduce((sum,n)=>sum+n,0)+(crowns[id]?.length??0),
    parkingAreas:places?.parking??0,sportsAreas:places?.sports??0,destinationPaths:places?.access??0,
    destinationTrees:locations.reduce((n,r)=>n+r.treeSetbacks,0),
    bytes:file.size,failures:faults,
  }
  const peak={
    priorGradeChange:profile.priorPeak,gradeChange:profile.peak,
    nodeDifference:profile.junctionNodes.peak,
    trimmedGapMeters:profile.trim.maximum,
    priorJoinChange:profile.continuations.priorPeak,joinChange:profile.continuations.peak,
    grade:profile.maximumGrade,centerGapMeters:profile.maximum[0],stepMeters:profile.maximum[1],
    localSlope:profile.maximum[2],connectorGapMeters:links.continuous.maximum[0],
    connectorStepMeters:links.continuous.maximum[1],connectorSlope:links.continuous.maximum[2],
    wheelGapMeters:traces.maximum[0],wheelStepMeters:traces.maximum[1],wheelSlope:traces.maximum[2],
  }
  const clearances={
    beamCover:beamRecords.length?Math.min(...beamRecords.map(beam=>beam.cover)):null,
    beamHeadroom:clearBelow.length?Math.min(...clearBelow):null,
    roadToRoad:separation.minSeparation,roadBelowRail:separation.minBelow,
    roadAboveRail:separation.minAbove,groundToRoad:terrain.minimum,
    aboveWater:pieces.length?Math.min(...pieces.map(row=>row.minimum)):null,
    quayDepth:water.dock?.minimum??null,
  }
  for(const [key,n] of Object.entries(counts) as [string,number][]){
    assert(Number.isFinite(n),id+' 缺少 '+key)
    totals[key]=(totals[key]??0)+n
  }
  for(const [key,n] of Object.entries(peak) as [string,number][]){
    assert(Number.isFinite(n),id+' 缺少 '+key)
    maxima[key]=Math.max(maxima[key]??0,n)
  }
  for(const [key,n] of Object.entries(clearances) as [string,number|null][]){
    if(n===null)continue
    minima[key]=Math.min(minima[key]??Infinity,n)
  }
  const sha256=new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
  const endArcSteps=plan.endArcSteps??10
  assert(Number.isInteger(endArcSteps) && endArcSteps>=10)
  records.push({id,city:cities[city],name,counts,peak,clearances,sha256,endArcSteps,
    constrained:bake.sheltered.map(([road,side,way,reason]:[number,number,number,string])=>({road,side,way,reason}))})
  csv.push([cities[city],name,id,counts.roads,counts.segments,counts.patches,counts.connectorSegments,
    counts.triangles,counts.lanes,counts.inputOver20,counts.outputOver20,(peak.grade*100).toFixed(3),
    clearances.roadToRoad,counts.missing,counts.steps,counts.blockedLanes,counts.modeledEnds,counts.constrainedEnds,
    counts.parkingSigns,counts.deadEndSigns,counts.bytes,counts.wheelSegments,counts.wheelGaps,counts.wheelSteps,
    counts.parkingAreas,counts.sportsAreas,counts.destinationPaths,counts.constructionSigns,counts.closedSpurs,
    counts.linkedWalks,counts.walkSurfaces,counts.curbCuts,counts.approachConstraints,
    counts.stationAndTrackMembers,counts.liningFaces,counts.memberConflicts,counts.vehiclePoses,
    counts.axlePoints,counts.bodyCorners,counts.unsupportedAxles,counts.overhangingCorners,
    counts.variableSpeeds,counts.compactLanes,counts.singleLaneRestrictions,counts.portalMouths,
    counts.hillsideFaces,counts.wingFaces,counts.galleryFaces,counts.galleryPiers,
    counts.slopePlants,counts.portalFacadeCuts,counts.portalConflicts,
    counts.gradePairs,counts.priorAbrupt,counts.abrupt,
    counts.tunnelRoadTests,counts.tunnelRoadConflicts,counts.bridgeReturns,counts.junctionReturns,counts.cappedWalls,
    counts.wallPairs,counts.wallConflicts,counts.junctionNodes,counts.nodeConflicts,peak.nodeDifference,
    counts.coveredSpans,counts.tunnelFixtureTests,counts.tunnelFixtureConflicts,
    counts.throughJoins,counts.priorJoinAbrupt,counts.joinAbrupt,
    counts.tunnelBents,counts.bentSites,counts.bentMembers,counts.missingBentMembers,counts.bentConflicts,
    counts.medianRuns,counts.medianMeters,counts.medianFaces,counts.sweptFaces,
    counts.outdoorFixtures,counts.outdoorFixtureConflicts,counts.flowRoutes,counts.flowJoins,
    counts.activeJoins,counts.endBankRuns,counts.endBankArea,counts.endBankFaces,
    counts.endNodeUses,counts.mountedSigns,counts.endPlants,counts.turningCircles,counts.turningLoops,
    counts.parkingSpaces,counts.courtGates,counts.paintedJoins,counts.abutments,counts.wallFeet,
    counts.footingSamples,counts.footingGaps,counts.continuedFades,counts.footingIntrusions,
    counts.protectedFeet,counts.sharedCorners,counts.gravelCorners,endArcSteps,
    counts.quayRoads,counts.shoreBanks,counts.shoreFaces,counts.shoreMeters,
    counts.landings,counts.landingSoil,counts.landingWalls,
    counts.waterRegions,counts.waterFaces,counts.waterVertices,counts.quayPairs,counts.waterConflicts,counts.walkGates,
    counts.vergeRuns,counts.vergeMeters,counts.vergeArea,counts.vergeFaces,counts.vergePlants,
    counts.vergeSeams,counts.vergeEdges,counts.vergeIntervals,counts.vergeExposed,
    counts.vergeShoulders,counts.vergeShoulderIntervals,counts.vergeLoose,
    counts.kerbEnds,counts.cornerEnds,counts.partialCurbs,counts.lotBays,counts.parallelBays,counts.parked,
    counts.siteBankArea,counts.siteBankFaces,counts.siteBankEdges,counts.siteBankIntervals,counts.siteBankPairs,
    counts.siteBankConflicts,counts.lowBanks,counts.medianReturns,
    counts.crossbeams,counts.beamsAboveRoad,counts.beamConflicts,
    counts.trimmedSections,(profile.trim.maximum*1000).toFixed(4),counts.trimFailures].map(String))
}
assert.equal(totals.turnarounds,terminals.count)
totals.roadMeters=+totals.roadMeters.toFixed(2)
totals.medianMeters=+totals.medianMeters.toFixed(2)
totals.endBankArea=+totals.endBankArea.toFixed(2)
totals.vergeArea=+totals.vergeArea.toFixed(2)
totals.vergeMeters=+totals.vergeMeters.toFixed(2)
totals.kilometersWithGrade=+totals.kilometersWithGrade.toFixed(3)
const result={source:'OSM France 2026-12-19, FABDEM, 游戏行车地图及双向车辆限界',lines:records.length,totals,maxima,minima}
await mkdir(output,{recursive:true})
await Bun.write(join(output,'network.json'),JSON.stringify({...result,records},null,2)+'\n')
await Bun.write(join(output,'routes.csv'),'\ufeff'+csv.map(row=>row.join(',')).join('\r\n')+'\r\n')
await Bun.write(join(output,'portal-terrain.json'),JSON.stringify(portalTerrain,null,2)+'\n')
await Bun.write(join(output,'water.json'),JSON.stringify(waters,null,2)+'\n')
await Bun.write(join(output,'crossbeams.json'),JSON.stringify({
  count:totals.crossbeams,aboveRoad:totals.beamsAboveRoad,failures:totals.beamConflicts,
  minimumCover:minima.beamCover,minimumHeadroom:minima.beamHeadroom,lines:crossbeams,
},null,2)+'\n')
await Bun.write(join(output,'junction-nodes.json'),JSON.stringify({
  fields:['node','wayA','wayB','roadA','segmentA','roadB','segmentB','xCm','zCm'],
  count:totals.junctionNodes,unique:new Set(Object.values(junctionNodes).flat().map(row=>row[0])).size,
  lines:junctionNodes,
},null,2)+'\n')
console.log(JSON.stringify(result))
