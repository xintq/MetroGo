import {describe,expect,test} from 'bun:test'
import {gunzipSync} from 'node:zlib'
import {join} from 'node:path'
import {DoubleSide,Group,InstancedMesh,Mesh,MeshBasicMaterial,Raycaster,Vector3} from 'three'
import {fullTrip} from '../src/game/network.ts'
import {Train} from '../src/game/train.ts'
import {Track,TRACK_GAP} from '../src/world/track.ts'
import {Batch,Materials,release} from '../src/world/primitives.ts'
import {liziba} from '../src/world/monorail.ts'
import {RoadSpace,pierPosition} from '../src/world/viaduct.ts'
import {BLOCK,buildRightOfWay,buildPiers,disposeRightOfWay} from '../src/world/infrastructure.ts'
import {riverBanks} from '../src/world/river-city.ts'
import {Pavement,buildPlazaStreets,buildStreets,edgeAt,type Road} from '../src/world/roads.ts'
import {buildingFootprints,buildingPlots} from '../src/world/building-plots.ts'
import {Traffic} from '../src/world/traffic.ts'
import {throughLanes} from '../src/world/road-flow.ts'
import {vehicleMetrics,vehicleShape,type VehicleKind} from '../src/world/vehicles.ts'
import {terrainHeight,type GeoTile} from '../src/world/street-projection.ts'
import {stationLevels} from '../src/world/station-roads.ts'
import {areaOf} from '../src/world/street-data.ts'

function monorail(reverse:boolean){
  const trip=fullTrip('cq2')
  if(reverse)[trip.to,trip.from]=[trip.from,trip.to]
  return new Track(new Train('CQ0201',trip))
}

async function lizibaScene(){
  const binary=await Bun.file(new URL('../public/api/scenes/cq2.gz',import.meta.url)).bytes()
  return JSON.parse(gunzipSync(binary).toString()) as {roads:Road[],tiles:Record<string,GeoTile>}
}

