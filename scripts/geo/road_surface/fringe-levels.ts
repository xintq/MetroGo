#!/usr/bin/env bun
/** 新接道路的初始标高。只读地形，不移动原站房、楼脚或树木。最终路网随后按限界整体拟合。 */
import {strict as assert} from 'node:assert'
import {mkdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {gzipSync,gunzipSync} from 'node:zlib'
import type {Road} from '../../../src/world/roads'
import type {GeoTile} from '../../../src/world/street-projection'
import {roadContacts} from '../road-contact'

interface Stretch {
  kind:'link'|'paired'|'aisle'|'junction'
  road:number
  target?:number
  first:number
  added:number
}

function raiseToGround(scene:{roads:Road[];tiles:Record<string,GeoTile>},stretches:Stretch[]){
  const {roads,tiles}=scene
  const affected=new Set<number>()
  for(const entry of stretches){
    affected.add(entry.road)
    if(entry.kind==='link')affected.add(entry.target!)
  }
  const changes=new Map<number,Int32Array>()
  const initial=roadContacts(tiles,roads,(_,gap,id,section)=>{
    if(gap>=.046)return
    assert(affected.has(id),'旧路上存在其他高度变化 '+id)
    const row=roads[id]
    let values=changes.get(id)
    if(!values)changes.set(id,values=new Int32Array(row.points.length/5))
    const lift=Math.ceil((.085-gap)*100)
    values[section]=Math.max(values[section],lift)
    values[section+1]=Math.max(values[section+1],lift)
  })
  if(initial.missing)throw new Error('延长段缺少地形 '+JSON.stringify(initial.uncharted.slice(0,3)))
  const prior=new Map<number,number[]>()
  for(const id of affected){
    const points=roads[id].points
    prior.set(id,points.slice())
    const lift=changes.get(id)
    if(lift)for(let i=0;i<lift.length;i++)points[5*i+1]+=lift[i]
  }
  // 不给曲线两端留下陡坎。按实际里程双向限制增高量，已有相接断面使用同一高程。
  let modified=true
  for(let pass=0;modified;pass++){
    assert(pass<=affected.size+2,'接坡未收敛')
    modified=false
    for(const id of affected){
      const p=roads[id].points
      for(const sign of [1,-1]){
        const start=sign===1?5:p.length-10
        for(let i=start;i>=0 && i<p.length;i+=sign*5){
          const j=i-sign*5
          const dx=Math.abs(p[i+3]-p[j+3])
          const budget=Math.floor(.151*dx)
          if(p[i+1]<p[j+1]-budget){
            p[i+1]=p[j+1]-budget
            modified=true
          }
        }
      }
    }
    for(const {kind,road,target} of stretches){
      if(kind!=='link')continue
      const a=roads[road].points,b=roads[target!].points
      assert(a.at(-5)===b[0] && a.at(-3)===b[2],'原图道路接头平面不匹配')
      if(a.at(-4)!==b[1]){
        a[a.length-4]=b[1]=Math.max(a.at(-4)!,b[1])
        modified=true
      }
    }
  }
  let lifted=0,highest=0
  for(const [id,before] of prior){
    const current=roads[id].points
    for(let i=1;i<before.length;i+=5){
      const delta=current[i]-before[i]
      if(delta>0){
        highest=Math.max(highest,delta)
        lifted++
      }
    }
  }
  const final=roadContacts(tiles,roads)
  assert.equal(final.missing+final.buried,0,'新的路段仍被地形遮挡')
  return {lifted,highest:highest/100,buried:initial.buried,contacts:final.contacts}
}

const source=resolve(process.argv[2])
const output=resolve(process.argv[3])
const sections=await Bun.file(join(source,'sections.json')).json()
await mkdir(output)
for(const name of Object.keys(sections)){
  const filename=name+'.gz'
  const scene=JSON.parse(gunzipSync(await Bun.file(join(source,filename)).bytes()).toString())
  const fit=raiseToGround(scene,sections[name].sections)
  sections[name].ground=fit
  await Bun.write(join(output,filename),gzipSync(JSON.stringify(scene),{level:6}))
  console.log(name,fit.lifted,'个断面接坡，最大抬高',fit.highest,'米')
}
await Bun.write(join(output,'sections.json'),JSON.stringify(sections,null,2)+'\n')
