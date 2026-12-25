#!/usr/bin/env bun
/** 站外鸟瞰使用独立道路和地形。按实际生成的柱身矩阵和地形检查整段 3D 轨道。 */
import { strict as assert } from 'node:assert'
import { gunzipSync } from 'node:zlib'
import { Group,InstancedMesh,Matrix4,Vector3 } from 'three'
import { lines,fullTrip } from '../src/game/network.ts'
import { Train } from '../src/game/train.ts'
import { Track,surveyAt } from '../src/world/track.ts'
import { areaOf } from '../src/world/street-data.ts'
import { Materials,release } from '../src/world/primitives.ts'
import { terrainHeight } from '../src/world/street-projection.ts'
import { RoadSpace } from '../src/world/viaduct.ts'
import { overground,stationBridge,stationGap,stationMouths,stationViaduct,stationForLine,returnRows,type SurfaceSite } from '../src/world/overground.ts'
import {separateBeams} from '../src/world/paired-track'

const seen=new Set<number>()
const root=process.env.METRO_AREA_DIR??'public/api/places'
const report=[]
const problems:string[]=[]
let samples=0,piers=0,views=0,compared=0
let mouths=0,ends=0,slopes=0,skirtPoints=0
for(const line of lines){
  const driving=new Track(new Train('T01',fullTrip(line.id)))
  for(const [index,station] of line.stations.entries()){
    const place=areaOf(line,station).point
    seen.add(place)
    if(station.type==='tunnel')continue
    const source=await Bun.file(root+'/'+place+'.gz').bytes()
    const site=JSON.parse(gunzipSync(source).toString()) as SurfaceSite
    const {tiles,rail}=stationForLine(site,line.id)
    const label=line.id+' '+station.name
    assert(rail && rail.line===line.id && rail.station===index,label+' 鸟瞰缺少本线轨道')
    views++
    const center=surveyAt(line.id,index)
    const end=surveyAt(line.id,line.stations.length-1)
    for(let i=1;i<rail.rows.length;i++){
      const offset=(rail.rows[i-1][3]+rail.rows[i][3])*.5
      const at=center+offset
      if(at<0 || at>end)continue
      for(const back of [false,true]){
        const elevated=driving.environment(driving.distanceAt(at),back)==='elevated'
        if(elevated!==stationBridge(rail,offset,back))problems.push(label+' 驾驶和鸟瞰分界不同 '+at)
        compared++
      }
    }
    const rows=stationViaduct(rail,tiles)
    const adjacent=returnRows(rail,rows)
    const plans=stationMouths(rail,rows,adjacent)
    const containsBridge=rail.rows.some(row=>stationBridge(rail,row[3]))
    if(!containsBridge && !plans.length)continue
    mouths+=plans.length
    ends+=new Set(plans.map(plan=>plan.direction)).size
    let clearance=Infinity,grade=0,count=0,spans=0
    for(let i=1;i<rows.length;i++){
      const a=rows[i-1],b=rows[i]
      const dx=a[0]-b[0],dz=a[2]-b[2]
      const span=Math.hypot(dx,dz)
      const position=(a[3]+b[3])*.5
      const gap=stationGap(rail,position)
      grade=Math.max(grade,Math.abs(a[1]-b[1])/span)
      const first=stationBridge(rail,position)
      const back=stationBridge(rail,position,true)
      if(!first && !back)continue
      spans++
      if(first!==back || separateBeams(line.id,center+position)){
        for(const [reverse,axis] of [[false,rows],[true,adjacent]] as const){
          if(reverse?!back:!first)continue
          const p=axis[i-1],q=axis[i]
          const length=Math.hypot(p[0]-q[0],p[2]-q[2])
          grade=Math.max(grade,Math.abs(p[1]-q[1])/length)
          for(let j=0;j<=6;j++){
            const t=j/6
            for(const lateral of [-2.14,0,2.14]){
              const x=p[0]+t*(q[0]-p[0])+(p[2]-q[2])*lateral/length
              const z=p[2]+t*(q[2]-p[2])-(p[0]-q[0])*lateral/length
              clearance=Math.min(clearance,p[1]+(q[1]-p[1])*t-terrainHeight(tiles,x,z))
              samples++
            }
          }
        }
        continue
      }
      for(let j=0;j<=6;j++){
        const t=j/6
        const altitude=a[1]+(b[1]-a[1])*t
        for(const lateral of [-gap-2.14,-gap,-gap/2,0,2.14]){
          const x=a[0]-t*dx+dz*lateral/span
          const z=a[2]-t*dz-dx*lateral/span
          clearance=Math.min(clearance,altitude-terrainHeight(tiles,x,z))
          samples++
        }
      }
    }
    const minimum=line.kind==='tram'?5.4:6.95
    if(containsBridge && (clearance<minimum || grade>.05601 || !spans))problems.push(label+' 最小净高 '+clearance+' 最大坡度 '+grade)
    const space=RoadSpace.forStation(tiles)
    const materials=new Materials()
    materials.textures.set('李子坝外墙',materials.flat)
    materials.textures.set('station-asphalt',materials.flat)
    const group=new Group()
    overground(materials,rail,tiles,group)
    const openings=group.children.filter(child=>child.name==='站区隧道口')
    const paired=rail.adjacent?stationMouths(rail.adjacent,stationViaduct(rail.adjacent,tiles)):[]
    assert.equal(openings.reduce((n,g)=>n+g.userData.mouths,0),plans.length+paired.length,
      label+' 隧道口和实际轨道端点不符')
    let built=0
    const matrix=new Matrix4()
    const size=new Vector3()
    const point=new Vector3()
    group.traverse(mesh=>{
      if(mesh instanceof InstancedMesh && mesh.geometry.name==='站区洞顶护坡'){
        const vertices=mesh.geometry.getAttribute('position')
        assert(vertices.count%21===0 && vertices.count>42)
        for(let i=0;i<mesh.count;i++){
          mesh.getMatrixAt(i,matrix)
          built++
          for(let j=0;j<vertices.count;j++){
            point.fromBufferAttribute(vertices,j).applyMatrix4(matrix)
            assert(Number.isFinite(point.y) && !space.occupied(point.x,point.z,point.y,.1),label+' 洞顶护坡侵入道路')
            if(j%21!==0 && j%21!==20 && j<vertices.count-21)continue
            const level=terrainHeight(tiles,point.x,point.z)
            assert(level>point.y+.44,label+' 洞顶护坡边缘悬空')
            skirtPoints++
          }
        }
      }
      if(!(mesh instanceof InstancedMesh) || mesh.geometry!==materials.box)return
      for(let k=0;k<mesh.count;k++){
        mesh.getMatrixAt(k,matrix)
        size.setFromMatrixScale(matrix)
        if(Math.abs(size.x-2.41)>.01 || Math.abs(size.z-2.06)>.01)continue
        point.setFromMatrixPosition(matrix)
        if(space.occupied(point.x,point.z,point.y,1.66))problems.push(label+' 墩柱侵入道路')
        count++
      }
    })
    const planned:number[]=openings.flatMap(child=>child.userData.slopes)
    assert.equal(built,planned.filter(reach=>reach>0).length,label+' 洞顶覆土未实际生成')
    slopes+=built
    release(group)
    materials.dispose()
    if(!containsBridge)continue
    piers+=count
    report.push({name:label,spans,piers:count,clearance:+clearance.toFixed(2),slope:+grade.toFixed(4)})
  }
}
assert(report.some(r=>r.name==='cq2 李子坝'))
console.log(report.find(r=>r.name==='cq2 李子坝'))
assert.equal(seen.size,737)
assert.equal(views,238)
assert.equal(ends,33)
assert.equal(mouths,34)
console.log('站区洞门',JSON.stringify({ends,mouths,slopes,skirtPoints}))
console.log('四城地面及高架站区鸟瞰',views,'站次，核对',compared,'处轨道分界，含高架',report.length,'站次，',piers,'根墩柱，',samples,'个净高点')
assert.deepEqual(problems,[])
if(process.argv.includes('--report'))await Bun.write('docs/station-viaducts.json',JSON.stringify(report,null,2)+'\n')
