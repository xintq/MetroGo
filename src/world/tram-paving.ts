import type {GeoTile} from './street-projection'
import {streetHull,type StreetUnion,type StreetVertex} from './street-union'

/** 双线中点、指向正线的单位向量、相对站心里程和架空轨面高程。null 表示嵌入街道。 */
export type TramSection=[number,number,number,number,number,number|null]
export interface TramPlatform {
  first:number
  last:number
  side:1|-1
  width:number
  mark?:boolean
  shelter?:[number,number,number,number] // 断面编号、横距、雨棚宽长
}
export interface StationTram {
  line:string
  half:number
  rows:TramSection[]
  platforms:TramPlatform[]
  open:number[] // 有下层通行净空的跨，编号指向起始断面
}

export const GROOVED_RAIL=9
export const BOARDING_ZONE=10
export const TRAM_ISLAND=11

export function stationTrams(tiles:Record<string,GeoTile>){
  return Object.values(tiles).find(t=>t.stationTrams)?.stationTrams??[]
}

export function tramPanel(plan:StationTram,i:number,platform?:TramPlatform,band?:[number,number]){
  const vertices:StreetVertex[]=[]
  const range=band??(platform?[0,platform.width]:[-plan.half,plan.half])
  for(const [x,z,nx,nz,along] of [plan.rows[i],plan.rows[i+1]]){
    for(const across of range){
      const offset=platform?platform.side*(across+plan.half):across
      vertices.push({x:x+nx*offset,z:z+nz*offset,across,along,junction:1})
    }
  }
  return streetHull(vertices)
}

/** 铁轨和路口共同裁切。钢轨与轨槽由同一面片着色，不在车道上方另盖平板。 */
export function embedRails(tiles:Record<string,GeoTile>,paving:StreetUnion){
  for(const plan of stationTrams(tiles)){
    for(let i=0;i<plan.rows.length-1;i++){
      if(plan.rows[i][5]!==null || plan.rows[i+1][5]!==null)continue
      paving.add(tramPanel(plan,i),{half:plan.half,rank:GROOVED_RAIL,lanes:-2,priority:310})
    }
    for(const stop of plan.platforms){
      if(!stop.mark)continue
      for(let i=stop.first;i<stop.last;i++){
        paving.add(tramPanel(plan,i,stop),{half:stop.width,rank:BOARDING_ZONE,lanes:1,priority:300})
      }
    }
  }
}
