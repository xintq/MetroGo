import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {fullTrip} from '../../src/game/network'
import {Train} from '../../src/game/train'
import {Track} from '../../src/world/track'
import {edgeAt,type Road} from '../../src/world/roads'
import {roadPose} from '../../src/world/road-flow'
import {avenueSection} from '../../src/world/tram-avenue'
import {buildingPlots} from '../../src/world/building-plots'
import {NO_ROAD_PIER,RAISED_DECK} from '../../src/world/viaduct'
import type {GeoTile} from '../../src/world/street-projection'
import {riverBanks} from '../../src/world/river-city'
import {SpatialGrid,Terrain,withinOutline} from './chongqing/clearance'

export interface CrossingScene {
  tiles:Record<string,GeoTile>
  roads:Road[]
}

export function crossingScene(id:string){
  const root=process.env.METRO_DIR??'public/api'
  const read=(folder:string)=>JSON.parse(gunzipSync(readFileSync(join(root,folder,id+'.gz'))).toString())
  const scene=read('scenes') as CrossingScene
  if(id.startsWith('cq')){
    const parks=read('parks')
    for(const [key,tile] of Object.entries(scene.tiles))Object.assign(tile,parks[key])
  }
  return scene
}

interface Volume {
  kind:'轨道'|'站台'|'电车街'|'公路'|'公路柱'|'建筑'|'树木'|'铁路桥'
  bottom:number
  top:number
  radius:number
  outline:number[]
  road?:number
}

