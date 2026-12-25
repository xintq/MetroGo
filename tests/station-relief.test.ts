import {describe,expect,test} from 'bun:test'
import {gunzipSync} from 'node:zlib'
import {Group,InstancedMesh,Matrix4,Mesh,Raycaster,ShapeUtils,Vector2,Vector3} from 'three'
import {terrainSurface,gridElevation,softenBanks} from '../src/world/terrain-grid'
import {groundAt,type GeoTile} from '../src/world/street-projection'
import {intersectTerrain} from '../scripts/geo/terrain-intersection'
import {asPoints,makeTerraces,measurePlot} from '../scripts/geo/footings'
import {buildStreets,edgeAt,type Road} from '../src/world/roads'
import {Batch,Materials,release} from '../src/world/primitives'
import {depotWall} from '../src/world/transport-hall'
import {buildingPlots} from '../src/world/building-plots'
import {stationPortals,type StationMouth} from '../src/world/station-portals'

const tile:GeoTile={
  c:[0,0,40,0,0,40,40,40],e:[50,50,50,50,50,50,50,50,50],t:[],r:[],b:[],
  slopes:{divisions:2,cells:{0:[0,0,0,0,640,0,0,0,0]}},
}

describe('站旁坡地的网格、路床和地基共用同一表面',()=>{
  test('山坡光照平滑保留平地和互相背向的陡面',()=>{
    const data=new Float32Array([0,1,0,.8,.6,0,.6,.8,0,-1,0,0])
    softenBanks(data,[0,1,2,1,3,2])
    expect([...data.slice(0,3)]).toEqual([0,1,0])
    expect(data[3]).toBeLessThan(.8)
    expect(data[3]).toBeGreaterThan(.6)
    expect([...data.slice(9)]).toEqual([-1,0,0])
    for(let i=0;i<12;i+=3)expect(Math.hypot(data[i],data[i+1],data[i+2])).toBeCloseTo(1,6)
  })

  test('同栋高层楼从两条街面入户，屋檐接平且最高点没有抬升',()=>{
    const footprint=[0,0,20,0,20,10,0,10]
    const block:GeoTile={...tile,b:[[10,24,...footprint]],footings:[900,1680],
      terraces:{0:[[900,1000,0,0,10,0,10,10,0,10],[1480,1680,10,0,20,0,20,10,10,10]]}}
    const [low,high]=buildingPlots(block)
    expect(low.base).toBeCloseTo(10.2,5)
    expect(high.base).toBeCloseTo(17,5)
    expect(low.base+low.height).toBeCloseTo(high.base+high.height,5)
    expect(low.height).toBe(24)
    expect(high.height).toBeCloseTo(17.2,5)
    expect(low.outline).toEqual(footprint)
    const homes={...block,b:[[10,4,...footprint]]}
    for(const piece of buildingPlots(homes)){
      expect(piece.height).toBe(4)
      expect(piece.outline).toBeUndefined()
    }
  })

  test('洞口斜后方的房屋不截断覆土，前方的楼基和车行道保留空间',()=>{
    const plan:StationMouth={x:0,z:0,y:14,yaw:0,extend:0,gap:4.5,back:false,offset:126,direction:1,mono:false}
    function reach(house:number[],roads:number[][]=[]){
      const m=new Materials(),group=new Group()
      const patch:GeoTile={c:[-80,-80,80,-80,-80,80,80,80],e:[50,50,50,50],t:[],r:roads,b:[house]}
      stationPortals(m,{patch},group,[plan],0)
      const mouth=group.getObjectByName('站区隧道口')!
      const length=mouth.userData.slopes[0]
      release(group)
      m.dispose()
      return length
    }
    const behind=[10,4,-35,16,-17,16,-17,5,-35,5]
    expect(reach(behind)).toBeCloseTo(29,4)
    expect(reach([10,14,-11,-13,11,-13,11,-104,-11,-104])).toBe(0)
    expect(reach([10,6,-6,-26,6,-26,6,-45,-6,-45])).toBeCloseTo(15.2,4)
    expect(reach(behind,[[6,-24,10,-16,24,10,-16,2]])).toBe(0)
  })

  test('坡顶在原格内，楼基必须覆盖整片占地里的最高点',()=>{
    const ground=intersectTerrain({test:tile})
    const plot=measurePlot(asPoints([0,8,2,2,18,2,18,18,2,18]),ground)
    expect(plot.area).toBe(256)
    expect(plot.coverage).toBeCloseTo(256,6)
    expect(plot.max).toBeCloseTo(16.4,6)
    expect(plot.min).toBeCloseTo(10,6)
    expect(groundAt(tile,10,10)).toBeCloseTo(plot.max,6)
    expect(groundAt(tile,25,10)).toBe(10)
    expect(groundAt(tile,40.01,10)).toBeUndefined()
  })

  test('斜穿长楼的陡坡按坡向错层，保留占地并避开狭窄高墙',()=>{
    const angle=Math.PI/8
    const levels=Array.from({length:17*17},(_,index)=>{
      const x=(index%17-8)*4,z=(Math.floor(index/17)-8)*4
      const distance=x*Math.cos(angle)+z*Math.sin(angle)
      return Math.round(Math.max(0,Math.min(2500,1250+distance*132)))
    })
    const slope:GeoTile={...tile,c:[0,0,64,0,0,64,64,64],e:[50,50,50,50],
      slopes:{divisions:16,cells:{0:levels}}}
    const terrain=intersectTerrain({slope})
    const plot=measurePlot(asPoints([0,8,7,18,57,18,57,46,7,46]),terrain)
    const parts=makeTerraces(plot,8,terrain,0,true)
    expect(plot.max-plot.min).toBeCloseTo(25,4)
    expect(parts.reduce((sum,p)=>sum+p.area,0)).toBeCloseTo(1400,4)
    for(const piece of parts){
      expect(piece.coverage).toBeCloseTo(piece.area,4)
      expect(piece.area).toBeGreaterThan(80)
      expect(piece.max-piece.min).toBeLessThan(8)
    }
  })

  test('唐家沱库门只在四股入库线一端，门底与库房地坪齐平',()=>{
    const points=[new Vector2(-70.88,61.16),new Vector2(-44.48,85.16),
      new Vector2(71.22,-61.54),new Vector2(43.92,-84.64)]
    const base=235.44
    for(const low of [false,true]){
      const m=new Materials(),batch=new Batch(m),group=new Group()
      const clockwise=ShapeUtils.isClockWise(points)
      for(let i=0;i<points.length;i++){
        depotWall(batch,points[i],points[(i+1)%points.length],base,14,clockwise,low,false)
      }
      batch.finish(group)
      const gates:number[]=[]
      for(const mesh of group.children){
        if(!(mesh instanceof InstancedMesh))continue
        const matrix=new Matrix4()
        for(let i=0;i<mesh.count;i++){
          mesh.getMatrixAt(i,matrix)
          const size=new Vector3().setFromMatrixScale(matrix)
          if(Math.abs(size.x-4.62)>.01 || Math.abs(size.y-5.5)>.01)continue
          const p=new Vector3().setFromMatrixPosition(matrix)
          expect(p.y-size.y*.5).toBeCloseTo(base,3)
          expect(.61862*p.x-.78569*p.z).toBeGreaterThan(90)
          gates.push(.78569*p.x+.61862*p.z)
        }
      }
      expect(gates.length).toBe(4)
      gates.sort((a,b)=>a-b)
      const tracks=[-13.7,-7.3,3.8,10.7]
      for(const [index,u] of gates.entries())expect(Math.abs(u-tracks[index])).toBeLessThan(.18)
      release(group)
      m.dispose()
    }
  })

  test('唐家沱东北库的 14 条股道分别对正西南面，反转轮廓顺序后门洞不换边',()=>{
    const contour=[new Vector2(-126.1,64.4),new Vector2(-75.5,121.7),
      new Vector2(126,-65.5),new Vector2(75.8,-120.6)]
    const entry=contour[0],along=contour[1].clone().sub(entry).normalize()
    const expected=[2.93,7.62,12.07,16.76,24.3,29.18,33.92,39.26,43.99,51.52,57,62.17,67.21,72.01]
    for(const low of [false,true])for(const points of [contour,[...contour].reverse()]){
      const materials=new Materials(),batch=new Batch(materials),group=new Group()
      const clockwise=ShapeUtils.isClockWise(points)
      for(const [i,p] of points.entries())depotWall(batch,p,points[(i+1)%points.length],235.5,14,clockwise,low,false)
      batch.finish(group)
      const gates:number[]=[]
      const matrix=new Matrix4()
      for(const mesh of group.children){
        if(!(mesh instanceof InstancedMesh))continue
        for(let i=0;i<mesh.count;i++){
          mesh.getMatrixAt(i,matrix)
          const size=new Vector3().setFromMatrixScale(matrix)
          if(Math.abs(size.x-3.42)>.01 || Math.abs(size.y-5.5)>.01)continue
          const p=new Vector3().setFromMatrixPosition(matrix)
          expect(p.y-size.y*.5).toBeCloseTo(235.5,3)
          const relative=new Vector2(p.x,p.z).sub(entry)
          expect(Math.abs(relative.cross(along))).toBeCloseTo(.4,3)
          gates.push(relative.dot(along))
        }
      }
      gates.sort((a,b)=>a-b)
      expect(gates).toHaveLength(14)
      for(const [i,meters] of gates.entries())expect(meters).toBeCloseTo(expected[i],3)
      release(group)
      materials.dispose()
    }
  })

  test('绘制三角形内插与采样匹配，包括负高差和顶点共边',()=>{
    const testTile:GeoTile={...tile,e:[5,20,5,50,25,55,50,50,50],
      slopes:{divisions:2,cells:{
        0:[0,0,0,0,-80,300,0,0,0],
        1:[0,0,0,300,50,0,0,0,0],
      }},
    }
    const {positions,indices,uv}=terrainSurface(testTile)
    expect(indices.length/3).toBe(22)
    const levels=new Set<string>()
    for(let i=0;i<positions.length;i+=3){
      const x=positions[i],y=positions[i+1],z=positions[i+2]
      expect(gridElevation(testTile,uv[i/3*2],1-uv[i/3*2+1])).toBeCloseTo(y,7)
      levels.add(x+','+z)
    }
    expect(levels.size).toBe(positions.length/3)
    for(let i=0;i<indices.length;i+=3){
      const corners=indices.slice(i,i+3)
      const [x,y,z]=[0,1,2].map(k=>corners.reduce((sum,id)=>sum+positions[3*id+k]/3,0))
      expect(groundAt(testTile,x,z)).toBeCloseTo(y,7)
    }
    expect(groundAt(testTile,20,10)).toBeCloseTo(7.5,7)
  })

  test('裁切后的岸线顶点排在局部细格之后',()=>{
    const coast:GeoTile={...tile,shore:{skip:[7],edges:[],
      indices:[0,1,2],points:[40000,10000,30000,1000000,250000,30000,10000,40000,750000,0,40000,10000,40000,1000000,0]}}
    const {positions,indices}=terrainSurface(coast)
    const n=positions.length/3
    expect(indices.slice(-3)).toEqual([n-3,n-2,n-1])
    expect(positions.slice(-9)).toEqual([40,10,30,30,10,40,40,10,40])
  })

  test('岸边半格接坡时两种朝向都只绘制陆侧，水岸和对角线保持原高程',()=>{
    for(const half of [0,1]){
      for(const divisions of [2,4,8]){
        const n=divisions,width=n+1
        const delta=Array.from({length:width*width},(_,i)=>{
          const sum=i%width+Math.floor(i/width)
          return 100*Math.max(0,half===0?sum-n:n-sum)
        })
        const coast:GeoTile={...tile,c:[0,0,32,0,0,32,32,32],e:[50,50,50,50],
          shore:{skip:[half],edges:[],indices:[],points:[]},slopes:{divisions,cells:{0:delta}}}
        const {positions:p,indices}=terrainSurface(coast)
        expect(indices.length).toBe(3*n*n)
        let area=0
        for(let i=0;i<indices.length;i+=3){
          const [a,b,c]=indices.slice(i,i+3).map(index=>3*index)
          const x=(p[a]+p[b]+p[c])/3,z=(p[a+2]+p[b+2]+p[c+2])/3
          expect(half===0?x+z>32:x+z<32).toBeTrue()
          expect(groundAt(coast,x,z)).toBeCloseTo((p[a+1]+p[b+1]+p[c+1])/3,6)
          area+=((p[c]-p[a])*(p[b+2]-p[a+2])-(p[b]-p[a])*(p[c+2]-p[a+2]))*.5
        }
        expect(area).toBe(512)
        for(let i=0;i<=n;i++)expect(gridElevation(coast,i/n,1-i/n)).toBe(10)
      }
    }
  })

  test('相邻两边都加密时，粗格不留短边、反面和重叠三角形',()=>{
    const values=Array<number>(25).fill(0)
    values[12]=225
    const {positions,indices}=terrainSurface({...tile,slopes:{divisions:4,cells:{1:values,2:values}}})
    const edges=new Map<string,number>()
    let area=0
    for(let i=0;i<indices.length;i+=3){
      const points=indices.slice(i,i+3)
      const [a,b,c]=points.map(k=>[positions[k*3],positions[k*3+2]])
      const size=((c[0]-a[0])*(b[1]-a[1])-(c[1]-a[1])*(b[0]-a[0]))*.5
      expect(size).toBeGreaterThan(0)
      area+=size
      for(let j=0;j<3;j++){
        const from=points[j],to=points[(j+1)%3]
        const key=Math.min(from,to)+'-'+Math.max(from,to)
        edges.set(key,(edges.get(key)??0)+1)
      }
    }
    expect(area).toBe(1600)
    for(const [key,count] of edges){
      const [a,b]=key.split('-').map(Number)
      const exterior=[0,2].some(k=>positions[3*a+k]===positions[3*b+k] && [0,40].includes(positions[3*a+k]))
      expect(count).toBe(exterior?1:2)
    }
  })

  test('书香一街朝轨道的路堤从人行天桥旁接入坡面，两种材质均封闭',async()=>{
    const bytes=await Bun.file('public/api/scenes/dl202.gz').bytes()
    const {roads,tiles}=JSON.parse(gunzipSync(bytes).toString()) as {roads:Road[],tiles:Record<string,GeoTile>}
    const road=roads[446]
    expect(road.name).toBe('书香一街')
    const tile=Object.values(tiles).find(t=>t.ways?.some(([id,from,to])=>id===446 && from<=7 && to>=8))!
    const a=edgeAt(road,7),b=edgeAt(road,8)
    const sides=[a,b].map(p=>new Vector3(p.x+p.rightX*(p.half+.15),p.y,p.z+p.rightZ*(p.half+.15)))
    const middle=sides[0].clone().lerp(sides[1],.75)
    const ground=groundAt(tile,middle.x,middle.z)!
    expect(middle.y-ground).toBeGreaterThan(2.5)
    expect(road.banks![8][1]*.01).toBeGreaterThan(middle.y-ground+.25)
    const normal=new Vector3(a.rightX,0,a.rightZ).normalize()
    const start=middle.clone().addScaledVector(normal,.43)
    start.y=ground+.05
    const ray=new Raycaster(start,normal.clone().negate(),0,.55)
    for(const stone of [false,true]){
      const m=new Materials(),group=new Group()
      m.textures.set('asphalt',m.flat)
      buildStreets(group,m,{...tile,ways:[[446,7,8]]},roads,true,false,stone)
      group.updateMatrixWorld()
      const walls=group.children.filter(obj=>obj instanceof Mesh && obj.material!==m.flat)
      expect(ray.intersectObjects(walls).some(p=>Math.abs(p.distance-.43)<.002)).toBe(true)
      release(group)
      m.dispose()
    }
  })
})
