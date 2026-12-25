import {gunzipSync} from 'node:zlib'
import {readFileSync} from 'node:fs'
import {join,dirname} from 'node:path'
import type {GeoTile} from '../../../src/world/street-projection'
import {cityCrowns,cityTreeType,cityWoodHeight} from '../../../src/world/chongqing-trees'
import {terracePlants} from '../../../src/world/terrace'

/** 把重庆站区的最大冠幅和风摆投影给人行道选线。车行道路侧还会独立复核。 */
export function stationCanopies(tiles:Record<string,GeoTile>,file:string){
  type Patch=Pick<GeoTile,'cnExclude'|'cnPlants'|'cnBeds'>
  const parks=JSON.parse(gunzipSync(readFileSync(file)).toString()) as Record<string,Patch>
  const result:number[][]=[]
  function add(x:number,z:number,h:number,type:number){
    if(Math.hypot(x,z)>745)return
    const radius=cityCrowns[type].radius*1.07*h+.0055*Math.min(10,h)
    result.push([x,z,radius])
  }
  for(const [key,tile] of Object.entries(tiles)){
    const patch=parks[key]
    const exclude=patch?.cnExclude
    const hidden=new Set(exclude?.street)
    for(const [i,[x,y,z,h]] of tile.t.entries()){
      if(!hidden.has(i))add(x,z,h,cityTreeType(x,z,y,h,true))
    }
    const sparse=new Set(exclude?.grove)
    const grove=tile.grove??[]
    for(let i=0;i<grove.length;i+=4){
      if(sparse.has(i/4))continue
      const x=grove[i]*.1,y=grove[i+1]*.1,z=grove[i+2]*.1,h=grove[i+3]*.1
      add(x,z,h,cityTreeType(x,z,y,h,false))
    }
    if(tile.forest){
      const skip=new Set(exclude?.forest)
      const bytes=gunzipSync(readFileSync(join(dirname(file),'../woodland',tile.forest+'.gz')))
      const words=new Uint16Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/2)
      const {c}=tile
      for(let i=0;i<words.length;i+=4){
        if(skip.has(i/4))continue
        const u=words[i]/65535,v=words[i+1]/65535
        const x=c[0]+u*(c[2]-c[0])+v*(c[4]-c[0])
        const z=c[1]+u*(c[3]-c[1])+v*(c[5]-c[1])
        const h=cityWoodHeight(words[i+3])
        add(x,z,h,(words[i+3]&3)===3?3:cityTreeType(x,z,words[i+2]*.1,h,false))
      }
    }
    for(const [a,,c,h,type] of patch?.cnPlants??[])add(a*.1,c*.1,h*.01,type)
    for(const bed of patch?.cnBeds??[]){
      for(const {x,z,h} of terracePlants(bed))add(x,z,h,3)
    }
  }
  return result
}
