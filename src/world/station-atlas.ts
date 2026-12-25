import * as T from 'three'
import type {GeoTile} from './street-projection'
import {inflated} from './street-data'

/** 站区最多跨四块 14 级影像。一起生成缩小层，避免每个地块都重复采样自己的最后一行像素。 */
export function stationGrid(keys:string[]){
  const entries=keys.map(key=>{
    const [,column,row]=key.split('-').map(Number)
    return {key,column,row}
  })
  const west=Math.min(...entries.map(t=>t.column))
  const north=Math.min(...entries.map(t=>t.row))
  const columns=Math.max(...entries.map(t=>t.column))-west+1
  const rows=Math.max(...entries.map(t=>t.row))-north+1
  const cells=entries.map(({key,column,row})=>{
    const x=column-west,y=row-north
    // Canvas 从左上起算。上传到 Three.js 后，贴图坐标原点在左下。
    const uv=new T.Vector4(x/columns,1-(y+1)/rows,1/columns,1/rows)
    const area=new T.Vector4(x/columns,y/rows,1/columns,1/rows)
    const source=`${column>>2}-${row>>2}`
    return {key,x,y,uv,area,source,u:column%4,v:row%4}
  })
  return {columns,rows,cells}
}

/** 12 级地类图的每个象限再四等分，192 个采样点与一张站区卫星影像重合。
 * 仅在跨越地类分块时裁出对应部分，消除林地在原始分块边界的突变。 */
export function joinLandCover(grid:ReturnType<typeof stationGrid>,layers:Map<string,Uint8Array>){
  const n=192
  const width=n*grid.columns,height=n*grid.rows
  const pixels=new Uint8Array(2*width*height)
  for(const {x,y,u,v,source} of grid.cells){
    const mask=layers.get(source)!
    if(mask.length!==768*768*2)throw Error('地类网格长度不符 '+source)
    for(let i=0;i<n;i++){
      const input=2*((v*n+i)*768+u*n)
      pixels.set(mask.subarray(input,input+2*n),2*((y*n+i)*width+x*n))
    }
  }
  const texture=new T.DataTexture(pixels,width,height,T.RGFormat)
  texture.magFilter=T.LinearFilter
  texture.minFilter=T.LinearMipmapLinearFilter
  texture.generateMipmaps=true
  texture.needsUpdate=true
  return texture
}

export class StationAtlas {
  private boundaries=new Map<number,{normal:T.BufferAttribute;index:number}[]>()
  private regions=new Map<string,T.Vector4>()
  private coverRegions=new Map<string,T.Vector4>()
  private constructor(readonly map:T.CanvasTexture,private mask?:T.DataTexture){}

  static async load(tiles:Record<string,GeoTile>){
    const keys=Object.keys(tiles)
    if(keys.length<2)return
    const grid=stationGrid(keys)
    const {columns,rows,cells}=grid
    const sources=new Set(cells.map(cell=>cell.source))
    const loader=new T.ImageLoader()
    const samples=new Map<string,Uint8Array>()
    const [input]=await Promise.all([
      Promise.all(cells.map(cell=>loader.loadAsync('/world/places/'+cell.key+'.jpg'))),
      sources.size>1 && Promise.all([...sources].map(async name=>{
        const file=await inflated('/api/cover/'+name+'.gz')
        samples.set(name,new Uint8Array(await file.arrayBuffer()))
      })),
    ])
    const side=input[0].naturalWidth
    const canvas=document.createElement('canvas')
    canvas.width=columns*side
    canvas.height=rows*side
    const ctx=canvas.getContext('2d')!
    // 两处站区只覆盖三格。空格没有几何面，延拓相邻瓦片边缘供远处缩小时采样。
    if(cells.length<columns*rows)for(const [i,{x,y}] of cells.entries()){
      if(cells.some(cell=>cell.y===y && cell.x!==x))continue
      ctx.drawImage(input[i],x===0?side-1:0,0,1,side,(1-x)*side,y*side,side,side)
    }
    const atlas=new StationAtlas(new T.CanvasTexture(canvas),samples.size?joinLandCover(grid,samples):undefined)
    for(const [i,cell] of cells.entries()){
      ctx.drawImage(input[i],cell.x*side,cell.y*side,side,side)
      atlas.regions.set(cell.key,cell.uv)
      atlas.coverRegions.set(cell.key,cell.area)
    }
    atlas.map.anisotropy=4
    atlas.map.colorSpace=T.SRGBColorSpace
    return atlas
  }

  cover(key:string){
    if(!this.mask)return
    return {canopy:{value:this.mask},areaOffset:{value:this.coverRegions.get(key)!}}
  }
  dispose(){
    this.map.dispose()
    this.mask?.dispose()
  }

  bind(key:string,geometry:T.BufferGeometry,material:T.ShaderMaterial){
    const uv=this.regions.get(key)!
    material.uniforms.earthRegion.value.copy(uv)
    const normal=geometry.getAttribute('normal') as T.BufferAttribute
    // 局部坡地会在规则格点之后追加共边顶点，按纹理坐标配对，不能用顶点总数反推网格宽度。
    const coords=geometry.getAttribute('uv')
    const [,col,row]=key.split('-').map(Number)
    for(let index=0;index<normal.count;index++){
      const u=coords.getX(index),v=1-coords.getY(index)
      if(u!==0 && v!==0 && u!==1 && v!==1)continue
      const cell=Math.round((col+u)*4096)*2**26+Math.round((row+v)*4096)
      if(!this.boundaries.has(cell))this.boundaries.set(cell,[])
      this.boundaries.get(cell)!.push({normal,index})
    }
  }

  /** 高程本已共边。只平均共边和四角的法线，不移动顶点、路面与植株。 */
  smoothEdges(){
    const total=new T.Vector3(),part=new T.Vector3()
    for(const shared of this.boundaries.values()){
      if(shared.length<2)continue
      total.set(0,0,0)
      for(const {normal,index} of shared)total.add(part.fromBufferAttribute(normal,index))
      total.normalize()
      for(const {normal,index} of shared)normal.setXYZ(index,total.x,total.y,total.z)
    }
    this.boundaries.clear()
  }
}
