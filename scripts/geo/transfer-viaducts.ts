#!/usr/bin/env bun
/** 从各线独立的实测中心线恢复换乘站鸟瞰。默认核对，不直接改动正在使用的地块。 */
import {strict as assert} from 'node:assert'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {gunzipSync,gzipSync} from 'node:zlib'
import {byId,fullTrip} from '../../src/game/network'
import {Train} from '../../src/game/train'
import {areaOf} from '../../src/world/street-data'
import {Track,surveyAt} from '../../src/world/track'
import {stationBridge,stationViaduct,stationGap,returnRows,type SurfaceSite,type SurfaceRail} from '../../src/world/overground'
import {separateBeams,liujiaInnerGap,liujiaOuterGap} from '../../src/world/paired-track'
import {smooth} from '../../src/world/primitives'
import {buildingPlots} from '../../src/world/building-plots'
import {groundAt} from '../../src/world/street-projection'
import {withinOutline} from './chongqing/clearance'
import origins from './transfer-origins.json'

// UTM 坐标原点相减，X 向东、Z 向南。原点分别为 tracks.json 的首个测点与 station-refs.json 的 center。
type Origin={line:string;station:number;name:string;origin:number[]}
const root=process.env.METRO_DIR??'public/api'
const output=process.argv[2]
if(output){
  assert(![resolve(root),resolve('dist/api'),resolve('public/api')].includes(resolve(output)))
  mkdirSync(join(output,'places'),{recursive:true})
}

function project(point:number,source:Origin,site:SurfaceSite):SurfaceRail {
  const {line,station,name,origin}=source
  const route=byId[line]
  const stop=route.stations[station]
  assert.equal(stop.name,name)
  assert.equal(areaOf(route,stop).point,point)
  assert.notEqual(stop.type,'tunnel')
  const track=new Track(new Train('TR01',fullTrip(line)),true)
  const at=surveyAt(line,station)
  const end=surveyAt(line,route.stations.length-1)
  const rows:SurfaceRail['rows']=[]
  const cm=(n:number)=>Math.round(n*100)/100
  for(const direction of [-1,1]){
    for(let offset=direction>0?0:6;offset<=504;offset+=6){
      const distance=offset*direction
      const meter=at+distance
      if(meter< -84 || meter>end+84)break
      const d=track.distanceAt(meter)
      const endOfBores=track.environment(d)==='tunnel' && track.environment(d,true)==='tunnel'
      if(endOfBores && !(line==='cq18' && station===2 && distance===-372))break
      const f=track.frame(d)
      const x=cm(f.x+origin[0]),z=cm(f.z+origin[1])
      if(!Object.values(site.tiles).some(tile=>groundAt(tile,x,z)!==undefined))break
      const vertex:SurfaceRail['rows'][number]=[x,cm(f.y),z,distance]
      if(direction<0)rows.unshift(vertex)
      else rows.push(vertex)
    }
  }
  assert(rows[0][3]<=-66 && rows.at(-1)![3]>=66,name+' 站区轨道长度不足')
  const rail:SurfaceRail={line,station,rows,fitTerrain:true}
  if(point===617){
    const main=site.rail!
    assert(main.line==='cq6' && main.station===3)
    const [x,,z]=main.rows.find(row=>row[3]===0)!
    const straight=new Track(new Train('TR02',fullTrip('cq6')),true)
    const center=straight.frame(straight.distanceAt(surveyAt('cq6',3)))
    center.x=x
    center.z=z
    if(line==='cq6'){
      // 保留原站房位置，仅更换四股道共同的水平轨顶及两端纵坡。
      rail.rows=main.rows.map(([xx,,zz,s])=>[xx,cm(track.frame(track.distanceAt(at+s)).y),zz,s])
      delete rail.fitTerrain
    }else{
      // 两套测绘轨迹在站内相差约两米。支线用共用站房的断面，站外平滑接回原轴线。
      for(const row of rail.rows){
        const q=center.local(-(liujiaOuterGap+liujiaInnerGap)*.5,0,row[3])
        const t=smooth((172-Math.abs(row[3]))/96)
        row[0]=cm(row[0]+(q.x-row[0])*t)
        row[2]=cm(row[2]+(q.z-row[2])*t)
      }
    }
  }
  if(point===690 || point===739){
    // 两座站已有经整平的轴线。保留原始厘米坐标，只延长金鳌山返程洞口处的范围。
    const original=site.rail!
    assert(original.line===line && original.station===station && !original.fitTerrain)
    if(point===690 && original.rows[0][3]===-306){
      const extra=rows.filter(row=>row[3]<-306)
      assert.equal(extra.length,11)
      rail.rows=[...extra,...original.rows]
    }else rail.rows=original.rows
    delete rail.fitTerrain
  }
  const grade=stationViaduct(rail,site.tiles)
  const adjacent=returnRows(rail,grade)
  const half=(track.trainLength+21)*.5
  const strips=grade.slice(1).flatMap(([xx,yy,zz,dist],i)=>{
    const [x,y,z]=grade[i]
    const offset=Math.abs(dist-3)
    const gap=stationGap(rail,dist-3)
    const yaw=Math.atan2(x-xx,z-zz)
    const width=offset<half+6?Math.max(11.8,gap*.5+3.94):gap*.5+3.9
    if(separateBeams(line,at+dist-3) && offset>=half+6){
      return [grade,adjacent].map(axis=>({
        x:(axis[i][0]+axis[i+1][0])*.5,z:(axis[i][2]+axis[i+1][2])*.5,
        radius:Math.hypot(3.9,3.8),low:Math.min(y,yy)-2.5,high:Math.max(y,yy)+7.3,
      }))
    }
    const cx=(x+xx)*.5-gap*.5*Math.cos(yaw)
    const cz=(z+zz)*.5+gap*.5*Math.sin(yaw)
    return [{x:cx,z:cz,radius:Math.hypot(width,3.2),low:Math.min(y,yy)-2.5,high:Math.max(y,yy)+7.3}]
  })
  // 旧轮廓和树影索引保留在原地块中。仅切换到与其相交的线路时才避让。
  const avoid:NonNullable<SurfaceRail['avoid']>={}
  for(const [key,tile] of Object.entries(site.tiles)){
    const buildings=new Set<number>(),street:number[]=[],grove:number[]=[]
    for(const plot of buildingPlots(tile)){
      if(strips.some(p=>plot.base+plot.height>p.low && plot.bottom<p.high &&
         withinOutline(p.x,p.z,plot.coords,p.radius)))buildings.add(plot.index)
    }
    const intersects=(x:number,y:number,z:number,h:number)=>strips.some(p=>
      y+h>p.low && y<p.high && Math.hypot(x-p.x,z-p.z)<p.radius+h*.65)
    for(const [i,[x,y,z,h]] of tile.t.entries())if(intersects(x,y,z,h))street.push(i)
    const sparse=tile.grove??[]
    for(let i=0;i<sparse.length;i+=4){
      if(intersects(sparse[i]*.1,sparse[i+1]*.1,sparse[i+2]*.1,sparse[i+3]*.1))grove.push(i/4)
    }
    if(buildings.size || street.length || grove.length)avoid[key]={buildings:[...buildings],street,grove}
  }
  if(Object.keys(avoid).length)rail.avoid=avoid
  // 站厅的楼梯和支柱已按下层道路避让。仅在复原的轨道保持原位时复用同一股道的站厅。
  const previous=[site.rail,...(site.connections??[])].find(other=>other?.line===line && other.station===station)
  if(previous?.streetHall){
    assert.deepEqual(rail.rows,previous.rows,name+' 的站厅轴线已改变，需要按新轨道重新计算站厅和路面净空')
    rail.streetHall=previous.streetHall
  }
  return rail
}

