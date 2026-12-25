import {cross,terrainGrid,type GroundVertex,type Location} from '../../src/world/terrain-grid.ts'
import type {GeoTile} from '../../src/world/street-projection.ts'

export interface Contact extends Location {
  y:number
  tile:GeoTile
  corners:GroundVertex[]
  weights:number[]
}
type Visitor=(point:Contact)=>void

/** 只保留裁剪边左侧。地面和投影三角形的高差是线性的，极值必在交集的顶点上。 */
export function clip(poly:Location[],a:Location,b:Location) {
  const clipped:Location[]=[]
  let last=poly.at(-1)!
  let from=cross(a,b,last)
  for(const p of poly){
    const to=cross(a,b,p)
    if((from<0)!==(to<0)){
      const t=from/(from-to)
      clipped.push({x:last.x+(p.x-last.x)*t,z:last.z+(p.z-last.z)*t})
    }
    if(to>=0)clipped.push(p)
    last=p
    from=to
  }
  return clipped
}

function bounds(points:Location[]) {
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity
  for(const {x,z} of points){
    left=Math.min(x,left)
    right=Math.max(x,right)
    top=Math.min(z,top)
    bottom=Math.max(z,bottom)
  }
  return {left,top,right,bottom}
}

function cells(box:ReturnType<typeof bounds>,visit:(key:number)=>void){
  for(let col=Math.floor(box.left/512);col<=Math.floor(box.right/512);col++){
    for(let row=Math.floor(box.top/512);row<=Math.floor(box.bottom/512);row++)visit(col*65536+row)
  }
}

export function intersectTerrain(tiles:Record<string,GeoTile>) {
  const surfaces=Object.values(tiles).map(tile=>{
    const corners=[0,2,4,6].map(i=>({x:tile.c[i],z:tile.c[i+1]}))
    return {tile,box:bounds(corners),visit:terrainGrid(tile),seen:0}
  })
  const bins=new Map<number,typeof surfaces>()
  for(const surface of surfaces)cells(surface.box,k=>{
    if(!bins.has(k))bins.set(k,[])
    bins.get(k)!.push(surface)
  })
  let pass=0
  return (poly:Location[],visit:Visitor)=>{
    const box=bounds(poly)
    let area=0
    pass++
    cells(box,k=>{
      for(const entry of bins.get(k)??[]){
        if(entry.seen===pass)continue
        entry.seen=pass
        const {left,right,top,bottom}=entry.box
        if(box.left>right || box.right<left || box.top>bottom || box.bottom<top)continue
        entry.visit(poly,(a,b,c)=>{
          let cut=clip(poly,a,b)
          if(cut.length<3)return
          cut=clip(cut,b,c)
          if(cut.length<3)return
          cut=clip(cut,c,a)
          if(cut.length<3)return
          const denom=cross(a,b,c)
          const corners=[a,b,c]
          for(let j=2;j<cut.length;j++)area+=Math.abs(cross(cut[0],cut[j-1],cut[j]))*.5
          for(const p of cut){
            const u=cross(b,c,p)/denom,v=cross(c,a,p)/denom,w=cross(a,b,p)/denom
            visit({x:p.x,z:p.z,y:u*a.y+v*b.y+w*c.y,tile:entry.tile,corners,weights:[u,v,w]})
          }
        })
      }
    })
    return area
  }
}
