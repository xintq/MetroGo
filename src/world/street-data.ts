import { placeKey, type Line, type Station } from '../game/network'
import { dataset } from '../data/service'
import type { GeoTile } from './street-projection'

export interface StreetCamera {
  id:string
  date:string
  x:number
  z:number
  north:number
  height:number
  pitch:number
  roll:number
  road:string
}
export interface Panorama extends StreetCamera {
  meters:number
  facing:number
}
export interface StationArea {
  point:number
  roads:string[]
  marks:[string,number][]
  exits:number
  pano?:Panorama
  still?:{name:string;kind:'exterior'|'interior';date:string;credit:string;license:string;source:string}
  source:'station'|'nearby'|'none'
}
interface AlongTrack extends StreetCamera {
  at:number
  side:number
  track:number
  facing?:number
}
interface Guide {
  places:Record<string,StationArea>
  street:Record<string,AlongTrack[]>
  info:{count:number;available:number;searched:number;verified:number;interior:number;exterior:number;localStreet:number}
}
const guide=await dataset<Guide>('places')
export const placeInfo=guide.info
export const photoPositions=(id:string)=>guide.street[id]??[]
export const areaOf=(line:Line,station:Station)=>guide.places[placeKey(line,station.name)]

interface RailView {
  id:string
  at:number
  from:number
  seconds:number
  subject:string
}

// 时码来自李达往方家栏的侧窗实拍。里程是区间内的估算值，只用于排序及跟随最近的照片。
const shenyangWindows:RailView[]=[
  {id:'sy3-lida',at:860,from:0,seconds:56.9,subject:'田野与厂房'},
  {id:'sy3-tiexi',at:2440,from:1,seconds:84.4,subject:'树带和厂区'},
  {id:'sy3-mabei',at:4370,from:1,seconds:103.5,subject:'高架下的公路'},
  {id:'sy3-zhongde',at:6640,from:3,seconds:154.5,subject:'工业园区'},
  {id:'sy3-ningguan',at:14790,from:7,seconds:300,subject:'城市天际线'},
]
const shenyangViews=[...photoPositions('sy3'),...shenyangWindows].sort((a,b)=>a.at-b.at)
export const alongViews=(lineId:string)=>lineId==='sy3'?shenyangViews:photoPositions(lineId)
export const railImage=(view:RailView)=>'/world/rail-views/'+view.id+'.jpg'

export function photoPeriod(date:string) {
  return date.slice(0,4)+' 年 '+Number(date.slice(4,6))+' 月'
}

export async function inflated(resource:string) {
  const response=await fetch(resource)
  if(!response.ok || !response.body)throw new Error(`地形文件 ${resource} 返回 HTTP ${response.status}`)
  // Vite 标记 Content-Encoding 时，浏览器已经解压。正式服务器按压缩文件原样发送。
  if(response.headers.get('content-encoding')?.toLowerCase()==='gzip')return response
  const stream=response.body.pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream)
}

export async function compressed<T>(resource:string):Promise<T> {
  return (await inflated(resource)).json()
}

/** 同时取基础地形与当前站区或线路的重庆植被。实拍和其他城市不请求这个图层。 */
export async function districtData<T extends {tiles:Record<string,GeoTile>}>(resource:string,garden?:string|number){
  const scene=compressed<T>(resource)
  if(garden===undefined)return scene
  type Patch=Pick<GeoTile,'cnPlants'|'cnExclude'|'cnBeds'>
  const parks=compressed<Record<string,Patch>>(`/api/parks/${garden}.gz`)
    .catch(error=>{
      console.warn('重庆补植层未能载入，保留原有树林',error)
      return {}
    })
  const [district,trees]=await Promise.all([scene,parks])
  for(const [key,details] of Object.entries(trees)){
    if(district.tiles[key])Object.assign(district.tiles[key],details)
  }
  return district
}
