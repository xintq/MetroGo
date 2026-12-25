import {exteriorPlots} from '../../../src/world/building-plots'
import type {GeoTile} from '../../../src/world/street-projection'
import type {UnderWater} from '../../../src/world/river-city'

/** 只取实际绘制的分栋和落地外墙。车库上空的住宅和通透站厅的支柱单独处理。 */
export function streetFootprints(tiles:Record<string,GeoTile>,water?:UnderWater){
  const footprints=[]
  for(const [key,tile] of Object.entries(tiles)){
    const level=new Map<number,number>()
    for(const plot of exteriorPlots(tile,tile.shore&&water?(x,_y,z)=>water(x,-Infinity,z):water)){
      if(plot.station)continue
      const {index,coords,bottom,base,height}=plot
      const part=level.get(index)??0
      level.set(index,part+1)
      footprints.push([key,index,part,bottom,base+height,coords])
    }
    for(const [index,row] of tile.aprons?.entries()??[]){
      const [building,x,z,turn,half,reach,bottom,top]=row
      if(!level.has(building))continue
      const c=Math.cos(turn*.0001),s=Math.sin(turn*.0001)
      const corners=[[-half,-9],[-half,reach],[half,reach],[half,-9]]
      const coords=corners.flatMap(([u,v])=>[(x+c*u+s*v)*.01,(z-s*u+c*v)*.01])
      footprints.push([key,building,-index-1,bottom*.01,top*.01+1.1,coords])
    }
  }
  return footprints
}