describe('李子坝站楼和沿江道路',()=>{
  test('河岸按外环和江心岛留出水面，保留路堤和高岸上的植被',()=>{
    const flooded=riverBanks([[169.23,[
      [-25,-40,35,-40,35,55,-25,55],
      [-5,-4,9,-4,9,13,-5,13],
    ]]])
    expect(flooded(-14,166,-35)).toBe(true)
    expect(flooded(0,169,32)).toBe(true)
    expect(flooded(-14,170,-35)).toBe(false)
    expect(flooded(2,168,0)).toBe(false)
    expect(flooded(36,168,20)).toBe(false)
    expect(riverBanks(monorail(false).rivers)(-3118,168,-814)).toBe(true)
  })

  test('嘉陵江里误识别的低层楼体和投影一同移除，保留岛上、岸边和抬高的建筑',async()=>{
    const {tiles}=await lizibaScene()
    const tile=tiles['26081-13565']
    const bank=riverBanks(monorail(false).rivers)
    const original=[...buildingPlots(tile)]
    const target=original.find(p=>p.coords[0]===-3212.2 && p.coords[1]===-700.6)!
    expect(target.height).toBe(3.2)
    const retained=original.filter(p=>p.index!==target.index).map(p=>p.index)
    expect([...buildingPlots(tile,bank)].map(p=>p.index)).toEqual(retained)
    expect([...buildingFootprints(tile,bank)].some(([i])=>i===target.index)).toBe(false)
    expect([...buildingPlots(tile)]).toHaveLength(original.length)

    const water=riverBanks([[10,[[0,0,50,0,50,50,0,50],[21,21,29,21,29,29,21,29]]]])
    // 替换了楼栋数组，源地图中按楼号存储的水面遮罩和分栋同时失效。
    const plots={...tile,waterPlots:undefined,surveyed:undefined,terraces:undefined,footings:[900,900,900,900,900,900,900,1190,900,900],b:[
      [9,3,1,1,6,1,6,6,1,6],
      [9,3,20,20,30,20,30,30,20,30],
      [9,3,48,1,52,1,52,5,48,5],
      [9,3,11,1,16,1,16,6,11,6],
      [9,12,1,11,6,11,6,16,1,16],
    ]}
    expect([...buildingPlots(plots,water)].map(p=>p.index)).toEqual([1,2,3,4])
    // 新地图按完整轮廓离线判水。即使误识别的是高层楼体，也和它的投影一起移除。
    const mapped={...plots,waterPlots:[0,4]}
    expect([...buildingPlots(mapped,water)].map(p=>p.index)).toEqual([1,2,3])
    expect([...buildingFootprints(mapped,water)].map(([i])=>i)).toEqual([1,2,3])
    expect([...buildingPlots(mapped)]).toHaveLength(5)
  })

  test('李子坝正街接上清寺路，两处变宽的匝道从窄侧和桥底看均封闭',async()=>{
    const {tiles,roads}=await lizibaScene()
    const tile=tiles['26081-13565']
    const ways=tile.ways!.filter(([id])=>['上清寺路','李子坝正街'].includes(roads[id].name))
    const m=new Materials(),group=new Group()
    m.textures.set('asphalt',m.flat)
    buildStreets(group,m,{...tile,ways},roads,true,false)
    group.updateMatrixWorld()
    const concrete=m.textures.get('concrete-kerb')
    const sides=group.children.filter(obj=>obj instanceof Mesh && obj.material===concrete)
    expect(sides).toHaveLength(1)
    let joints=0
    for(const [id] of ways){
      const road=roads[id]
      if(road.name!=='上清寺路' || road.width<7)continue
      for(const end of [0,road.points.length/5-1]){
        const edge=edgeAt(road,end)
        if(Math.hypot(edge.x+3184,edge.z+360)>5)continue
        joints++
        const center=new Vector3(edge.x,edge.y,edge.z)
        const across=new Vector3(edge.rightX,0,edge.rightZ)
        const inward=new Vector3(edge.rightZ,0,-edge.rightX).multiplyScalar(end===0?1:-1)
        for(const offset of [-3.6,-2.8,-2.3,2.3,2.8,3.6]){
          for(const drop of [.06,.43,.84]){
            const start=center.clone().addScaledVector(across,offset).addScaledVector(inward,-.28)
            start.y-=drop
            const ray=new Raycaster(start,inward,0,.32)
            expect(ray.intersectObjects(sides)[0]?.distance).toBeCloseTo(.28,3)
          }
        }
        const below=center.clone().addScaledVector(inward,1.5)
        below.y-=4
        const vertical=new Raycaster(below,new Vector3(0,1,0),0,3.9)
        expect(vertical.intersectObjects(sides).length).toBeGreaterThan(0)
      }
    }
    expect(joints).toBe(2)
    for(const obj of group.children)if(obj instanceof Mesh && !(obj instanceof InstancedMesh))obj.geometry.dispose()
    release(group)
    m.dispose()
  })

  test('重庆高架变道段渐变展宽，滨江路双车道贯穿桥头和两座短隧道',async()=>{
    let pairs=0,liziba=0,continuous=0
    for(const id of ['cq2','cq3','cq10','cq15','cqloop']){
      const binary=await Bun.file(join(process.env.METRO_DIR??'public/api','scenes',id+'.gz')).bytes()
      const {roads}=JSON.parse(gunzipSync(binary).toString()) as {roads:Road[]}
      const through=throughLanes(roads)
      const next=new Map<Road,Road>()
      for(const first of roads){
        if(!first.through)continue
        let current=first
        for(const n of first.through){
          next.set(current,roads[n])
          expect(through.get(n)?.road.name).toBe('嘉陵江滨江路')
          current=roads[n]
        }
      }
      expect(next.size).toBe(['cq2','cq3','cq10'].includes(id)?9:0)
      const joins=new Map<string,Road[]>()
      for(const road of roads){
        if(!road.transitions)continue
        for(const i of [0,road.points.length/5-1]){
          const shared=road.transitions[i]
          if(!shared)continue
          const edge=edgeAt(road,i)
          const key=[edge.x,edge.y,edge.z,edge.half,edge.rightX,edge.rightZ].join(',')
          if(!joins.has(key))joins.set(key,[])
          joins.get(key)!.push(road)
          expect(edge.junction).toBe(0)
          if(road.lanes!==1)continue
          expect(edge.half).toBeGreaterThan(road.width*.5)
          const direction=i===0?1:-1
          let previous=edge
          for(let j=i+direction;j>=0 && j<road.points.length/5;j+=direction){
            const point=edgeAt(road,j)
            const length=Math.abs(point.distance-previous.distance)
            expect(previous.half-point.half).toBeGreaterThanOrEqual(0)
            expect(previous.half-point.half).toBeLessThan(length*.16)
            if(!road.transitions[j])break
            expect(point.junction).toBe(0)
            previous=point
          }
        }
      }
      for(const ends of joins.values()){
        if(ends.length===2 && (next.get(ends[0])===ends[1] || next.get(ends[1])===ends[0])){
          expect(ends.map(r=>r.lanes)).toEqual([2,2])
          expect(ends.map(r=>r.width)).toEqual([7.2,7.2])
          expect(ends.every(r=>r.one && r.name==='嘉陵江滨江路')).toBe(true)
          continuous++
          continue
        }
        expect(ends.map(r=>r.lanes).sort()).toEqual([1,2])
        pairs++
        if(id==='cq2' && ends.some(r=>r.name==='李子坝正街'))liziba++
      }
    }
    expect(pairs).toBeGreaterThanOrEqual(9)
    expect(liziba).toBe(2)
    expect(continuous).toBe(27)
  })

  test('李子坝站外鸟瞰中，五条沿江车道通过原先的 547 米裁切边缘',async()=>{
    const {line}=monorail(false)
    const area=areaOf(line,line.stations.find(s=>s.name==='李子坝')!)
    const binary=await Bun.file(new URL('../public/api/places/'+area.point+'.gz',import.meta.url)).bytes()
    const {tiles}=JSON.parse(gunzipSync(binary).toString()) as {tiles:Record<string,GeoTile>}
    const layers=stationLevels(tiles)
    const roads=Object.entries(tiles).flatMap(([key,tile])=>tile.r.map((row,i)=>({
      row,level:layers[0].owner!.get(key)![i],
    })))
    const m=new Materials(),group=new Group()
    m.textures.set('station-asphalt',new MeshBasicMaterial({side:DoubleSide}))
    buildPlazaStreets(group,m,tiles,false)
    group.updateMatrixWorld()
    // OSM 标明其中四处在桥上。只向目标层发射短射线，不能拿下层路面补上层的缺口。
    const joints=[
      [289.47,-468.4,482911016],[241.14,-490.8,482912569],[253.77,-479.86,177942748],
      [299.95,-462.88,0],[246.88,-486.06,177942749],
    ]
    for(const [x,z,way] of joints){
      const incoming=roads.find(({row})=>row[4]===x && row[6]===z)!
      const outgoing=roads.find(({row})=>row[1]===x && row[3]===z)!
      expect(incoming.row[0]).toBe(outgoing.row[0])
      expect(incoming.row[5]).toBe(outgoing.row[2])
      expect(incoming.row[7]).toBe(outgoing.row[7])
      expect(incoming.level).toBe(outgoing.level)
      const layer=layers[incoming.level]
      if(way)expect(layer.plan!.sources).toContain(way)
      else expect(layer.index).toBe(0)
      const pavement=group.getObjectsByProperty('name','沿线实景路网')
        .filter(mesh=>mesh.userData.stationLevel===layer.index)
      expect(pavement.length).toBeGreaterThan(0)
      for(const [,a,,b,c,,d] of [incoming.row,outgoing.row]){
        for(let i=0;i<=12;i++){
          const u=a+(c-a)*i/12,v=b+(d-b)*i/12
          const base=terrainHeight(layer.tiles,u,v)
          const ray=new Raycaster(new Vector3(u,base+1,v),new Vector3(0,-1,0),0,1)
          const top=ray.intersectObjects(pavement,false)[0]?.point.y
          expect(top).toBeCloseTo(base+.12,3)
          expect(top).toBeGreaterThan(terrainHeight(tiles,u,v)+(way?3:.06))
        }
      }
    }
    for(const mesh of group.children)if(mesh instanceof Mesh)mesh.geometry.dispose()
    release(group)
    m.dispose()
  })

  test('高架公路的桥底与左右路缘在弯道及纵坡上准确闭合',()=>{
    const a={x:2,y:31,z:62,rightX:1,rightZ:0,distance:0,junction:0,half:2.27}
    const b={x:3,y:31.6,z:68,rightX:.96,rightZ:-.28,distance:6,junction:0,half:3.55}
    for(const kerb of [.15,.28]){
      const pavement=new Pavement()
      pavement.deck(a,b,kerb,.9)
      for(const sign of [-1,1]){
        const index=pavement.kerb.length
        pavement.strip(a,b,sign*a.half,sign*kerb,.12,-.9,.47,-.9,sign*b.half)
        const start=sign===1?6:0
        expect(pavement.kerb.slice(index+12,index+18)).toEqual(pavement.kerb.slice(start,start+6))
      }
      expect(pavement.kerb.length).toBe(pavement.shade.length)
      expect(pavement.walls.every(n=>n>=0 && n<pavement.kerb.length/3)).toBe(true)
    }
  })

  test('往返使用同一对走行梁，站楼不随行车方向横移',()=>{
    const a=monorail(false),b=monorail(true)
    const forward=a.coveredStation!,back=b.coveredStation!
    const distance=(u:typeof forward.center,v:typeof forward.center)=>Math.hypot(u.x-v.x,u.y-v.y,u.z-v.z)
    expect(distance(forward.center,back.center)).toBeLessThan(.03)
    for(let i=-950;i<790;i+=5){
      const leading=a.frame(forward.distance+i)
      const other=b.frame(back.distance-i,true)
      expect(distance(leading,other)).toBeLessThan(.01)
      expect(distance(a.frame(forward.distance+i,true),b.frame(back.distance-i))).toBeLessThan(.01)
    }
  })

  test('站楼两端下沿避开两根单轨梁、稳定轮及车身',()=>{
    const m=new Materials()
    m.textures.set('李子坝外墙',m.flat)
    const model=new Batch(m)
    liziba(model,-TRACK_GAP*.5,0)
    const group=model.finish(new Group())
    group.updateMatrixWorld()
    for(const middle of [-TRACK_GAP,0]){
      for(const y of [-1.47,-1.06,-.73,-.215,.13,1.3,2.52,3.8,4.14]){
        for(const lateral of [-1.45,-.72,0,.72,1.45]){
          const ray=new Raycaster(new Vector3(middle+lateral,y,-32),new Vector3(0,0,1),0,64)
          expect(ray.intersectObject(group,true)).toHaveLength(0)
        }
      }
    }
    release(group)
    m.dispose()
  })

  test('从李子坝正街向上检查两向实际桥底、横梁和信号机托架，留足公交车通行高度',async()=>{
    const {roads,tiles}=await lizibaScene()
    const space=new RoadSpace(roads,tiles)
    const forward=monorail(false)
    const origin=forward.frame(4622)
    const delta=forward.coveredStation!.distance-4622
    const m=new Materials()
    m.textures.set('signal',m.flat)
    m.textures.set('halo',m.flat)
    const bus=vehicleShape('bus',m)
    bus.computeBoundingBox()
    const roof=bus.boundingBox!.max.y+.023
    const pavement=new Pavement()
    for(const road of roads){
      if(road.name!=='李子坝正街')continue
      for(let i=0;i<road.points.length/5;i++)pavement.append(edgeAt(road,i),road.lanes,road.rank,!i)
    }
    const ray=new Raycaster(new Vector3(),new Vector3(0,1,0),0,23)
    const [a,b,c]=[new Vector3(),new Vector3(),new Vector3()]
    for(const reverse of [false,true]){
      const track=reverse?monorail(true):forward
      const at=reverse?track.coveredStation!.distance+delta:4622
      const group=new Group()
      for(let i=Math.floor((at-72)/BLOCK);i<=Math.floor((at+72)/BLOCK);i++){
        const block=buildRightOfWay(m,track,i*BLOCK,true,false)
        buildPiers(block,m,track,i*BLOCK,space)
        group.add(block)
      }
      group.updateMatrixWorld()
      let minimum=Infinity,below=0
      // 直接使用游戏路面的三角形，覆盖车道边缘和斜交处。最长采样间距为 0.5 米。
      for(let i=0;i<pavement.indices.length;i+=3){
        a.fromArray(pavement.xyz,3*pavement.indices[i])
        b.fromArray(pavement.xyz,3*pavement.indices[i+1])
        c.fromArray(pavement.xyz,3*pavement.indices[i+2])
        if(Math.hypot(a.x-origin.x,a.z-origin.z)>54)continue
        const steps=Math.ceil(2*Math.max(a.distanceTo(b),a.distanceTo(c),b.distanceTo(c)))
        for(let u=0;u<=steps;u++)for(let v=0;v<=steps-u;v++){
          ray.ray.origin.copy(a).multiplyScalar(1-(u+v)/steps).addScaledVector(b,u/steps).addScaledVector(c,v/steps)
          const hit=ray.intersectObject(group,true)[0]
          if(!hit)continue
          below++
          minimum=Math.min(minimum,hit.distance)
        }
      }
      expect(below).toBeGreaterThan(300)
      expect(minimum-roof).toBeGreaterThan(.85)
      for(const block of [...group.children])disposeRightOfWay(block as Group)
    }
    m.dispose()
  },15000)

  test('按完整车流周期核对正反两向李子坝附近的车辆外廓与墩柱间隔',async()=>{
    const {roads,tiles}=await lizibaScene()
    const space=new RoadSpace(roads)
    const m=new Materials()
    m.textures.set('underbody',new MeshBasicMaterial())
    const traffic=new Traffic(m,false,roads)
    for(const [name,tile] of Object.entries(tiles))traffic.enable(name,tile)
    let inspected=0,passed=0
    for(const reverse of [false,true]){
      const track=monorail(reverse)
      const station=track.coveredStation!.distance
      for(const offset of [-850,-280,280,850]){
        const middle=station+offset
        const camera=track.frame(middle)
        const piers=[]
        for(let d=Math.floor((middle-335)/24)*24+2;d<middle+335;d+=24){
          if(Math.abs(d-station)<27)continue
          const site=pierPosition(track,d,space,true)
          if(!site)continue
          for(const dx of site.columns)piers.push(site.frame.local(site.center+dx,0))
        }
        expect(piers.length).toBeGreaterThan(10)
        for(let tick=0;tick<1600;tick+=4){
          traffic.update(camera.x,camera.z,false,tick*.1)
          for(const mesh of traffic.group.children){
            if(!(mesh instanceof InstancedMesh) || !mesh.name.startsWith('交通 · '))continue
            const type=mesh.name.split(' ').at(-1) as VehicleKind
            const [width,length]=vehicleMetrics[type]
            const array=mesh.instanceMatrix.array
            for(let i=0;i<mesh.count*16;i+=16){
              inspected++
              const x=array[i+12],y=array[i+13],z=array[i+14]
              for(const pier of piers){
                const dx=pier.x-x,dz=pier.z-z
                if(Math.abs(dx)>9 || Math.abs(dz)>9 || y>pier.y-1)continue
                const across=Math.abs(dx*array[i]+dz*array[i+2])-width*.5
                const along=Math.abs(dx*array[i+8]+dz*array[i+10])-length*.5
                const clearance=Math.hypot(Math.max(0,across),Math.max(0,along))
                if(clearance<1.38)throw Error(`${type} 距墩心仅 ${clearance.toFixed(2)} 米，位置 ${x}, ${z}`)
                passed++
              }
            }
          }
        }
      }
    }
    expect(inspected).toBeGreaterThan(20000)
    expect(passed).toBeGreaterThan(1000)
    traffic.dispose()
    m.dispose()
  },30000)
})
