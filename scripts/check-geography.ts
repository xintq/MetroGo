#!/usr/bin/env bun
/** 检查地表线路的可用数据、衔接、坡面路床、林木落点和轨道净空，仅读取本机游戏资源。 */
import {gunzipSync} from 'node:zlib'
import {join} from 'node:path'
import {strict as assert} from 'node:assert'
import {lines,fullTrip} from '../src/game/network.ts'
import {Train} from '../src/game/train.ts'
import {Track} from '../src/world/track.ts'
import {groundAt,type GeoTile} from '../src/world/street-projection.ts'
import {edgeAt,type Road} from '../src/world/roads.ts'
import {roadContacts} from './geo/road-contact.ts'
import fine from '../src/world/fine-grid.json'
import pines from '../docs/dalian-pines.json'

const root=process.env.METRO_PUBLIC??join(import.meta.dir,'../public')
const source=(name:string)=>Bun.file(join(root,name))
const table=[]
const errors:string[]=[]
for(const key of fine)assert(await source('world/mountains/13-'+key+'.jpg').exists(),key)
for(const line of lines){
  if(line.stations.every(s=>s.type==='tunnel'))continue
  const scene=JSON.parse(gunzipSync(await source('api/scenes/'+line.id+'.gz').bytes()).toString()) as {
    tiles:Record<string,GeoTile>; roads:Road[]; mountains:Record<string,number[]>
  }
  const track=new Track(new Train('DL1201',fullTrip(line.id)))
  const tiles=Object.values(scene.tiles)
  const bounds=tiles.map(({c})=>[Math.min(c[0],c[2],c[4],c[6]),Math.min(c[1],c[3],c[5],c[7]),
      Math.max(c[0],c[2],c[4],c[6]),Math.max(c[1],c[3],c[5],c[7])])
  let last=0
  function ground(x:number,z:number){
    const value=groundAt(tiles[last],x,z)
    if(value!==undefined)return value
    for(let i=0;i<tiles.length;i++){
      const box=bounds[i]
      if(x<box[0]-.2 || z<box[1]-.2 || x>box[2]+.2 || z>box[3]+.2)continue
      const level=groundAt(tiles[i],x,z)
      if(level===undefined)continue
      last=i
      return level
    }
    return undefined
  }
  let exposed=0,missing=0
  for(let d=0;d<track.length;d++){
    if(track.environment(d)==='tunnel')continue
    const f=track.frame(d)
    if(ground(f.x,f.z)===undefined)missing++
    exposed++
  }
  let samples=0,under=0,worst=0,bridges=0,meters=0,joints=0,trees=0,plants=0,buildings=0
  let edges=0,outside=0,pineCount=0
  const pieces=scene.roads.map(road=>new Uint8Array(road.points.length/5-1))
  const problems=[]
  for(const [key,tile] of Object.entries(scene.tiles)){
    assert(await source('world/ortho/'+key+'.jpg').exists(),key)
    const [x,y]=key.split('-').map(Number)
    assert(await source(`api/cover/${x>>3}-${y>>3}.gz`).exists(),key)
    const n=Math.round(Math.sqrt(tile.e.length))
    const east=scene.tiles[`${x+1}-${y}`],south=scene.tiles[`${x}-${y+1}`]
    if(east)assert.deepEqual([tile.c[2],tile.c[3],tile.c[6],tile.c[7]],[east.c[0],east.c[1],east.c[4],east.c[5]],key)
    if(south)assert.deepEqual(tile.c.slice(4),south.c.slice(0,4),key)
    for(let i=0;i<n;i++){
      if(east){
        edges++
        assert.equal(tile.e[i*n+n-1],east.e[i*n],key+' 东侧高程')
      }
      if(south){
        edges++
        assert.equal(tile.e[n*(n-1)+i],south.e[i],key+' 南侧高程')
      }
    }
    for(const [i,start,end] of tile.ways??[]) {
      const row=pieces[i]
      for(let j=start;j<end;j++)row[j]++
    }
    buildings+=tile.b.length
    if(tile.forest){
      const bytes=gunzipSync(await source('api/woodland/'+tile.forest+'.gz').bytes())
      assert.equal(bytes.byteLength%8,0)
      const rows=new Uint16Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/2)
      for(let j=0;j<rows.length;j+=4){
        if((rows[j+3]&3)===0)pineCount++
        if((rows[j+3]&3)===3)plants++
        else trees++
      }
    }
    trees+=tile.t.length
    if(line.id==='dl12')pineCount+=tile.t.filter(row=>row[4]===0).length
  }
  for(const key of Object.keys(scene.mountains)) {
    assert(await source('api/elevation/'+key+'.gz').exists(),key)
    assert(await source('api/cover/'+key+'.gz').exists(),key)
    assert(await source('world/mountains/12-'+key+'.jpg').exists(),key)
  }
  for(const [number,road] of scene.roads.entries()){
    if(pieces[number].some(n=>n!==1))errors.push(line.id+' 有遗漏或重复道路段 '+number)
    const p=road.points
    meters+=p[p.length-2]*.01
    if(road.bridge)bridges++
    if(!(p[4]&4))joints++
    if(!(p[p.length-1]&4))joints++
    let prev:[number,number,number,number,number]|undefined
    for(let i=0;i<p.length;i+=5){
      const edge=edgeAt(road,i/5)
      const here:[number,number,number,number,number]=[edge.x,edge.y,edge.z,edge.rightX*edge.half,edge.rightZ*edge.half]
      for(const q of [-1,-.66666667,-.33333333,0,.33333333,.66666667,1]){
        for(let j=0;j<(prev?2:1);j++){
          let x=here[0]+here[3]*q,z=here[2]+here[4]*q,y=here[1]
          if(prev&&j){
            x=(x+prev[0]+prev[3]*q)*.5
            z=(z+prev[2]+prev[4]*q)*.5
            y=(y+prev[1])*.5
          }
          const level=ground(x,z)
          if(level===undefined){outside++;continue}
          samples++
          if(level-y>.015){
            worst=Math.max(worst,level-y)
            under++
            if(problems.length<3)problems.push([number,i/5,road.name,x,z,y,level])
          }
        }
      }
      prev=here
    }
  }
  const {triangles,contacts,buried,min,missing:incomplete}=roadContacts(scene.tiles,scene.roads)
  if(incomplete || buried || outside)errors.push(`${line.id} 缺少地表的采样点 ${outside}，未覆盖三角形 ${incomplete}，净空不足 ${buried}`)
  if(line.id==='dl12'){
    assert.equal(pines.summary.pines,pineCount)
    assert.equal(pines.summary.trees,trees)
    for(const section of pines.sections)for(const side of [section.left,section.right]){
      assert(side['55'].percent>=75,'近轨松林占比不足 '+section.from)
    }
  }
  if(missing || under)errors.push(line.id+' 缺少地表 '+missing+' 米，路面压盖 '+under+' 点，最大 '+worst.toFixed(3)+' 米 '+JSON.stringify(problems))
  const stats={line:line.id,exposed,missing,blocks:tiles.length,roads:scene.roads.length,meters:Math.round(meters),bridges,joints,
               samples,under,outside,edges,triangles,contacts,incomplete,buried,minClearance:Math.floor(min*10000)/10000,
               buildings,trees,plants,pineCount:line.id==='dl12'?pineCount:undefined}
  console.log(stats.line,JSON.stringify(stats))
  table.push(stats)
}
if(process.argv.includes('--report'))await Bun.write('docs/terrain-audit.json',JSON.stringify(table,null,2)+'\n')
assert.deepEqual(errors,[])
console.log('全部可见地表和道路采样点通过')