/** 在交点周围建局部空间索引。柱身看全高，梁体只和处于同一高度的建筑及桥路碰撞。 */
export class CrossingSpace {
  readonly ground:Terrain
  readonly water:ReturnType<typeof riverBanks>
  readonly blocks=new SpatialGrid<Volume>(20)
  readonly primary:Track
  readonly reverse:Track
  constructor(id:string,scene:CrossingScene,locations:number[],extent=280){
    const {tiles,roads}=scene
    const trip=fullTrip(id)
    this.primary=new Track(new Train('T01',trip))
    this.reverse=new Track(new Train('T02',{...trip,from:trip.to,to:trip.from}))
    this.ground=new Terrain(tiles)
    this.water=riverBanks(this.primary.rivers)
    const area=new SpatialGrid<number>(72)
    for(const at of locations){
      const f=this.primary.frame(this.primary.distanceAt(at))
      area.insert(at,f.x,f.z,f.x,f.z,extent+20)
    }
    const near=(x:number,z:number)=>!!area.at(x,z)
    const tram=this.primary.line.kind==='tram'
    for(const track of [this.primary,this.reverse]){
      for(let d=-165;d<=track.length+165;d++){
        const f=track.frame(d)
        if(!near(f.x,f.z) || track.environment(d)==='tunnel')continue
        const gap=track.gap(d)
        const divided=track.divided(d)
        const mid=divided?f:f.local(-gap*.5,0)
        const side=track.platform(d,6)?.right?8.3:tram?3.9:3.26
        this.add({kind:'轨道',bottom:mid.y-3,top:mid.y+6.84,radius:divided?side:side+gap*.5,outline:[mid.x,mid.z]})
        if(divided && track.platform(d,6)){
          const island=f.local(-7.81,0)
          this.add({kind:'站台',bottom:f.y-1.28,top:f.y+6.84,radius:7.25,outline:[island.x,island.z]})
        }
        if(tram){
          const p=avenueSection(track,d)
          this.add({kind:'电车街',bottom:p.y-2.85,top:p.y+4.6,radius:p.half+3.46,outline:[p.x,p.z]})
        }
      }
    }
    for(const [index,road] of roads.entries()){
      if(road.retired)continue
      for(const [at,foot] of road.waterBridge?.supports??[]){
        const q=roadPose(road,at,0)
        this.add({kind:'公路柱',road:index,bottom:foot,top:q.y-.92,radius:3.58,outline:[q.x,q.z]})
      }
      const p=road.points
      for(let i=1;i<p.length/5;i++){
        if(!near(p[i*5]*.01,p[i*5+2]*.01))continue
        const a=edgeAt(road,i-1),b=edgeAt(road,i)
        const flags=p[i*5+4]
        const raised=road.bridge || ((flags|p[i*5-1])&RAISED_DECK)
        const half=Math.max(a.half,b.half)
        // 最高公交车车顶 3.507 米，加斜坡俯仰、悬挂和 0.4 米余量。
        this.add({kind:'公路',road:index,bottom:Math.min(a.y,b.y)-(raised?1.06:1.93),top:Math.max(a.y,b.y)+4.12,
          radius:half+.37,outline:[a.x,a.z,b.x,b.z]})
        if(raised && !(flags&NO_ROAD_PIER) && Math.floor(a.distance/26)!==Math.floor(b.distance/26)){
          this.add({kind:'公路柱',road:index,bottom:-Infinity,top:b.y,radius:.73,outline:[b.x,b.z]})
        }
      }
    }
    const tree=(x:number,y:number,z:number,h:number)=>{
      if(!near(x,z) || h<2.1)return
      this.add({kind:'树木',bottom:y-.18,top:y+h,radius:h*.52,outline:[x,z]})
    }
    const woodland=process.env.METRO_DIR??'public/api'
    for(const tile of Object.values(tiles)){
      for(const plot of buildingPlots(tile)){
        if(!near(plot.coords[0],plot.coords[1]))continue
        this.add({kind:'建筑',bottom:plot.bottom,top:plot.base+plot.height+.52,radius:.48,outline:plot.coords})
      }
      const skip=tile.cnExclude
      for(const [i,[x,y,z,h]] of tile.t.entries())if(!skip?.street?.includes(i))tree(x,y,z,h)
      const sparse=tile.grove??[]
      for(let i=0;i<sparse.length;i+=4){
        if(!skip?.grove?.includes(i/4))tree(sparse[i]*.1,sparse[i+1]*.1,sparse[i+2]*.1,sparse[i+3]*.1)
      }
      for(const [x,y,z,h] of tile.cnPlants??[])tree(x*.1,y*.01,z*.1,h*.01)
      if(!tile.forest)continue
      const {c}=tile
      const bytes=gunzipSync(readFileSync(join(woodland,'woodland',tile.forest+'.gz')))
      const data=new Uint16Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/2)
      const excluded=new Set(skip?.forest)
      for(let i=0;i<data.length;i+=4){
        if(excluded.has(i/4))continue
        const u=data[i]/65535,v=data[i+1]/65535
        const x=c[0]+u*(c[2]-c[0])+v*(c[4]-c[0])
        const z=c[1]+u*(c[3]-c[1])+v*(c[5]-c[1])
        tree(x,data[i+2]*.1,z,(data[i+3]>>2)*.01)
      }
    }
  }

  add(item:Volume){
    let x=Infinity,z=Infinity,xx=-Infinity,zz=-Infinity
    for(let i=0;i<item.outline.length;i+=2){
      x=Math.min(x,item.outline[i])
      xx=Math.max(xx,item.outline[i])
      z=Math.min(z,item.outline[i+1])
      zz=Math.max(zz,item.outline[i+1])
    }
    this.blocks.insert(item,x,z,xx,zz,item.radius+12)
  }

  obstacles(x:number,z:number,radius:number,low:number,high:number,ignoreRoad?:number){
    const result=new Set<Volume['kind']>()
    for(const item of this.blocks.at(x,z)??[]){
      if(ignoreRoad!==undefined && item.road===ignoreRoad)continue
      if(item.top<low || item.bottom>high)continue
      if(withinOutline(x,z,item.outline,radius+item.radius))result.add(item.kind)
    }
    return result
  }
}
