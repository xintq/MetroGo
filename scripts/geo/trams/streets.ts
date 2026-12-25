#!/usr/bin/env bun
/** 只挑朝向电车道的现有外墙，依据真实地基和坡度放置首层入口。 */
import { strict as assert } from 'node:assert'
import { rename } from 'node:fs/promises'
import { resolve } from 'node:path'
import { gzipSync,gunzipSync } from 'node:zlib'
import { ShapeUtils,Vector2 } from 'three'
import { Track } from '../../../src/world/track.ts'
import { Train } from '../../../src/game/train.ts'
import { fullTrip } from '../../../src/game/network.ts'
import { groundAt,type GeoTile } from '../../../src/world/street-projection.ts'
import { buildingPlots } from '../../../src/world/building-plots.ts'
import frontages from './frontages.json' with {type:'json'}

type Frontage=NonNullable<GeoTile['frontages']>[number]
type Shop=[number,number,number,string]
const round=(n:number)=>Math.round(n*100)/100
const cell=(x:number,z:number)=>Math.floor(x/65)+','+Math.floor(z/65)
for(const id of ['dl201','dl202'] as const){
  const sceneRoot=process.env.METRO_SCENES_IN??resolve(import.meta.dir,'../../../public/api/scenes')
  const filename=resolve(sceneRoot,id+'.gz')
  const scene=JSON.parse(gunzipSync(await Bun.file(filename).bytes()).toString()) as {tiles:Record<string,GeoTile>}
  const track=new Track(new Train('T01',fullTrip(id)))
  const sites=new Map<string,Shop>()
  for(const entry of frontages[id] as Shop[]){
    const [,x,z,category]=entry
    sites.set(`${Math.round(x/6)}:${Math.round(z/6)}:${category}`,entry)
  }
  const axes=new Map<string,Vector2[]>()
  for(let at=0;at<track.length;at+=5){
    const d=at-track.trainLength*.5
    if(track.environment(d)==='elevated')continue
    const f=track.frame(d).local(-track.gap(d)*.5,0)
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
      const key=cell(f.x+65*i,f.z+65*j)
      let values=axes.get(key)
      if(!values)axes.set(key,values=[])
      values.push(new Vector2(f.x,f.z))
    }
  }
  const fronts:Frontage[]=[]
  for(const tile of Object.values(scene.tiles)){
    delete tile.frontages
    for(const plot of buildingPlots(tile)){
      if(plot.height<4.2 || tile.towerBases?.[plot.index])continue
      const points:Vector2[]=[]
      for(let i=0;i<plot.coords.length;i+=2)points.push(new Vector2(plot.coords[i],plot.coords[i+1]))
      if(!ShapeUtils.isClockWise(points))points.reverse()
      for(const [i,p] of points.entries()){
        const q=points[(i+1)%points.length]
        const width=p.distanceTo(q)
        if(width<4.6)continue
        const n=Math.min(4,Math.max(1,Math.floor(width/9.3)))
        const axis=q.clone().sub(p).normalize()
        const normal=new Vector2(-axis.y,axis.x)
        for(let j=0;j<n;j++){
          const mid=p.clone().lerp(q,(j+.5)/n)
          const line=axes.get(cell(mid.x,mid.y))
          if(!line?.length)continue
          let close=Infinity
          let facing=0
          for(const node of line){
            const r=mid.distanceTo(node)
            if(r>=close)continue
            close=r
            facing=(normal.x*(node.x-mid.x)+normal.y*(node.y-mid.y))/r
          }
          if(close>56 || close<15.9 || facing<.57)continue
          // 靠轨道的一层常在沿坡地基低侧。以墙脚局部地面为准，较陡的坡只放窄门。
          let length=Math.min(8.82,width/n-.61)
          let high=0,low=0
          while(length>=3.3){
            const levels=[-.5,-.25,0,.25,.5].map(u=>groundAt(tile,mid.x+u*length*axis.x,mid.y+u*length*axis.y))
            if(levels.every(y=>y!==undefined)){
              high=Math.max(...levels as number[])
              low=Math.min(...levels as number[])
              if(high-low<.63 && low>=plot.bottom-.04 && high<=plot.base+.04)break
            }
            length*=.68
          }
          if(length<3.3 || plot.base-high>6.6 || plot.base+plot.height-high<3.8)continue
          const entry:Frontage=[round(mid.x),round(high),round(mid.y),Math.atan2(normal.x,normal.y),round(length),'']
          fronts.push(entry)
          ;(tile.frontages??=[]).push(entry)
        }
      }
    }
  }
  let matched=0
  for(const [,sx,sz,kind] of sites.values()){
    let best:Frontage|undefined,near=24
    for(const front of fronts){
      if(front[5])continue
      const r=Math.hypot(sx-front[0],sz-front[2])
      if(r<near){best=front;near=r}
    }
    if(best){best[5]=kind;matched++}
  }
  assert.ok(fronts.length>75 && matched>0,id+' 需核对沿街地基及门面朝向')
  console.log(id,fronts.length,'个现有外墙入口位置，公开业态记录',frontages[id].length,'条，去重',sites.size,'处，近邻匹配',matched)
  if(process.argv.includes('--write')){
    const target=filename+'.building'
    await Bun.write(target,gzipSync(JSON.stringify(scene),{level:6}))
    await rename(target,filename)
  }
}
