import {cross} from '../../src/world/terrain-grid.ts'
import {edgeAt,kerbArc,type Road} from '../../src/world/roads.ts'
import type {GeoTile} from '../../src/world/street-projection.ts'
import {intersectTerrain,type Contact} from './terrain-intersection.ts'

interface Point { x:number; y:number; z:number }
type Edge=ReturnType<typeof edgeAt>
type Check=(p:Contact,clearance:number,roadIndex:number,segment:number)=>void

function point(edge:Edge,side:number):Point{
  return {x:edge.x+edge.rightX*side,y:edge.y,z:edge.z+edge.rightZ*side}
}

/** 路面三角形和地形三角形相交后的每个角都必须露出地表。包括弯道和支路终点的弧形封口。 */
export function roadContacts(tiles:Record<string,GeoTile>,roads:Road[],check?:Check) {
  const overlap=intersectTerrain(tiles)
  let roadIndex=0,segment=0
  let triangles=0,contacts=0,buried=0,missing=0,edgeArea=0
  let min=Infinity
  const uncharted:Point[]=[]
  function triangle(a:Point,b:Point,c:Point) {
    const signed=cross(a,b,c)
    if(Math.abs(signed)<1e-8)return
    triangles++
    const covered=overlap([a,b,c],p=>{
      const road=(a.y*cross(b,c,p)+b.y*cross(c,a,p)+c.y*cross(a,b,p))/signed
      const clearance=road-p.y
      min=Math.min(min,clearance)
      contacts++
      if(clearance<.04)buried++
      check?.(p,clearance,roadIndex,segment)
    })
    const outside=Math.abs(signed)*.5-covered
    if(outside>.0001){
      edgeArea+=outside
      missing++
      uncharted.push(a,b,c)
    }
  }
  function cap(edge:Edge,half:number,facing:number) {
    let last:Point|undefined
    for(let i=0;i<=12;i++){
      const [x,y,z]=kerbArc(edge,half,facing,i)
      const current={x,y,z}
      if(last)triangle(edge,last,current)
      last=current
    }
  }
  for(roadIndex=0;roadIndex<roads.length;roadIndex++){
    const road=roads[roadIndex]
    segment=0
    let edge=edgeAt(road,0)
    const rounded=!road.bridge && road.rank<3
    if(rounded && (road.points[4]&4))cap(edge,edge.half,-1)
    let left=point(edge,-edge.half),right=point(edge,edge.half)
    for(let i=1;i<road.points.length/5;i++){
      segment=i-1
      edge=edgeAt(road,i)
      const nextLeft=point(edge,-edge.half),nextRight=point(edge,edge.half)
      triangle(left,right,nextLeft)
      triangle(nextLeft,right,nextRight)
      left=nextLeft
      right=nextRight
    }
    if(rounded && (road.points.at(-1)!&4))cap(edge,edge.half,1)
  }
  return {triangles,contacts,buried,min,missing,edgeArea,uncharted}
}