let count=0,elevated=0
const dividedStations:Record<string,Origin[]>={
  617:[{line:'cq6',station:3,name:'刘家坪',origin:[-1165.51,4135.61]},...origins['617']],
  690:[{line:'cq18',station:2,name:'金鳌山',origin:[-2284.53,2377.74]}],
  739:[{line:'cqbt',station:1,name:'璧城',origin:[1093.99,1343.79]}],
}
for(const [point,offsets] of Object.entries({...origins,...dividedStations})){
  const file=point+'.gz'
  const raw=gunzipSync(readFileSync(join(root,'places',file)))
  const site=JSON.parse(raw.toString()) as SurfaceSite
  const others:SurfaceRail[]=[]
  for(const source of offsets){
    const rail=project(Number(point),source,site)
    if(!site.rail || site.rail.line===rail.line)site.rail=rail
    else others.push(rail)
    const bridge=stationBridge(rail,0)
    if(bridge)elevated++
    count++
    console.log(rail.line,source.name,bridge?'高架':'地面',rail.rows[0][3],rail.rows.at(-1)![3])
  }
  if(others.length)site.connections=others
  if(output){
    writeFileSync(join(output,'places',file),gzipSync(JSON.stringify(site),{level:6}),{flag:'wx'})
  }else{
    assert.deepEqual(site,JSON.parse(raw.toString()),point+' 站区的补充线路与测绘轴线不符')
  }
}
assert.deepEqual([count,elevated],[17,13])
console.log('换乘站、地面站及分幅站区共复查',count,'个站次，其中',elevated,'个高架站次')
