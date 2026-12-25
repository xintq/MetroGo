import {strict as assert} from 'node:assert'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {fullTrip} from '../../src/game/network'
import {Train} from '../../src/game/train'
import {Track,trackStructure} from '../../src/world/track'
import {edgeAt,type Road} from '../../src/world/roads'

export interface CrossingRecord {
  start:number
  end:number
  way:number
  tags:Record<string,string>
  rail:number
  railClass?:'bridge'|'layer'|'other'
  railLayer?:string
  railBridge?:string
}

const bytes=readFileSync(join(import.meta.dir,'crossing-inventory.json.gz'))
export const crossings=JSON.parse(gunzipSync(bytes).toString()) as Record<string,CrossingRecord[]>
const individual=readFileSync(join(import.meta.dir,'direction-crossings.json.gz'))
export const directionalContacts=JSON.parse(gunzipSync(individual).toString()) as
  Record<string,[CrossingRecord[],CrossingRecord[]]>

/** 嘉陵江滨江路靠江一幅与返程单轨相交两次。取两点之间的桥面中心配准整段桥梁。
 * 保留正向交叉清单，以便道路、铁路及水面的核查能各自追溯到原始交点。 */
export function highwayContacts(id:string){
  if(id!=='cq2')return crossings[id]
  const targets=directionalContacts[id][1].filter(contact=>contact.way===247039110)
  assert.equal(targets.length,2)
  const [a,b]=targets
  assert.equal(a.tags.name,'嘉陵江滨江路')
  assert(a.railLayer==='2' && a.tags.layer==='3' && b.railLayer==='2' && b.tags.layer==='3')
  return [...crossings[id],{...a,end:b.start}].sort((a,b)=>a.start-b.start)
}

const walking=new Set(['footway','path','steps','pedestrian','cycleway'])

/** 单个 OSM 桥跨可能在打包时合入前后公路，沿轨道里程与道路实际投影配对，不依赖数组序号。 */
export function roadLevels(id:string,roads:Road[]){
  const track=new Track(new Train('T01',fullTrip(id)))
  const result=[]
  for(const entry of highwayContacts(id)){
    const {way,tags,rail,railLayer}=entry
    const start=(entry.start+entry.end)*.5
    if(!tags.highway || walking.has(tags.highway) || tags.highway==='construction')continue
    if(!tags.bridge || tags.bridge==='no')continue
    if(trackStructure(id,start)==='tunnel')continue
    const d=track.distanceAt(start)
    const axis=track.frame(d)
    const upper=Number(tags.layer??1)>Number(railLayer??0)
    const sameLayer=Number(tags.layer??1)===Number(railLayer??0)
    let nearest=Infinity,index=-1,drop=Infinity
    for(const [number,road] of roads.entries()){
      // 千厮门大桥上的机动车道和滨江路匝道在同一投影位置交叉，名称匹配优先于平面距离。
      if(!road.bridge || road.name!==(tags.name??''))continue
      let a=edgeAt(road,0)
      for(let i=1;i<road.points.length/5;i++){
        const b=edgeAt(road,i)
        const dx=b.x-a.x,dz=b.z-a.z
        const u=(axis.x-a.x)*dx+(axis.z-a.z)*dz
        const t=Math.max(0,Math.min(1,u/Math.max(.00001,dx**2+dz**2)))
        const gap=Math.hypot(a.x+t*dx-axis.x,a.z+t*dz-axis.z)
        if(gap<nearest){
          nearest=gap
          index=number
          drop=axis.y-a.y-t*(b.y-a.y)
        }
        a=b
      }
    }
    assert(nearest<3.5,id+' '+way+' 公路桥缺少可信匹配，偏移 '+nearest)
    result.push({index,start,way,rail,roadLayer:Number(tags.layer??1),railLayer:Number(railLayer??0),
      name:tags.name??'',upper,sameLayer,separation:+Math.abs(drop).toFixed(2),railAbove:drop>0,offset:+nearest.toFixed(2)})
  }
  return result
}
