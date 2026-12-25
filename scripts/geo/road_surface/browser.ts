import {strict as assert} from 'node:assert'
import {Group,Mesh} from 'three'
import type {GeoTile} from '../../../src/world/street-projection'
import {buildStreets,type Road} from '../../../src/world/roads'
import {Materials,release} from '../../../src/world/primitives'
import {cacheStreets} from './rendered'

export function tileBounds({c}:GeoTile){
  const x=[c[0],c[2],c[4],c[6]],z=[c[1],c[3],c[5],c[7]]
  return {left:Math.min(...x),right:Math.max(...x),top:Math.min(...z),bottom:Math.max(...z)}
}

export function roadBlocks(tiles:Record<string,GeoTile>,signatures:Map<string,Set<string>>){
  return [...signatures.keys()].map(name=>({name,...tileBounds(tiles[name])}))
}

/** 按地块四角算到轨道的最短水平距离。路口可能从相邻地块伸出，近景半径另留 20 米。 */
export function verifyStreetFrames(blocks:ReturnType<typeof roadBlocks>,point:{x:number;z:number},frames:string[][],label:string){
  const {x,z}=point
  const near=blocks.filter(b=>{
    const dx=Math.max(0,b.left-x,x-b.right)
    const dz=Math.max(0,b.top-z,z-b.bottom)
    return Math.hypot(dx,dz)<=400
  })
  assert(frames.length>0,label+' 没有驾驶帧')
  for(const [index,keys] of frames.entries()){
    for(const {name} of near){
      assert(keys.includes(name),label+' 第 '+(index+1)+' 帧缺少近景道路 '+name)
    }
  }
  return {near:near.length,frames:frames.length,loaded:new Set(frames.at(-1)).size}
}

/** 使用和 WebGL 相同的顶点与三角形索引，验证加载的是本线路的新铺装。 */
export function roadSignatures(tiles:Record<string,GeoTile>,roads:Road[]){
  const m=new Materials()
  cacheStreets(m,roads)
  const tables=new Map<string,Set<string>>()
  for(const [key,tile] of Object.entries(tiles)){
    const group=new Group()
    buildStreets(group,m,tile,roads,true,false)
    const records=new Set<string>()
    for(const mesh of group.children){
      if(!(mesh instanceof Mesh) || mesh.name!=='沿线实景路网')continue
      const points=mesh.geometry.getAttribute('position').array
      const faces=mesh.geometry.index.array
      let sum=2166136261
      for(const field of [points,faces]){
        const view=new Uint8Array(field.buffer,field.byteOffset,field.byteLength)
        for(let i=0;i<view.length;i++)sum=Math.imul(sum^view[i],16777619)
      }
      records.add([points.length/3,faces.length/3,sum>>>0].join('/'))
    }
    release(group)
    if(records.size)tables.set(key,records)
  }
  m.dispose()
  return tables
}
