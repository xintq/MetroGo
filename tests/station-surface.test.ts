import {describe,expect,test} from 'bun:test'
import {Group,InstancedMesh,Matrix4,Vector3} from 'three'
import {Batch,Materials,release} from '../src/world/primitives'
import {stationRoads,type RoadSurface} from '../src/world/station-roads'
import {terrainHeight,type GeoTile,type StationPaving} from '../src/world/street-projection'
import {BOARDING_ZONE,GROOVED_RAIL,type StationTram} from '../src/world/tram-paving'
import {stationTramModels,tramRows} from '../src/world/station-tram'
import {streetSigns} from '../src/world/street-access'
import {tunnelEntrance} from '../src/world/street-junctions'

const block=():GeoTile=>({c:[-100,-100,100,-100,-100,100,100,100],e:[0,50,0,50],t:[],b:[],r:[]})
const fresh=():RoadSurface=>({xyz:[],uv:[],lanes:[],indices:[]})

function draw(tile:GeoTile){
  const surface=fresh()
  const plan=stationRoads({here:tile},surface)
  expect(plan.uncovered).toBe(0)
  expect(surface.xyz.every(Number.isFinite)).toBe(true)
  expect(surface.indices.every(i=>i>=0 && i<surface.xyz.length/3)).toBe(true)
  return {surface,...plan}
}

/** 只查三角形内部，不把共享边多算成两层铺装。 */
function hits(surface:RoadSurface,x:number,z:number){
  const {indices,xyz,lanes}=surface
  const result:{y:number;rank:number}[]=[]
  for(let i=0;i<indices.length;i+=3){
    const [a,b,c]=indices.slice(i,i+3).map(index=>3*index)
    const cross=(u:number,v:number)=>(xyz[u]-x)*(xyz[v+2]-z)-(xyz[u+2]-z)*(xyz[v]-x)
    const p=cross(b,c),q=cross(c,a),r=cross(a,b),area=p+q+r
    if(Math.abs(area)<1.e-10 || Math.min(p/area,q/area,r/area)<1.e-8)continue
    result.push({y:(xyz[a+1]*p+xyz[b+1]*q+xyz[c+1]*r)/area,rank:lanes[indices[i]*4+2]})
  }
  return result
}

function tram():StationTram{
  return {line:'dl202',half:3.85,open:[],
    rows:[[-16,0,0,1,-16,null],[0,0,0,1,0,null],[16,0,0,1,16,null]],
    platforms:[{first:0,last:2,width:1.75,side:1,mark:true,shelter:[1,6.7,1.52,6]}]}
}

