#!/usr/bin/env bun
/** 从提交给 WebGL 的几何中核对露天地图的出图端点、墙脚和桥墩。 */
import {strict as assert} from 'node:assert'
import {join} from 'node:path'
import {Group,InstancedMesh,Mesh,MeshBasicMaterial} from 'three'
import {lines} from '../src/game/network'
import {Batch,Materials,originalShape,release,smooth} from '../src/world/primitives'
import {buildStreets,streetSection,type Road} from '../src/world/roads'
import {NO_POST} from '../src/world/road-plan'
import type {GeoTile} from '../src/world/street-projection'
import {distantGeometry} from '../src/world/distant-streets'
import {cacheStreets,streetScene} from './geo/road_surface/rendered'

const api=process.env.METRO_DIR??'public/api'
const selected=process.argv.slice(2).filter(s=>!s.startsWith('--'))
const report=process.argv.includes('--report')
assert(!report || !selected.length,'完整报告须核对全部线路')
const records:(ReturnType<typeof checkGroup>&{id:string;detail:string})[]=[]
const key=(x:number,y:number,z:number)=>[x,y,z].map(Math.fround).join('/')

function supports(roads:Road[]){
  const expected=new Map<string,number>()
  for(const road of roads){
    const street=road.street
    if(!street?.posts || road.retired)continue
    for(const [index,[x,z,base,top]] of street.posts){
      if(street.flags[index-1]&NO_POST)continue
      const {coverage=1}=streetSection(road,index)
      if(coverage>=1)continue
      const id=key(x,(base+top)*.5,z)
      assert(!expected.has(id),'同一处重复放置公路立柱 '+id)
      expected.set(id,Math.round(smooth(coverage)*255))
    }
  }
  return expected
}

/** 挖方地面和公路可能只在墙顶的端点相碰。齐平的土墙是地形的一部分，需要遮住地下空间。 */
function isExcavation(tile:GeoTile,id:string){
  const cut=tile.roadbed
  if(!cut?.flush)return false
  for(const segment of cut.flush){
    for(const i of [segment*8,segment*8+4]){
      const x=cut.walls[i]*.001,z=cut.walls[i+1]*.001
      const crest=cut.walls[i+3]*.001+.024
      if(key(x,crest,z)===id)return true
    }
  }
  return false
}

function checkGroup(group:Group,m:Materials,expected:Map<string,number>,tile:GeoTile,label:string){
  let blended=0,columns=0,solidFaces=0,fadedFaces=0,matches=0,earth=0
  const tops=new Map<string,number>()
  for(const obj of group.children){
    if(!(obj instanceof Mesh))continue
    const {geometry}=obj
    if(obj instanceof InstancedMesh){
      const color=geometry.getAttribute('color')
      if(color){
        assert(color.itemSize===4 && color.count===obj.count && color.normalized,label+' 实例颜色数量不符')
        assert(obj.material.vertexColors && obj.material.transparent,label+' 实例透明度未启用')
        blended+=obj.count
      }
      if(originalShape(geometry)!==m.cylinder)continue
      const matrix=obj.instanceMatrix.array
      for(let i=0;i<obj.count;i++){
        const k=i*16+12
        const id=key(matrix[k],matrix[k+1],matrix[k+2])
        const opacity=expected.get(id)
        if(opacity===undefined)continue
        assert.equal(color?Math.round(color.getW(i)*255):255,opacity,label+' 立柱与桥面渐隐不符 '+id)
        expected.delete(id)
        columns++
      }
      continue
    }
    if(obj.name!=='沿线实景路网')continue
    const coverage=geometry.getAttribute('coverage')
    if(!coverage)continue
    const xyz=geometry.getAttribute('position')
    for(let i=0;i<xyz.count;i++){
      if(coverage.getX(i)>=1)continue
      const id=key(xyz.getX(i),xyz.getY(i),xyz.getZ(i))
      const alpha=smooth(coverage.getX(i))
      const prior=tops.get(id)
      if(prior!==undefined && Math.abs(alpha-prior)>.007)assert.fail(label+' 同一接缝的铺装深浅不同 '+id)
      tops.set(id,alpha)
    }
  }
  for(const obj of group.children){
    if(!(obj instanceof Mesh) || obj instanceof InstancedMesh || obj.name==='沿线实景路网')continue
    const {geometry,material}=obj
    const index=geometry.index!.array
    const xyz=geometry.getAttribute('position')
    const color=geometry.getAttribute('color')
    if(!color)continue
    const visibility=(vertex:number)=>color.itemSize===4?color.getW(vertex):1
    const layers=Array.isArray(material)?material:[material]
    const parts=Array.isArray(material)?geometry.groups:[{start:0,count:index.length,materialIndex:0}]
    let total=0
    for(const part of parts){
      const layer=layers[part.materialIndex!]
      assert.equal(part.start,total,label+' 墙面分组不连续')
      total+=part.count
      if(layer.transparent)fadedFaces+=part.count/3
      else solidFaces+=part.count/3
      if(color.itemSize!==4)continue
      for(let i=part.start;i<total;i+=3){
        const fade=visibility(index[i])<1 || visibility(index[i+1])<1 || visibility(index[i+2])<1
        if(fade!==layer.transparent)assert.fail(label+' 透明面与实色面混用 '+i)
      }
    }
    assert.equal(total,index.length,label+' 墙面索引覆盖不完整')
    if(!tops.size)continue
    for(let i=0;i<xyz.count;i++){
      const id=key(xyz.getX(i),xyz.getY(i),xyz.getZ(i))
      const target=tops.get(id)
      if(target===undefined)continue
      if(visibility(i)===1 && isExcavation(tile,id)){
        earth++
        continue
      }
      if(Math.abs(target-visibility(i))>.007)assert.fail(label+' 共用路缘未跟随路面 '+id+' '+target+' / '+visibility(i))
      matches++
    }
  }
  return {columns,blended,solidFaces,fadedFaces,matches,earth}
}

