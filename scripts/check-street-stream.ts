#!/usr/bin/env bun
/** 用游戏本身的地块队列重放两档画质，独立从道路清单检查每座桥的整条铺装。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {fullTrip,lines} from '../src/game/network'
import {Train} from '../src/game/train'
import {Track} from '../src/world/track'
import {bridgeNeighbors,denseDistrict,StreetStream,WHOLE_STREET_BLOCK} from '../src/world/street-stream'
import {streetScene} from './geo/road_surface/rendered'
import {tileBounds} from './geo/road_surface/browser'

const api=process.env.METRO_DIR??'public/api'
const paving=process.env.METRO_PAVING??join(api,'paving')
const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const records=[]
const step=Number(process.argv.find(arg=>arg.startsWith('--step='))?.slice(7)??14)
assert(Number.isFinite(step) && step>0,'请用 --step=米数 指定每帧前进的距离')
type DisplayedStreets=Pick<StreetStream,'visible'|'background'>

for(const line of lines){
  if(selected.length && !selected.includes(line.id))continue
  if(line.stations.every(s=>s.type==='tunnel'))continue
  const {roads,tiles}=await streetScene(line.id,join(api,'scenes'),paving)
  const links=bridgeNeighbors(tiles,roads)
  const layout=Object.entries(tiles).map(([key,tile])=>({key,...tileBounds(tile)}))
  // 路段可多次返回同一地块，分别按实际分块和道路编号追踪，不依赖加载器的关联表判断是否接通。
  const locations=new Map<number,Set<string>>()
  const segments=new Map<number,[string,number,number][]>()
  for(const [key,tile] of Object.entries(tiles)){
    for(const [id,a,b] of tile.ways??[]){
      if(roads[id].retired)continue
      if(!segments.has(id))segments.set(id,[])
      segments.get(id)!.push([key,a,b])
      if(!roads[id].bridge)continue
      if(!locations.has(id))locations.set(id,new Set())
      locations.get(id)!.add(key)
    }
  }
  // 所有整块显示的路面都应能接到邻区。按跨界次数计数，环路两次过界也分别检查。
  const joins=new Map<string,string[]>()
  for(const rows of segments.values()){
    if(rows.length<2)continue
    rows.sort((a,b)=>a[1]-b[1])
    for(let i=1;i<rows.length;i++){
      const [left,,end]=rows[i-1],[right,start]=rows[i]
      assert.equal(end,start)
      if(left===right)continue
      for(const [from,to] of [[left,right],[right,left]]){
        if(!joins.has(from))joins.set(from,[])
        joins.get(from)!.push(to)
      }
    }
  }
  const peers=new Map<string,Set<string>>()
  for(const blocks of locations.values()){
    if(blocks.size<2)continue
    for(const key of blocks){
      const neighbors=peers.get(key)??new Set()
      for(const other of blocks)if(key!==other)neighbors.add(other)
      peers.set(key,neighbors)
    }
  }

  for(const mode of ['low','high','switch'] as const){
    const row={line:line.id,mode,starts:0,walking:0,switches:0,initialFrames:0,maxStart:0,staged:0,retainedFrames:0,
      initialPairs:0,movingPairs:0,farEnds:0,nearChecks:0,missing:0,broken:0,duplicated:0,
      nearJoins:0,outerJoins:0,cutJoins:0}
    const failures:string[]=[]
    function checkJoins(stream:DisplayedStreets,key:string,at:number,outer:boolean){
      for(const next of joins.get(key)??[]){
        if(outer)row.outerJoins++
        else row.nearJoins++
        if(stream.visible.has(next) || stream.background.get(next))continue
        row.cutJoins++
        if(failures.length<4)failures.push([at,key,next,'相邻道路没有接续'].join(' '))
      }
    }
    function inspect(stream:DisplayedStreets,x:number,z:number,at:number,cold:boolean){
      const near=cold?661:400
      for(const b of layout){
        const dx=Math.max(0,b.left-x,x-b.right)
        const dz=Math.max(0,b.top-z,z-b.bottom)
        if(dx*dx+dz*dz>near*near)continue
        row.nearChecks++
        if(!stream.visible.has(b.key)){
          row.missing++
          if(failures.length<4)failures.push([at,b.key,'缺少近景',Math.hypot(dx,dz)].join(' '))
        }
      }
      for(const key of stream.visible){
        checkJoins(stream,key,at,false)
        if(stream.background.has(key))row.duplicated++
        for(const other of peers.get(key)??[]){
          if(cold)row.initialPairs++
          else row.movingPairs++
          if(stream.visible.has(other))continue
          if(stream.background.get(other)===WHOLE_STREET_BLOCK)row.farEnds++
          else{
            row.broken++
            if(failures.length<4)failures.push([at,key,other,cold?'首帧':'行驶'].join(' '))
          }
        }
      }
      for(const [key,mask] of stream.background){
        if(mask===WHOLE_STREET_BLOCK)checkJoins(stream,key,at,true)
      }
    }

    for(const reverse of [false,true]){
      const trip=fullTrip(line.id)
      if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
      const track=new Track(new Train('T01',trip))
      let stream:StreetStream|undefined
      let displayed:DisplayedStreets|undefined
      let remaining=0
      let lastX=Infinity,lastZ=Infinity,previousLow=false
      for(let d=0;d<track.length;d+=step){
        if(!track.daylight(d)){
          stream=undefined
          displayed=undefined
          remaining=0
          lastX=lastZ=Infinity
          continue
        }
        const {x,z}=track.frame(d)
        const at=Math.round(track.chainage(d))
        const low=mode==='low'||(mode==='switch' && Math.floor(d/280)%2===1)
        if(!stream){
          stream=new StreetStream(tiles,links)
          for(let tick=0;tick<=layout.length*2+1;tick++){
            if(!stream.update(x,z,low))break
          }
          assert(stream.ready,line.id+' 露天起点没有准备完毕')
        }else if(previousLow!==low)row.switches++
        previousLow=low
        // Horizon 会先拿走队列中的任务。密集街区在第三帧才实际装入，
        // 前两帧画的仍是上次提交的道路，包括当时可见的远端桥面。
        if(remaining>0){
          remaining--
        }else{
          const change=stream.update(x,z,low)
          if(displayed && change?.prepare && denseDistrict(tiles[change.prepare])){
            remaining=2
            row.staged++
          }
        }
        if(remaining>0)row.retainedFrames++
        else displayed={visible:new Set(stream.visible),background:new Map(stream.background)}
        row.walking++
        assert(displayed)
        inspect(displayed,x,z,at,false)
        // 另以独立首屏，从每次超过 64 米的重排点开始。拒绝把后续补齐的帧当成首帧。
        if(!reverse && mode!=='switch' && Math.hypot(x-lastX,z-lastZ)>64){
          lastX=x
          lastZ=z
          const initial=new StreetStream(tiles,links)
          let frames=0
          do{
            initial.update(x,z,low)
            frames++
            assert(frames<=layout.length*2+1,line.id+' 首帧加载停滞')
          }while(!initial.ready)
          row.starts++
          row.initialFrames+=frames
          row.maxStart=Math.max(row.maxStart,frames)
          inspect(initial,x,z,at,true)
        }
      }
    }
    records.push(row)
    console.log(line.id,mode,row.starts,'个独立首屏',row.walking,'个行车位置',row.broken,'处接桥问题',row.missing,'处近景缺块',failures.join('、'))
  }
}

const totals={lines:new Set(records.map(r=>r.line)).size,step,starts:0,walking:0,switches:0,staged:0,retainedFrames:0,
  maxStart:Math.max(...records.map(r=>r.maxStart)),initialFrames:0,initialPairs:0,movingPairs:0,
  farEnds:0,nearChecks:0,missing:0,broken:0,duplicated:0,nearJoins:0,outerJoins:0,cutJoins:0}
for(const key of ['starts','walking','switches','staged','retainedFrames','initialFrames','initialPairs','movingPairs',
  'farEnds','nearChecks','missing','broken','duplicated','nearJoins','outerJoins','cutJoins'] as const){
  totals[key]=records.reduce((n,r)=>n+r[key],0)
}
console.log('整桥装卸复测',JSON.stringify(totals))
assert.equal(totals.broken+totals.duplicated+totals.missing+totals.cutJoins,0)
if(process.argv.includes('--report')){
  assert(!selected.length && step===14 && totals.lines===26 && totals.farEnds>0 && totals.staged>0)
  await Bun.write('docs/road-network/stream.json',JSON.stringify({...totals,records},null,2)+'\n')
}