describe('站外路面与真实构件',()=>{
  test('横街、嵌入式钢轨和候车线共享有坡度的单层表面',()=>{
    const tile=block()
    tile.r=[[6,-1,0,-24,-1,0,24,-2]]
    tile.stationTrams=[tram()]
    const {surface}=draw(tile)
    for(const [x,z,rank] of [[.422,-2.16,GROOVED_RAIL],[-1.504,4.35,BOARDING_ZONE],[.33,9.17,2]]){
      const samples=hits(surface,x,z)
      expect(samples.length).toBe(1)
      expect(samples[0].rank).toBe(rank)
      expect(samples[0].y).toBeCloseTo(terrainHeight({here:tile},x,z)+.12,6)
    }
    const rows=tramRows({here:tile},tram(),[[-16,35,0,-16],[0,34,0,0],[16,36,0,16]])
    expect(rows[2][1]-rows[0][1]).toBeCloseTo(1.6,6)
    expect(()=>tramRows({here:tile},tram(),[[-16,35,0,-16],[0,34,0,2],[16,36,0,16]])).toThrow('里程')
  })

  test('站台后移的玻璃雨棚不在行车道内，候车线不重复生成高站台',()=>{
    const tile=block()
    tile.stationTrams=[tram()]
    const group=new Group(),materials=new Materials()
    materials.textures.set('station-asphalt',materials.flat)
    stationTramModels(materials,{here:tile},group)
    let panels=0
    const matrix=new Matrix4()
    group.traverse(object=>{
      if(!(object instanceof InstancedMesh) || object.material!==materials.glass)return
      for(let j=0;j<object.count;j++){
        object.getMatrixAt(j,matrix)
        const center=new Vector3().setFromMatrixPosition(matrix)
        expect(center.z).toBeGreaterThan(5.6)
        panels++
      }
    })
    expect(panels).toBeGreaterThan(0)
    expect(group.getObjectByName('电车桥面与站台')).toBeUndefined()
    release(group)
    materials.dispose()
  })

  test('引桥与地面接坡的两端共边，跨到下层横街后仍保留两幅路',()=>{
    const tile=block()
    tile.r=[[6,-40,0,0,0,0,0,-2],[6,0,0,0,72,0,0,-2],[5,65,0,-30,65,0,30,1]]
    const ground:StationPaving={name:'地面',surfaces:{}}
    const values=[0,0,1200,0,0,1200,0,0,1200]
    const bridge:StationPaving={name:'匝道',rows:{here:[1]},surfaces:{here:{divisions:2,cells:{0:values}}}}
    tile.stationPaving=[ground,bridge]
    const {surface,ranges}=draw(tile)
    expect(ranges).toHaveLength(2)
    const left=hits(surface,-.005,1.19),right=hits(surface,.005,1.19)
    expect(left).toHaveLength(1)
    expect(right).toHaveLength(1)
    expect(Math.abs(right[0].y-left[0].y)).toBeLessThan(.002)
    const crossing=hits(surface,65.1,.37)
    expect(crossing).toHaveLength(2)
    expect(Math.abs(crossing[0].y-crossing[1].y)).toBeGreaterThan(7.7)
    expect(terrainHeight({here:tile},65.1,.37)).toBeCloseTo(8.255,5)
  })

  test('合流口裁剪和长短边拼接保留车道数与整数材质，未剖分的原地面不变',()=>{
    const tile=block()
    tile.r=[[6,-34,0,-6,39,0,-6,-2]]
    const plan:StationPaving={name:'路口',surfaces:{}}
    tile.stationPaving=[plan]
    const {surface:raw}=draw(tile)
    const n=raw.indices.findIndex((v,i)=>i%3===0 && raw.lanes[4*v+2]===2)
    expect(n).toBeGreaterThanOrEqual(0)
    const [a,b,c]=raw.indices.slice(n,n+3).map(i=>raw.xyz.slice(i*3,i*3+3))
    const middle=a.map((v,k)=>(v+b[k])*.5)
    plan.joins=[[n/3,a[0],a[2],middle[0],middle[2],c[0],c[2]]]
    const {surface:trimmed}=draw(tile)
    expect(trimmed.indices).toHaveLength(raw.indices.length)
    for(const id of trimmed.indices.slice(n,n+3)){
      expect(trimmed.lanes.slice(id*4,id*4+3)).toEqual([3,-2,2])
    }
    delete plan.joins
    plan.anchors=middle
    tile.stationTies=[[n,-1]]
    const {surface:stitched}=draw(tile)
    expect(stitched.indices).toHaveLength(raw.indices.length+3)
    expect(stitched.xyz.slice(-3)).toEqual(middle)
    expect(stitched.lanes.slice(-4,-1)).toEqual([3,-2,2])
    expect(tile.slopes).toBeUndefined()
  })

  test('短明洞内部没有封口面，普通洞门仍有向远处延伸的洞内画面',()=>{
    for(const through of [true,false]){
      const materials=new Materials(),group=new Group(),batch=new Batch(materials)
      tunnelEntrance(batch,{x:0,y:1,z:0},{x:0,y:2,z:-14},3,5.48,false,false,false,false,through)
      batch.finish(group)
      expect(materials.textures.has('street-recess')).toBe(!through)
      let walls=0
      group.traverse(item=>{
        if(item instanceof InstancedMesh && item.geometry===materials.box)walls+=item.count
      })
      expect(walls).toBeGreaterThan(10)
      release(group)
      materials.dispose()
    }
  })

  test('只在有安全柱脚的路端生成停车或尽端标志，步道沿坡接到路缘',()=>{
    const materials=new Materials(),group=new Group(),batch=new Batch(materials)
    const tile=block()
    tile.stationEnds=[
      {row:0,end:0,way:1,kind:'service'},
      {row:0,end:1,way:1,kind:'parking_aisle',sign:[7,5.35,5,0]},
    ]
    expect(streetSigns(batch,tile.stationEnds)).toBe(1)
    batch.finish(group)
    const matrix=new Matrix4()
    let posts=0
    group.traverse(item=>{
      if(!(item instanceof InstancedMesh) || item.geometry!==materials.cylinder)return
      for(let k=0;k<item.count;k++){
        item.getMatrixAt(k,matrix)
        expect(matrix.elements[14]).toBeCloseTo(5,6)
        posts++
      }
    })
    expect(posts).toBe(2)
    tile.r=[[6,-9,0,0,11,0,0,-2]]
    tile.walkAccess=[{target:'building',center:[0,3,0,11],faces:[-1,3,1,3,1,11,1,11,-1,11,-1,3]}]
    const {surface}=draw(tile)
    expect(hits(surface,.52,3.01)[0].rank).toBe(-3)
    expect(hits(surface,.52,2.99)[0].rank).toBe(2)
    release(group)
    materials.dispose()
  })
})
