import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {join} from 'node:path'
import {edgeAt,type Road} from '../../src/world/roads'
import {SpatialGrid} from './chongqing/clearance'
import {roadLevels} from './road-crossings'

interface Intersection {
  way:number
  other:number
  upper:number
  lower:number
  tags:Record<string,string>
  x:number
  z:number
}

interface Segment {
  index:number
  n:number
}

const bytes=readFileSync(join(import.meta.dir,'approach-inventory.json.gz'))
const intersections=JSON.parse(gunzipSync(bytes).toString()) as Record<string,Intersection[]>

/** 投影到打包后的道路。曾家岩同一个公路桥在两条线中分别以各自的首站为原点。 */
export function bridgeApproaches(id:string,roads:Road[]){
  if(!intersections[id]?.length)return []
  const grid=new SpatialGrid<Segment>()
  const marked=roadLevels(id,roads).filter(e=>e.upper)
  for(const [index,road] of roads.entries()){
    const p=road.points
    for(let n=0;n+1<p.length/5;n++){
      const i=n*5
      grid.insert({index,n},p[i]*.01,p[i+2]*.01,p[i+5]*.01,p[i+7]*.01,4)
    }
  }
  const pairs=[]
  for(const {way,other,upper,lower,tags,x,z} of intersections[id]){
    const main=marked.find(e=>e.way===way)
    if(!main)continue
    const nearest=(primary:boolean)=>{
      let best=3.5
      let result:undefined|{index:number;n:number;meters:number;level:number;offset:number}
      for(const {index,n} of grid.at(x,z)??[]){
        const road=roads[index]
        if(primary!==(index===main.index))continue
        if(!primary && (road.name!==(tags.name??'') || !!road.bridge!==!!(tags.bridge && tags.bridge!=='no')))continue
        const a=edgeAt(road,n),b=edgeAt(road,n+1)
        const dx=b.x-a.x,dz=b.z-a.z
        const fraction=Math.max(0,Math.min(1,((x-a.x)*dx+(z-a.z)*dz)/Math.max(.0001,dx*dx+dz*dz)))
        const gap=Math.hypot(x-a.x-fraction*dx,z-a.z-fraction*dz)
        if(gap>=best)continue
        best=gap
        result={index,n,meters:a.distance+(b.distance-a.distance)*fraction,level:a.y+(b.y-a.y)*fraction,offset:gap}
      }
      return result
    }
    const a=nearest(true),b=nearest(false)
    if(!a || !b)continue
    // 金七线和沈海高速的一侧同层标注。沿用另一幅已标出的下穿关系，记录为推定。
    const inferred=upper===lower
    const top=upper>=lower?a:b
    const bottom=upper>=lower?b:a
    pairs.push({way,other,top,bottom,inferred,delta:top.level-bottom.level})
  }
  return pairs
}
