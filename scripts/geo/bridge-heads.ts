#!/usr/bin/env bun
/** 线路折线在车站附近拉直，区间位置按站距平滑插值。直接把原始标签里程套上去会使两轨
 * 同时偏移。只校准两方向节点相差不超过一米、且都偏离旧边界至少 1.5 米的共用桥头。 */
import {strict as assert} from 'node:assert'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'

type MapEnd=[number,number,number,string]
interface Direction {structures:MapEnd[]}
interface Rail {sections:[number,number][]}
const data=join(import.meta.dir,'bridge-directions.json.gz')
const source=JSON.parse(gunzipSync(readFileSync(data)).toString()) as Record<string,Direction[]>
const root=process.env.METRO_DIR??'public/api'
const [input,output]=process.argv.slice(2)
assert.equal(!!input,!!output,'离线校准需要同时传入源文件和新文件名')
const profiles=JSON.parse(readFileSync(input??join(root,'tracks.json'),'utf8')) as Record<string,Rail>
const original:Record<string,number[]>={
  dl12:[1417.7,5899.2,13748.9,16997.6,17376.6,17611.1],
  qd11:[5045.1,15904.8,24030.7],
  qd8:[10622.7],
}
let adjusted=0
for(const [id,boundaries] of Object.entries(original)){
  const {sections}=profiles[id]
  const records=source[id].map(dir=>dir.structures.filter(s=>s[3]==='bridge'))
  for(const old of boundaries){
    const index=sections.findIndex(([s])=>Math.abs(s-old)<5.5)
    assert(index>0,id+' 未找到桥头 '+old)
    const entering=sections[index][1]===1
    assert.notEqual(entering,sections[index-1][1]===1)
    const ends=records.map(direction=>{
      const matches=direction.map(row=>row[entering?1:2]).filter(x=>Math.abs(x-old)<5.5)
      assert.equal(matches.length,1,id+' 节点不唯一 '+old)
      return matches[0]
    })
    const [a,b]=ends
    assert(Math.abs(a-b)<=1 && Math.min(Math.abs(a-old),Math.abs(b-old))>=1.5,id+' 需重新核对 '+old)
    const calibrated=Math.round((entering?Math.min(a,b):Math.max(a,b))*10)/10
    assert.equal(sections[index][0],input?old:calibrated,id+' 共用桥头与测绘位置不符')
    if(input)sections[index][0]=calibrated
    console.log(id,old,calibrated,'米，节点投影',a,b)
    adjusted++
  }
}
assert.equal(adjusted,10)
if(output)writeFileSync(output,JSON.stringify(profiles)+'\n',{flag:'wx'})
console.log('两轨节点共同确认的桥头',adjusted,'个')
