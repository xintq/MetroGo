import {groundAt,type GeoTile} from './street-projection'
import type {UnderWater} from './river-city'

/** 航片也会把趸船、跨江桥面识别为高楼。岸线已经裁掉的水面不能再支撑普通房屋。 */
function submerged(tile:GeoTile,index:number,underWater:UnderWater){
  const row=tile.b[index]
  if(!tile.footings || row.length<8 || tile.surveyed?.[index] || tile.crossingStation?.index===index)return false
  if(tile.waterPlots)return tile.waterPlots.includes(index)
  // 旧地图没有整栋水域交集。沿用保守判定，避免误删岛上房屋和跨越水面的建筑。
  if(row[1]>5 || tile.terraces?.[index])return false
  const base=tile.footings[index*2+1]*.01+.2
  let sumX=0,sumZ=0
  for(let i=2;i<row.length;i+=2){
    const x=row[i],z=row[i+1]
    if(!underWater(x,base,z))return false
    const next=i+2<row.length?i+2:2
    if(!underWater((x+row[next])*.5,base,(z+row[next+1])*.5))return false
    sumX+=x
    sumZ+=z
  }
  const count=(row.length-2)*.5
  return underWater(sumX/count,base,sumZ/count)
}

/** 保留地基、分栋和阴影共用的原索引，线路切换时不改写共享地块。 */
export function* buildingFootprints(tile:GeoTile,underWater?:UnderWater){
  for(const entry of tile.b.entries()){
    if(tile.railBuildings?.includes(entry[0]))continue
    if(underWater && submerged(tile,entry[0],underWater))continue
    yield entry
  }
}

/** 岩土标高已按每片建筑轮廓和地形的全部交点离线计算，运行时只读厘米值。 */
export function* buildingPlots(tile:GeoTile,underWater?:UnderWater){
  for(const [index,source] of buildingFootprints(tile,underWater)){
    const [ground,height,...outline]=source
    const seed=Math.round(outline[0]*137+outline[1]*3)
    if(tile.crossingStation?.index===index){
      // 站厅下方通透。原占地仍可用于测高和断面展示，绘制时只在实际墩位建基础。
      const base=tile.crossingStation.axis[3]-6.25
      const bottom=Math.min(...tile.crossingStation.columns.flatMap(([,a,b])=>[a,b]))
      yield {index,seed,height,coords:outline,base,bottom,stepped:false,station:tile.crossingStation}
      continue
    }
    const court=tile.courts?.find(c=>c.pads.includes(index))
    // 车库仍按地面错层设墙脚，外墙上端伸入同一块庭院顶板 4 厘米。
    const ceiling=court ? court.top-court.thickness+.04 : undefined
    const terraces=tile.terraces?.[index]
    if(terraces){
      // 山坡上的高层楼在不同街面有各自的首层。低侧的楼高能容纳高侧至少三层时，
      // 共用整栋楼的一条檐线。低矮民房和高差很大的院落仍按原台地逐级收顶。
      const levels=terraces.map(row=>row[1])
      const lowest=Math.min(...levels)
      const rise=(Math.max(...levels)-lowest)*.01
      const common=ceiling===undefined && height>=12 && height-rise>=Math.max(9.15,height*.54)
      for(const [low,high,...coords] of terraces){
        const base=high*.01+.2
        let wall=height
        if(ceiling!==undefined)wall=ceiling-base
        else if(common)wall-=(high-lowest)*.01
        yield {index,seed,height:wall,coords,base,bottom:low*.01-.38,
          stepped:true,outline:common?outline:undefined}
      }
      continue
    }
    let base:number,bottom:number
    if(tile.footings){
      bottom=tile.footings[index*2]*.01-.38
      base=tile.footings[index*2+1]*.01+.2
    }else{
      // 兼容尚未烘焙地基的本地导入数据。
      const levels=[ground]
      for(let j=0;j<outline.length;j+=2)levels.push(groundAt(tile,outline[j],outline[j+1])??ground)
      bottom=Math.min(...levels)-.38
      base=Math.max(...levels)+.2
    }
    yield {index,seed,height:ceiling===undefined?height:ceiling-base,coords:outline,base,bottom,stepped:false,outline:undefined}
  }
}

/** 下层车库及裙楼已完整覆盖地面。塔楼外墙只从裙楼屋面露出一次，避免在下面重复绘制楼脚和窗户。 */
function* outsidePodiums(tile:GeoTile,underWater?:UnderWater){
  if(!tile.towerBases){
    yield* buildingPlots(tile,underWater)
    return
  }
  const drawn=new Set<number>()
  for(const plot of buildingPlots(tile,underWater)){
    const tower=tile.towerBases[plot.index]
    if(!tower){
      yield plot
      continue
    }
    if(drawn.has(plot.index))continue
    drawn.add(plot.index)
    const [,base]=tower
    const height=plot.base+plot.height-base
    yield {...plot,base,height,bottom:base-.21,coords:tile.b[plot.index].slice(2),stepped:false,outline:undefined}
  }
}

/** 对道路有干涉的楼层单独退让。未动到的台地、楼层和顶板仍使用原来的编号和标高。 */
export function* exteriorPlots(tile:GeoTile,underWater?:UnderWater){
  const updates=tile.streetSites?.plots
  if(!updates){
    yield* outsidePodiums(tile,underWater)
    return
  }
  const sections=new Map<number,number>()
  for(const plot of outsidePodiums(tile,underWater)){
    const revision=updates[plot.index]
    if(!revision){
      yield plot
      continue
    }
    const section=sections.get(plot.index)??0
    sections.set(plot.index,section+1)
    const parts=revision[section]
    if(parts===undefined){
      yield plot
      continue
    }
    for(const coords of parts){
      // 路堑产生的新立面也要封墙，不能沿用旧整圈外墙来判定可见边。
      yield {...plot,coords,stepped:true,outline:undefined}
    }
  }
}
