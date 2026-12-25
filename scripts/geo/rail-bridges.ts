#!/usr/bin/env bun
/** 用真实外线节点生成交叉铁路，默认复算并校验现有地块；传输出目录才写入独立工作副本。 */
import {strict as assert} from 'node:assert'
import {join,resolve} from 'node:path'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {gzipSync,gunzipSync} from 'node:zlib'
import {lines} from '../../src/game/network'
import type {GeoTile} from '../../src/world/street-projection'
import {crossingDepth,crossingFrames,type CrossingRail} from '../../src/world/railway-bridges'
import {crossingScene,CrossingSpace,type CrossingScene} from './crossing-space'
import {flyovers,lowerRails,railContacts,Way} from './rail-sites'
import {railCourse} from './rail-courses'
import {distribute,gradeCourse,reserveSupports} from './rail-supports'
import {treesOverRails} from './rail-trees'
import {connectDepot} from './depot-leads'

const root=process.env.METRO_DIR??'public/api'
const output=process.argv.slice(2).find(arg=>!arg.startsWith('--'))
if(output){
  assert(![resolve(root),resolve('public/api'),resolve('dist/api')].includes(resolve(output)))
  mkdirSync(join(output,'scenes'),{recursive:true})
}
const issues:string[]=[]
const municipalities=[]
const report=[]
const summary={lines:lines.length,contacts:0,junction:0,below:0,above:0,bridges:0,upperDecks:0,lowerDecks:0,approaches:0,piers:0,turnouts:0,turnoutColumns:0,excluded:0}
for(const {id} of lines){
  const contacts=railContacts(id)
  if(!contacts.length)continue
  const crossings=contacts.filter(hit=>hit.relation!=='junction')
  summary.contacts+=contacts.length
  for(const entry of contacts)summary[entry.relation]++
  municipalities.push({id,contacts})
  if(!crossings.length)continue
  const scene=crossingScene(id)
  const anchors=crossings.map(e=>e.at)
  const space=new CrossingSpace(id,scene,anchors,601)
  // 先给下层铁路留出通道，再布置本线桥墩，最后才沿外线排墩。这样无需依赖上次打包的柱位。
  const sites=[...flyovers[id]??[],...lowerRails[id]??[]]
  const layouts=sites.flatMap(site=>{
    const directions=site.companion?[false,true]:[false]
    return directions.map(other=>{
      const course=railCourse(space.primary,site,scene.tiles,other)
      return {site,course,item:gradeCourse(space,course)}
    })
  })
  reserveSupports(space,scene,anchors,layouts.map(l=>l.item).filter(item=>item.lower))
  const packages:Record<string,CrossingRail[]>={}
  const handled:number[]=[]
  for(const {site,course,item} of layouts){
    distribute(item,space)
    connectDepot(space,item)
    if(item.turnout){
      summary.turnouts++
      summary.turnoutColumns+=item.turnout.supports.length
    }
    const frames=crossingFrames(item)
    const ways=(item.gap?[-item.gap*.5,item.gap*.5]:[0]).map(offset=>
      new Way(frames.map(f=>{const p=f.local(offset,0);return [p.x,p.z]})))
    const positions=item.piers.map(p=>p[0])
    const markers=[0,...positions,frames.length-1]
    const longest=Math.max(...markers.slice(1).map((p,i)=>(p-markers[i])*3))
    const columns=item.piers.reduce((sum,r)=>sum+(r.length-1)/2,0)
    const level=course.companion?'parallel':item.lower?'below':'above'
    const structure={id,ways:item.ways,name:item.name,contacts:item.at,style:item.style,level,columns,longest,
      offset:0,height:Infinity,separation:undefined as number|undefined,measurements:0}
    assert(longest<=69,item.name+' 两墩之间距离过大 '+longest)
    assert(positions[0]<=4 && frames.length-1-positions.at(-1)!<=4,item.name+' 端头缺少支承')
    const thickness=crossingDepth(item.style)
    for(const hit of course.hits){
      assert.equal(hit.relation,level)
      handled.push(hit.at)
      const point=space.primary.frame(space.primary.distanceAt(hit.at),hit.returnRail)
      const error=Math.min(...ways.map(way=>way.nearest(point).distance))
      assert(error<3.51,id+' '+site.name+' 偏离交点 '+error)
      structure.offset=Math.max(structure.offset,+error.toFixed(2))
      for(const track of [space.primary,space.reverse]){
        const middle=track.distanceAt(hit.at)
        let count=0
        for(let delta=-90;delta<=90;delta+=.5){
          for(const opposite of [false,true]){
            const p=track.frame(middle+delta,opposite)
            for(const f of frames){
              if(Math.abs(f.x-p.x)>15 || Math.abs(f.z-p.z)>15)continue
              const side=(p.x-f.x)*Math.cos(f.yaw)-(p.z-f.z)*Math.sin(f.yaw)
              const along=(p.x-f.x)*Math.sin(f.yaw)+(p.z-f.z)*Math.cos(f.yaw)
              if(Math.abs(side)>course.section+1.93 || Math.abs(along)>1.59)continue
              // 下层从轨顶量到本线梁底，按盖梁底保守留出三米，包括单轨支座。
              const dy=item.lower?p.y-f.y-3:f.y-p.y-thickness
              structure.height=Math.min(structure.height,+dy.toFixed(2))
              count++
            }
          }
        }
        assert(count>0,id+' '+site.name+' 没有跨过运行股道')
        structure.measurements+=count
      }
    }
    for(const [index,frame] of frames.entries()){
      if(item.lower){
        const height=course.mono?4.7:6.42
        const blocked=space.obstacles(frame.x,frame.z,course.section+.15,frame.y-thickness,frame.y+height)
        for(const kind of ['轨道','建筑','公路','公路柱'] as const){
          if(blocked.has(kind))issues.push([id,item.name,index,'下层净空',kind].join(' '))
        }
      }
      for(const side of [-1,0,1]){
        const p=frame.local(side*course.section,0)
        const ground=space.ground.ground(p.x,p.z)
        if(!ground || ground.y>p.y-thickness+.015)issues.push([id,item.name,index,'土坡'].join(' '))
        const limits=space.obstacles(p.x,p.z,.12,p.y-thickness,p.y+(course.mono?.05:1.28))
        for(const obstruction of ['公路','公路柱','建筑'] as const){
          if(limits.has(obstruction))issues.push([id,item.name,index,obstruction].join(' '))
        }
      }
    }
    if(course.companion){
      assert(!course.hits.length && item.platform && item.ways[0]===1217809641)
      // 返程仅与另一幅支线并行。逐米检查两股桥梁，不冒充新的跨线接触点。
      const sibling=layouts.find(s=>s.site===site && !s.course.companion)!
      const primary=new Way(sibling.item.points.map(([x,,z])=>[x*.01,z*.01]))
      for(const f of frames){
        const distance=primary.nearest(f).distance
        assert(distance>=4.63,item.name+' 侵入相邻梁 '+distance)
        structure.separation=Math.min(structure.separation??Infinity,+distance.toFixed(2))
        structure.measurements++
      }
    }else{
      assert(structure.height>(course.mono?5.1:6.7),item.name+' 交叉净空不足 '+structure.height)
    }
    const block=packages[course.parcel]??=[]
    block.push(item)
    report.push(course.companion?{...structure,height:undefined,offset:undefined}:structure)
    if(course.companion)summary.approaches++
    else{
      summary.bridges++
      if(item.lower)summary.lowerDecks++
      else summary.upperDecks++
    }
    summary.piers+=columns
    console.log(id,item.name,course.companion?'线间距':'净高',structure.separation??structure.height,'偏差',structure.offset,'柱',columns,'最大跨',longest)
  }
  assert.deepEqual(handled.sort((a,b)=>a-b),anchors.slice().sort((a,b)=>a-b),id+' 分层铁路没有一一对应')
  const exclude=treesOverRails(space,scene.tiles)
  for(const mask of Object.values(exclude))summary.excluded+=Object.values(mask).flat().length
  if(output){
    // 不把运行时叠加的重庆植被记录混入基础地图场景。
    const original=readFileSync(join(root,'scenes',id+'.gz'))
    const raw=JSON.parse(gunzipSync(original).toString()) as CrossingScene
    let updated=false
    for(const [key,tile] of Object.entries(raw.tiles)){
      if(JSON.stringify(tile.railBridges)===JSON.stringify(packages[key]) &&
         JSON.stringify(tile.railExclude)===JSON.stringify(exclude[key]))continue
      updated=true
      if(packages[key])tile.railBridges=packages[key]
      else delete tile.railBridges
      if(exclude[key])tile.railExclude=exclude[key]
      else delete tile.railExclude
    }
    const next=updated?gzipSync(JSON.stringify(raw),{level:6}):original
    writeFileSync(join(output,'scenes',id+'.gz'),next,{flag:'wx'})
  }else{
    for(const [key,tile] of Object.entries(scene.tiles)){
      const data:GeoTile=tile
      assert(JSON.stringify(data.railBridges)===JSON.stringify(packages[key]),id+' 交叉桥梁数据与地图不一致 '+key)
      assert.deepEqual(data.railExclude,exclude[key],id+' 交叉桥树木避让有变化 '+key)
    }
  }
}
console.log(JSON.stringify(summary))
assert.deepEqual([summary.contacts,summary.junction,summary.above,summary.below],[101,41,38,22])
assert.deepEqual([summary.upperDecks,summary.lowerDecks],[23,14])
assert.equal(summary.approaches,1)
if(issues.length)console.error('交叉桥障碍',issues.length,issues.slice(0,20))
assert.equal(issues.length,0)
if(process.argv.includes('--report')){
  await Bun.write('docs/map-update/rail-overpasses.json',JSON.stringify({summary,report,lines:municipalities},null,2)+'\n')
}
