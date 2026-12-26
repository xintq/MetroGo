import { join } from 'node:path'
import { fromFile } from 'geotiff'
import proj4 from 'proj4'

type Point=[number,number]

export function zone(line:string) {
  return line.startsWith('cq')?32648:32651
}

/** 从瓦片左上角求场景原点。游戏横轴向东，纵轴向南，单位为米。 */
export function origin(tiles:Record<string,{c:number[]}>,epsg:number):Point {
  const projection=proj4('EPSG:4326','EPSG:'+epsg)
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity
  let sumX=0,sumY=0,count=0
  for(const [key,tile] of Object.entries(tiles)){
    const parts=key.split('-').map(Number)
    const [zoom,column,row]=parts.length===2?[15,...parts]:parts
    const scale=2**zoom
    const lon=column/scale*360-180
    const lat=Math.atan(Math.sinh(Math.PI*(1-2*row/scale)))*180/Math.PI
    const [east,north]=projection.forward([lon,lat])
    const x=east-tile.c[0],y=-north-tile.c[1]
    minX=Math.min(minX,x)
    maxX=Math.max(maxX,x)
    minY=Math.min(minY,y)
    maxY=Math.max(maxY,y)
    sumX+=x
    sumY+=y
    count++
  }
  if(!count || !Number.isFinite(sumX+sumY) || Math.max(maxX-minX,maxY-minY)>.103){
    throw new Error('地块平面坐标不一致')
  }
  return [sumX/count,sumY/count]
}

async function readElevation(file:string) {
  const tiff=await fromFile(file)
  try {
    const image=await tiff.getImage()
    const [west,north]=image.getOrigin()
    const [dx,dy]=image.getResolution()
    const width=image.getWidth(),height=image.getHeight()
    const offset=image.getGeoKeys()?.GTRasterTypeGeoKey===2?0:.5
    const [values]=await image.readRasters({samples:[0]})
    const missing=image.getGDALNoData()
    if(missing!==null){
      for(let i=0;i<values.length;i++)if(values[i]===missing)values[i]=0
    }

    // 在像元中心做双线性插值。越过图幅边缘时取最近一列或一行。
    return (lon:number,lat:number)=>{
      const x=Math.min(width-1,Math.max(0,(lon-west)/dx-offset))
      const y=Math.min(height-1,Math.max(0,(lat-north)/dy-offset))
      const left=Math.floor(x),top=Math.floor(y)
      const right=Math.min(left+1,width-1),bottom=Math.min(top+1,height-1)
      const u=x-left,v=y-top
      const first=values[top*width+left]*(1-u)+values[top*width+right]*u
      const last=values[bottom*width+left]*(1-u)+values[bottom*width+right]*u
      const result=first*(1-v)+last*v
      return values instanceof Float32Array?Math.fround(result):result
    }
  } finally {
    await tiff.close()
  }
}

export class Terrain {
  private rasters=new Map<string,Awaited<ReturnType<typeof readElevation>>>()
  constructor(private folder:string){}

  async heights(points:Point[],epsg:number,group:string):Promise<Float64Array> {
    const projection=proj4('EPSG:4326','EPSG:'+epsg)
    const result=new Float64Array(points.length)
    const tiles=new Map<string,number[]>()
    const locations=points.map(([x,y],i)=>{
      const coords=projection.inverse([x,-y])
      const lon=Math.floor(coords[0]),lat=Math.floor(coords[1])
      if(lat!==38 || lon!==122){ // 该幅全部在海上，没有对应文件。
        const name=join(this.folder,group,lat+'_'+lon+'.tif')
        const indices=tiles.get(name)
        if(indices)indices.push(i)
        else tiles.set(name,[i])
      }
      return coords
    })
    for(const [name,indices] of tiles){
      const sample=this.rasters.get(name)??await readElevation(name)
      this.rasters.delete(name)
      this.rasters.set(name,sample)
      if(this.rasters.size>8)this.rasters.delete(this.rasters.keys().next().value!)
      for(const i of indices)result[i]=sample(locations[i][0],locations[i][1])
    }
    return result
  }
}
