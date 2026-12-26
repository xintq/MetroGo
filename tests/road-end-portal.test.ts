import {describe,expect,test} from 'bun:test'
import type {StreetGround} from '../src/world/street-grounds'
import type {PortalGround,StreetPlan} from '../src/world/road-plan'
import {supportMatrices} from '../scripts/geo/road_surface/audit-sites'
import {checkParking,checkPiece} from '../scripts/geo/road_surface/end-checks'
import {FaceIndex} from '../scripts/geo/road_surface/faces'
import {streetInTunnel,wallsOverRoad} from '../scripts/geo/road_surface/portal-checks'
import {archFaces,rockMesh} from '../scripts/geo/road_surface/portal-envelope'
import {patchGeometry} from '../scripts/geo/road_surface/site-geometry'

describe('路端用地核查',()=>{
  const lot:StreetGround={
    way:2,street:1,kind:'parking',grade:0,frame:[0,0,1,0,20,20],
    vertices:[-2560,0,-2560,-2560,0,2560,2560,0,2560,2560,0,-2560],faces:[0,1,2,2,3,0],
    bays:[[0,0,1]],parked:[[0,32,0,0]],
  }
  const empty=new FaceIndex([])
  const level=(y:number)=>new FaceIndex([-30,y,-30,-30,y,60,60,y,-30])

  test('拒绝翻面、重复顶点以及侵入车道和悬空的停车场',()=>{
    expect(()=>patchGeometry({...lot,faces:[2,1,0]})).toThrow('翻面')
    expect(()=>patchGeometry({...lot,vertices:[...lot.vertices,...lot.vertices.slice(0,3)]})).toThrow('重复')
    expect(()=>checkPiece(lot,'parking',level(0),level(0))).toThrow('侵入车道')
    expect(()=>checkPiece(lot,'parking',empty,level(-.012))).toThrow('过高')
    expect(()=>checkPiece(lot,'parking',empty,level(.01))).toThrow('穿过地表')
  })

  test('一个泊位只能分配一次，整个倒车通道也必须在用地内',()=>{
    const {outline}=checkPiece(lot,'parking',empty,level(0))
    expect(checkParking(lot,outline)).toEqual({bays:1,parallel:0,parked:1})
    expect(()=>checkParking({...lot,parked:[[0,32,0,0],[0,32,0,0]]},outline)).toThrow('唯一车位')
    expect(()=>checkParking({...lot,bays:[[0,2500,1]]},outline)).toThrow('出入通道')
    expect(()=>checkParking({...lot,bays:[[0,0,1],[0,6000,-1]]},outline)).toThrow('相互遮挡')
  })
})

describe('洞口地形验收',()=>{
  const tube=new Float64Array([0,0,0,0,281,1,1,0, 0,0,2,2,282,1,1,0])
  const street=(y:number)=>new FaceIndex([-1,y,.2,1,y,.2,0,y,1.8])

  test('只连接同股道的相邻断面，近场验收包含 282 米的断面',()=>{
    expect(archFaces(tube,true).length).toBe(44*9)
    const separate=tube.slice()
    separate[12]=283
    expect(archFaces(separate,true).length).toBe(0)
    expect(archFaces(separate).length).toBe(44*9)
    separate[13]=-1
    expect(archFaces(separate).length).toBe(0)
    separate[13]=1
    separate[11]=3
    expect(archFaces(separate).length).toBe(0)
  })

  test('穿透整座拱壳的立柱只报告一次，单轨仰拱需额外留出转向架空间',()=>{
    const data=supportMatrices([0,3000,1000,0,850,12000,500,0, 0,8000,1000,0,850,1000,500,0])
    const report=streetInTunnel(tube,street(-5),false,[{kind:2,tile:1,data}])
    expect(report.tunnelTests).toBeGreaterThan(0)
    expect(report.tunnel).toBe(0)
    expect(report.fixtureTests).toBe(2)
    expect(report.fixtures).toBe(1)
    expect(report.fixtureSamples).toEqual([[2,0,3,1,.85,12,.5]])
    expect(streetInTunnel(tube,street(-5),true,[]).tunnel).toBeGreaterThan(0)
  })

  test('水平投影面积为零的竖墙也会阻挡车辆',()=>{
    const wall=[-.5,-1,.5,-.5,6,.5,.5,1,.5]
    expect(wallsOverRoad(wall,street(0))).toBe(1)
    expect(wallsOverRoad(wall,street(-6))).toBe(0)
  })

  test('江滩块石坡必须共边且没有重面',()=>{
    const ground:PortalGround={
      xyz:[0,0,0,0,0,0, 0,0,1000,0,0,0, 1000,200,1000,0,0,0, 1000,200,0,0,0,0],
      walls:[0,1,2,2,3,0],soil:[],casing:[],plants:[],riprap:[0,6],
    }
    const plan:StreetPlan={
      version:1,roads:0,delta:[],flags:[],omit:[],outer:[],portals:[],banks:[],trim:[],posts:[],
      tiles:{},cuts:{},sites:{test:{portalGround:ground}},
    }
    expect(rockMesh(plan)).toMatchObject({tiles:1,triangles:2,area:1,duplicateArea:0})
    ground.walls=[0,1,2,0,1,2]
    expect(()=>rockMesh(plan)).toThrow('重边')
  })
})
