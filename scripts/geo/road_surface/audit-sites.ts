/** 共用站区桥面、路端植被与单精度地表。按游戏剔除索引保留原始植株编号。 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cityWoodHeight } from '../../../src/world/chongqing-trees'
import type { GeoTile, TramVerge } from '../../../src/world/street-projection'

interface Plant {
  label:string
  group:string
  index:number
  x:number
  y:number
  z:number
  height:number
}

function layer<T>(file:string):Record<string,T> {
  const bytes=Bun.gunzipSync(readFileSync(file))
  return JSON.parse(new TextDecoder().decode(bytes))
}

export function* plants(api:string,line:string,tiles:Record<string,GeoTile>):Generator<Plant> {
  const garden=join(api,'parks',line+'.gz')
  const city=line.startsWith('cq') || (/^\d+$/.test(line) && existsSync(garden))
  const parks=city?layer<Pick<GeoTile,'cnExclude'|'cnPlants'>>(garden):{}
  const verges=line==='dl201'||line==='dl202'?layer<TramVerge>(join(api,'tram-verges',line+'.gz')):{}
  for(const [label,tile] of Object.entries(tiles)){
    const patch=parks[label]
    const hide=patch?.cnExclude??tile.cnExclude
    const skip=(group:'street'|'grove'|'planted'|'forest'|'verge')=>new Set([
      ...group!=='verge'?tile.railExclude?.[group]??[]:[],
      ...group!=='verge' && group!=='planted'?hide?.[group]??[]:[],
      ...tile.streetSites?.trees?.[group]??[],
    ])
    const street=skip('street')
    for(const [index,[x,y,z,height]] of tile.t.entries()){
      if(!street.has(index))yield {label,group:'street',index,x,y,z,height}
    }
    const grove=tile.grove
    if(grove){
      const hidden=skip('grove')
      for(let i=0;i<grove.length;i+=4)if(!hidden.has(i/4)){
        yield {label,group:'grove',index:i/4,x:grove[i]*.1,y:grove[i+1]*.1,z:grove[i+2]*.1,height:grove[i+3]*.1}
      }
    }
    const planted=skip('planted')
    for(const [index,[x,y,z,h]] of (patch?.cnPlants??[]).entries()){
      if(!planted.has(index))yield {label,group:'planted',index,x:x*.1,y:y*.01,z:z*.1,height:h*.01}
    }
    const verge=skip('verge')
    for(const [index,[x,y,z,height]] of (verges[label]?.plants??[]).entries()){
      if(!verge.has(index))yield {label,group:'verge',index,x,y,z,height}
    }
    if(!tile.forest)continue
    const bytes=Bun.gunzipSync(readFileSync(join(api,'woodland',tile.forest+'.gz')))
    if(bytes.length%8)throw new Error(label+' 林地图层长度异常')
    const wood=new Uint16Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/2)
    const forest=skip('forest')
    const {c}=tile
    for(let i=0;i<wood.length;i+=4){
      if(forest.has(i/4))continue
      const u=wood[i]/65535,v=wood[i+1]/65535
      const x=c[0]+u*(c[2]-c[0])+v*(c[4]-c[0])
      const z=c[1]+u*(c[3]-c[1])+v*(c[5]-c[1])
      const height=city?cityWoodHeight(wood[i+3]):(wood[i+3]>>2)*.01
      yield {label,group:'forest',index:i/4,x,z,y:wood[i+2]*.1,height}
    }
  }
}

/** 单独显示的跨线桥板不属于 stationPaving 中已经拼过面的上层。 */
export function independent(tiles:Record<string,GeoTile>,decks:{way?:number;points:number[]}[]) {
  const values=Object.values(tiles)
  const upper=values.find(tile=>tile.stationPaving?.length)?.stationPaving?.slice(1)??[]
  const merged=new Set<number>()
  for(const [key,tile] of Object.entries(tiles)){
    for(const road of tile.stationDecks??[]){
      if(road.overpass && upper.some(plan=>plan.rows?.[key]?.includes(road.rows[0])))merged.add(road.overpass.way)
    }
  }
  const spans:number[][]=[]
  for(const {way,points} of decks){
    if(way!==undefined && merged.has(way))continue
    const faces:number[]=[]
    for(let i=0;i+6<points.length;i+=6){
      for(const offset of [0,3,6,6,3,9]){
        const j=i+offset
        faces.push(Math.fround(points[j]),Math.fround(points[j+1]),Math.fround(points[j+2]))
      }
    }
    spans.push(faces)
  }
  return spans
}

export function* groundTiles(file:string) {
  const bytes=readFileSync(file)
  let offset=0
  while(offset<bytes.length){
    const points=bytes.readUInt32LE(offset)*3
    const faces=bytes.readUInt32LE(offset+4)*3
    offset+=8
    if(offset+4*(points+faces)>bytes.length)throw new Error(file+' 地表网格被截断')
    const vertices=new Float32Array(bytes.buffer,bytes.byteOffset+offset,points)
    offset+=points*4
    const indices=new Uint32Array(bytes.buffer,bytes.byteOffset+offset,faces)
    offset+=faces*4
    yield {vertices,indices}
  }
}

/** 还原 Batch.at 的列主序矩阵和上传单精度时的舍入。位置及尺寸为毫米，角度为微弧度。 */
export function supportMatrices(boxes:number[]) {
  if(boxes.length%8)throw new Error('跨路支座数据不完整')
  const matrices=new Float32Array(boxes.length*2)
  for(let i=0;i<boxes.length;i+=8){
    const t=i*2
    const width=boxes[i+4]*.001,height=boxes[i+5]*.001,depth=boxes[i+6]*.001
    const angle=boxes[i+3]*1e-6
    const cos=Math.cos(angle),sin=Math.sin(angle)
    matrices[t]=cos*width
    matrices[t+2]=-sin*width
    matrices[t+5]=height
    matrices[t+8]=sin*depth
    matrices[t+10]=cos*depth
    matrices[t+12]=boxes[i]*.001
    matrices[t+13]=boxes[i+1]*.001
    matrices[t+14]=boxes[i+2]*.001
    matrices[t+15]=1
  }
  return matrices
}
