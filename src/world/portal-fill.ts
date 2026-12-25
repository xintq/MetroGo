import * as T from 'three'
import {mix,randomSeed,saturate,smooth} from './primitives'
import type {Track} from './track'
import type {Road} from './roads'
import type {RoadSpace} from './viaduct'

/** 斜跨的道路两侧各放一条缓坡。按投影位置内插坡道高度，不能取整段最高值，
 * 否则填土会穿出下坡一侧的路面。 */
function pavementAt(road:Road,first:number,last:number,x:number,z:number){
  const coords=road.points
  let nearest=Infinity
  let height=0
  for(let i=first*5;i<last*5;i+=5){
    const dx=(coords[i+5]-coords[i])*.01
    const dz=(coords[i+7]-coords[i+2])*.01
    const a=x-coords[i]*.01
    const b=z-coords[i+2]*.01
    const f=saturate((a*dx+b*dz)/Math.max(dx*dx+dz*dz,.001))
    const squared=(a-dx*f)**2+(b-dz*f)**2
    if(squared>=nearest)continue
    nearest=squared
    height=mix(coords[i+1],coords[i+6],f)*.01
  }
  return {edge:Math.sqrt(nearest)-road.width*.5,height}
}

/** 九里以南，G202 爱大线斜跨双洞。地形格网将路口拉低到了轨下。
 * 以洞门的实际装配面为起点，连接公路接坡、洞顶和西侧原有山脊。 */
export function aidaFill(track:Track,start:number,meters:number,space:RoadSpace){
  const opening=Math.round(track.distanceAt(41873.2)/4)*4
  const reverse=track.isReturn()
  const sign=reverse?-1:1
  const owner=opening-30*sign
  if(owner<start || owner>=start+meters)return
  const road=space.roads[449]
  if(!road?.street || road.name!=='爱大线')return

  const seed=41873
  const rng=randomSeed(seed)
  const turf=new T.Color(0x899e57)
  const shade=new T.Color(0x526d3e)
  const stone=new T.Color(0xaaa18e)
  const plants:T.Vector3[]=[]
  const positions:number[]=[],colors:number[]=[],uv:number[]=[],indices:number[]=[]
  function vertex(p:T.Vector3,u:number,v:number,tint:T.Color){
    positions.push(p.x,p.y,p.z)
    colors.push(tint.r,tint.g,tint.b)
    uv.push(u,v)
  }
  for(const side of [-1,1]){
    let previous=-1,previousWall=-1
    for(let behind=-16;behind<=80;behind++){
      const d=opening-sign*behind
      const axis=track.frame(d,reverse)
      const half=track.gap(d)*.5
      const outside=Math.max(-behind,0)
      const shoulder=half+4.1+3.3*smooth(outside/15)
      const base=positions.length/3
      // 洞顶由两侧分别铺到中心。洞门以外只连接翼墙外的边坡，不能横穿轨道。
      const middle=7
      const outer=33
      for(let j=0;j<=middle+outer;j++){
        const x=j<middle?shoulder*j/middle:shoulder+j-middle
        const point=axis.local(sign*(side*x-half),0)
        const ground=space.elevation(point.x,point.z)
        const {height,edge}=pavementAt(road,6,36,point.x,point.z)
        const lateral=Math.max(0,x-shoulder)
        const noise=.47*Math.sin(.28*behind+.31*side*x)+.32*Math.sin(.46*side*x-.2*behind)
        const flare=smooth(lateral/8)
        const front=smooth(1-outside/(7+9*flare))
        const rim=axis.y+6.78+.18*noise+smooth(behind/24)*.34
        const hill=mix(ground-.72,rim+noise*flare,front*smooth(1-lateral/18))
        const foot=height-.37-Math.max(0,edge-.58)*.64
        const belt=smooth(1-outside/16)*smooth(lateral/6+front)
        const fill=Math.max(hill,mix(ground-.72,foot,belt))
        const blend=smooth((outer-lateral)/10)*smooth((80-behind)/18)
        const cap=height-.36+Math.max(0,edge-1.42)*.83
        point.y=Math.min(cap,mix(ground-.72,fill,blend))
        const tint=shade.clone().lerp(turf,.53+.4*noise)
        tint.lerp(stone,.62*smooth((6-behind)/7)*smooth(1-lateral/3))
        vertex(point,behind,x*side,tint)
        if(j>middle && edge>3.32 && point.y>ground+.49 && rng()<.105 &&
            !space.occupied(point.x,point.z,point.y,3.2))plants.push(point)
      }
      if(previous>=0){
        for(let j=behind<=0?middle:0;j<middle+outer;j++){
          const a=previous+j,b=base+j
          if(side>0)indices.push(a,b,a+1,a+1,b,b+1)
          else indices.push(a,a+1,b,a+1,b+1,b)
        }
      }
      previous=base
      if(behind>0)continue
      // 门额向外逐渐矮下去的石砌翼墙。每排与坡面使用同一个顶点坐标。
      const lip=new T.Vector3().fromArray(positions,(base+middle)*3)
      const floor=space.elevation(lip.x,lip.z)-1.2
      const wall=positions.length/3
      vertex(lip,behind,0,stone)
      const depth=lip.y-floor
      lip.y=floor
      vertex(lip,behind,depth,stone.clone().multiplyScalar(.69))
      if(previousWall>=0)indices.push(previousWall,wall,previousWall+1,previousWall+1,wall,wall+1)
      previousWall=wall
    }
  }
  const geometry=new T.BufferGeometry()
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3))
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  geometry.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return {geometry,plants,seed,lattice:[]}
}
