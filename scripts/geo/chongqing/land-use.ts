import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {withinOutline} from './clearance'

type Kind='water'|'paved'|'development'|'park'|'wood'|'scrub'|'grass'
type XY=[number,number]
type Poly=[Kind,number[][]]
interface CoverMap {
  sha256:string
  lineOrigins:Record<string,XY>
  stopOrigins:Record<string,XY>
  trees:XY[]
  scale:number
  cells:Record<string,Poly[]>
}

const map:CoverMap=JSON.parse(gunzipSync(readFileSync(new URL('./green-spaces.json.gz',import.meta.url))).toString())
export const mapSource=map.sha256
const priority:Record<Kind,number>={water:6,paved:5,wood:4,scrub:3,grass:2,park:1,development:0}

/** 线路和站区都使用 UTM 48N。前者以第一座站台为原点，后者以单独测定的站心为原点。 */
export class LandUse {
  private east:number
  private north:number
  constructor(id:string,place?:string){
    const origin=place===undefined?map.lineOrigins[id]:map.stopOrigins[place]
    if(!origin)throw Error('缺少地表原点 '+(place??id))
    this.east=origin[0]
    this.north=origin[1]
  }
  at(x:number,z:number){
    const east=this.east+x,north=this.north-z
    const u=Math.floor(east/map.scale),v=Math.floor(north/map.scale)
    const cell=map.cells[u+'-'+v]
    if(!cell)return
    const dx=(east-u*map.scale)*10,dz=(north-v*map.scale)*10
    let best:Kind|undefined
    for(const [kind,rings] of cell){
      if(best && priority[best]>=priority[kind])continue
      if(!withinOutline(dx,dz,rings[0],0))continue
      if(rings.length>1 && rings.slice(1).some(ring=>withinOutline(dx,dz,ring,0)))continue
      if(kind==='water')return kind
      best=kind
    }
    return best
  }
  station(name:string){
    const [east,north]=map.stopOrigins[name]
    return {x:east-this.east,z:this.north-north}
  }
  *trees(){
    for(const [x,y] of map.trees)yield {x:x-this.east,z:this.north-y}
  }
}
