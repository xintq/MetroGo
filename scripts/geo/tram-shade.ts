#!/usr/bin/env bun
/** 用本机 Bun 提前计算电车街的楼影。直接运行时只读复算，传入目录时生成新文件。 */
import {strict as assert} from 'node:assert'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {gunzipSync,gzipSync} from 'node:zlib'
import {attachWallShades,GroundShade,wallShadeHeader} from '../../src/world/ground-shade'
import {Materials} from '../../src/world/primitives'
import {groundAt,type GeoTile} from '../../src/world/street-projection'
import {fullTrip} from '../../src/game/network'
import {Train} from '../../src/game/train'
import {Track,trackStructure} from '../../src/world/track'
import {detachedRails} from '../../src/world/tram-avenue'
import piers from '../../src/world/tram-piers.json'
import {footbridges,footbridgeFrame} from '../../src/world/footbridges'

/** 把桥底和墩脚的接触阴影烘到与楼房同一张地表纹理，车外镜头无需多一遍绘制。 */
function bridgeShadows(grid:Map<string,GroundShade>,tiles:Record<string,GeoTile>){
  const track=new Track(new Train('T01',fullTrip('dl202')))
  const entries=Object.entries(tiles)
  let last=0
  function shade(x:number,z:number,radius:number,opacity:number,soft=false){
    for(let i=0;i<entries.length;i++){
      const current=(last+i)%entries.length
      const [key,tile]=entries[current]
      if(groundAt(tile,x,z)===undefined)continue
      const block=grid.get(key)!
      const {c}=tile
      const dx=c[2]-c[0],dz=c[3]-c[1],bx=c[4]-c[0],bz=c[5]-c[1]
      const factor=block.span/(dx*bz-dz*bx)
      const u=((x-c[0])*bz-(z-c[1])*bx)*factor,v=((z-c[1])*dx-(x-c[0])*dz)*factor
      block.stain(u,v,Math.max(1.63,radius*block.span/Math.hypot(dx,dz)),opacity,soft)
      last=current
      return
    }
  }
  for(let at=0;at<track.length;at++){
    if(trackStructure('dl202',at)!=='elevated' || !detachedRails(at))continue
    const frame=track.frame(at-track.trainLength*.5)
    const p=frame.local(-2.25,0)
    shade(p.x,p.z,6.51,118,true)
    shade(p.x+3.04,p.z-2.61,6.1,155)
  }
  for(const span of footbridges.dl202){
    const frame=footbridgeFrame(track,span)
    for(let x=span.edges[0];x<=span.edges[1];x+=.8){
      const p=frame.local(x,0)
      shade(p.x+2.32,p.z-1.22,2.1,103,true)
    }
    for(const [x] of span.piers){
      const p=frame.local(x,0)
      shade(p.x,p.z,2.28,218,true)
    }
  }
  for(const pier of piers){
    const frame=track.frame(pier.at-track.trainLength*.5)
    for(const column of pier.columns){
      const p=frame.local(column.offset-2.25,0)
      shade(p.x,p.z,3.54,247,true)
    }
  }
}

const output=process.argv[2]
if(output)mkdirSync(output,{recursive:true})
const tracks=await Bun.file('public/api/tracks.json').json()
for(const id of ['dl201','dl202']){
  assert(!tracks[id].water?.length,'有水面裁剪的线路需要用对应岸线筛选建筑')
  const scene=gunzipSync(readFileSync('public/api/scenes/'+id+'.gz'))
  const {tiles}=JSON.parse(scene.toString()) as {tiles:Record<string,GeoTile>}
  const keys=Object.keys(tiles).sort()
  const generated=new Map<string,Uint8Array[]>()
  for(const key of keys)generated.set(key,[])
  for(const low of [false,true]){
    const owner=new Materials()
    // 所有相邻地块先相连，再投影。复核时倒序创建地块，检查接缝是否依赖加载顺序。
    const order=output?keys:keys.slice().reverse()
    const grid=new Map(order.map(key=>[key,new GroundShade(owner,key,low)]))
    for(const [key,shade] of grid)shade.projectWalls(tiles[key])
    if(id==='dl202')bridgeShadows(grid,tiles)
    for(const [key,shade] of grid){
      generated.get(key)!.push(shade.texture.image.data as Uint8Array)
      shade.dispose()
    }
    owner.dispose()
  }
  const binary=Buffer.concat([wallShadeHeader(keys),...keys.flatMap(key=>generated.get(key)!)])
  const file=join(output??'public/api/tram-shade',id+'.gz')
  if(output)writeFileSync(file,gzipSync(binary,{level:9}),{flag:'wx'})
  const packed=readFileSync(file)
  const unpacked=gunzipSync(packed)
  assert(binary.equals(unpacked),id+' 投影与地形数据不一致')
  attachWallShades(tiles,unpacked)
  for(const key of keys){
    const [full,low]=generated.get(key)!
    assert(Buffer.from(full).equals(tiles[key].wallShade!.full))
    assert(Buffer.from(low).equals(tiles[key].wallShade!.low))
  }
  console.log(id,keys.length,'块街区，两档画质',binary.length,'字节，压缩后',packed.length,'字节')
}
