import {surveyAt,type Track} from '../../../src/world/track'
import {SpatialGrid,type Site} from '../chongqing/clearance'

/** 在复核区外保留短过渡带，让楼基边缘和跨区块的路缘仍能贴地。 */
export function stationVicinity(track:Track,outer=false){
  const sections=new SpatialGrid<Site>(80)
  const radius=outer?510:227
  const line=track.line
  for(const [index,s] of line.stations.entries()){
    if(s.type==='tunnel')continue
    const center=track.distanceAt(surveyAt(line.id,index))
    if(outer){
      const p=track.frame(center)
      sections.insert(p,p.x,p.z,p.x,p.z,radius)
      continue
    }
    for(let d=center-510;d<=center+510;d+=60){
      if(track.environment(d)==='tunnel')continue
      const p=track.frame(d)
      sections.insert(p,p.x,p.z,p.x,p.z,227)
    }
  }
  return ({x,z}:Site)=>sections.at(x,z)?.some(p=>(p.x-x)**2+(p.z-z)**2<radius**2)??false
}