for(const line of lines){
  if(selected.length && !selected.includes(line.id))continue
  if(line.stations.every(s=>s.type==='tunnel'))continue
  const {roads,tiles}=await streetScene(line.id,join(api,'scenes'),process.env.METRO_PAVING??join(api,'paving'))
  const m=new Materials()
  cacheStreets(m,roads)
  for(const name of ['outer-asphalt','outer-asphalt-turns']){
    m.textures.set(name,new MeshBasicMaterial({transparent:true}))
  }
  const required=supports(roads)
  for(const detail of ['high','low','far']){
    const expected=new Map(required)
    const counts={columns:0,blended:0,solidFaces:0,fadedFaces:0,matches:0,earth:0}
    for(const [tileKey,tile] of Object.entries(tiles)){
      const group=new Group()
      if(detail==='far'){
        const posts=new Batch(m),bridges=new Batch(m)
        distantGeometry(tile,roads,posts,bridges).dispose()
        posts.finish(group,false,false)
        bridges.finish(group,false,false)
      }else{
        const stone=line.id.startsWith('cq') || !!tile.roadbed || !!tile.ways?.some(([id])=>roads[id].banks)
        buildStreets(group,m,tile,roads,detail==='low',false,stone)
      }
      const result=checkGroup(group,m,expected,tile,[line.id,detail,tileKey].join(' '))
      for(const field of Object.keys(counts) as (keyof typeof counts)[])counts[field]+=result[field]
      for(const obj of group.children){
        if(obj instanceof Mesh && !(obj instanceof InstancedMesh))obj.geometry.dispose()
      }
      release(group)
    }
    assert.equal(expected.size,0,line.id+' '+detail+' 没有提交全部渐隐立柱 '+[...expected.keys()].slice(0,3))
    records.push({id:line.id,detail,...counts})
    console.log(line.id,detail,counts.columns,'座渐隐桥墩',counts.fadedFaces,'个收边面',counts.matches,'处共点')
  }
  m.dispose()
}
assert(records.length>0)
const totals=['high','low','far'].map(detail=>{
  const rows=records.filter(row=>row.detail===detail)
  const total=(key:keyof ReturnType<typeof checkGroup>)=>rows.reduce((n,r)=>n+r[key],0)
  return {detail,lines:rows.length,columns:total('columns'),blended:total('blended'),
    solidFaces:total('solidFaces'),fadedFaces:total('fadedFaces'),matches:total('matches'),earth:total('earth')}
})
console.log(JSON.stringify(totals))
if(report)await Bun.write('docs/road-network/fade.json',JSON.stringify({totals,records},null,2)+'\n')
