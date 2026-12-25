import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {cityWoodHeight,cityTreeType} from '../../src/world/chongqing-trees'
import type {GeoTile} from '../../src/world/street-projection'
import {crownRadius,withinOutline} from './chongqing/clearance'
import type {CrossingSpace} from './crossing-space'

type Exclude=NonNullable<GeoTile['railExclude']>

/** 保留原林木分块和树影索引，仅在铁路经过的当前场景避让相交树冠。 */
export function treesOverRails(space:CrossingSpace,tiles:Record<string,GeoTile>){
  const files=process.env.METRO_DIR??'public/api'
  const city=space.primary.line.city==='cq'
  const result:Record<string,Exclude>={}
  for(const [key,tile] of Object.entries(tiles)){
    const mask:Exclude={street:[],grove:[],planted:[],forest:[]}
    function plant(group:keyof Exclude,index:number,x:number,y:number,z:number,h:number,type?:number){
      const neighbors=space.blocks.at(x,z)
      if(!neighbors)return
      const occupied=neighbors.some(volume=>{
        if(volume.kind!=='铁路桥' || y+h+.09<volume.bottom || y-.09>volume.top)return false
        const reach=city?crownRadius(type??cityTreeType(x,z,y,h,group==='street'),h):h*(h<3.36?.82:.61)+.14
        return withinOutline(x,z,volume.outline,volume.radius+reach)
      })
      if(occupied)mask[group].push(index)
    }
    const hidden=tile.cnExclude
    const skipStreet=new Set(hidden?.street),skipGrove=new Set(hidden?.grove)
    for(const [i,[x,y,z,h]] of tile.t.entries()){
      if(!skipStreet.has(i))plant('street',i,x,y,z,h)
    }
    for(const [i,[x,y,z,h,type]] of (tile.cnPlants??[]).entries())plant('planted',i,x*.1,y*.01,z*.1,h*.01,type)
    const grove=tile.grove??[]
    for(let i=0;i<grove.length;i+=4){
      if(!skipGrove.has(i/4))plant('grove',i/4,grove[i]*.1,grove[i+1]*.1,grove[i+2]*.1,grove[i+3]*.1)
    }
    if(tile.forest){
      const skip=new Set(hidden?.forest)
      const binary=gunzipSync(readFileSync(join(files,'woodland',tile.forest+'.gz')))
      const rows=new Uint16Array(binary.buffer,binary.byteOffset,binary.byteLength/2)
      const {c}=tile
      for(let i=0;i<rows.length;i+=4){
        if(skip.has(i/4))continue
        const u=rows[i]/65535,v=rows[i+1]/65535
        const x=c[0]+u*(c[2]-c[0])+v*(c[4]-c[0])
        const z=c[1]+u*(c[3]-c[1])+v*(c[5]-c[1])
        const word=rows[i+3]
        const h=city?cityWoodHeight(word):(word>>2)*.01
        plant('forest',i/4,x,rows[i+2]*.1,z,h,(word&3)===3?3:undefined)
      }
    }
    if(Object.values(mask).some(list=>list.length))result[key]=mask
  }
  return result
}
