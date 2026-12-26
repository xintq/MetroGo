import { describe, expect, test } from 'bun:test'
import { REPLACED, type StreetPlan } from '../src/world/road-plan'
import type { Road } from '../src/world/roads'
import { checkWalls, columns, edges, exteriorClearance, verticalRange } from '../scripts/geo/road_surface/clearance'
import { dividedRoads, trimCoverage } from '../scripts/geo/road_surface/divider-checks'
import { FaceIndex } from '../scripts/geo/road_surface/faces'
import { samePavement } from '../scripts/geo/road_surface/low-detail'
import { liningConflicts } from '../scripts/geo/road_surface/member-checks'
import { uncovered, upperProfile, wheelHeight } from '../scripts/geo/road_surface/terminal-checks'

function lane(height=0,slope=0){
  const end=height+12*slope
  return new FaceIndex([
    0,height,0, 12,end,0, 12,end,5,
    12,end,5, 0,height,5, 0,height,0,
  ])
}

function column(x:number,y:number,width:number,height:number){
  return [width,0,0,0, 0,height,0,0, 0,0,width,0, x,y,2,1]
}

describe('路面、轨道及隧道净空',()=>{
  test('远景竖墙的三个顶点都在斜坡外，仍能查出墙体横穿车道',()=>{
    const data=new Float32Array([5,7,-2, 5,18,-2, 5,12,8])
    const result=edges([{kind:1,tile:12,data}],lane(10,-.07))
    expect(result.wallPairs).toBe(2)
    expect(result.wallConflicts).toBe(2)
    expect(result.intrusions).toBe(0)
    expect(result.wallSamples.reduce((sum,row)=>sum+row[3],0)).toBeGreaterThan(4.8)
    expect(Math.min(...result.wallSamples.map(row=>row[4]))).toBeCloseTo(.04)
    expect(Math.max(...result.wallSamples.map(row=>row[5]))).toBeCloseTo(4.2)
  })

  test('共边护栏、上跨桥梁和埋地构件不会侵入车道',()=>{
    const walls=[
      0,0,0, 12,0,0, 0,3,0,
      4,4.25,0, 4,4.75,0, 4,4.35,5,
      5,-3,1, 4,-1,4, 6,0,4,
    ]
    expect(checkWalls(walls,lane()).hits).toHaveLength(0)
  })

  test('桥墩中心在道路外时仍检查柱体边缘，跨越两片铺装的柱子只计一次',()=>{
    const data=new Float32Array([...column(-.5,2,2,4),...column(4.8,2,.8,4),...column(4.8,6,2,2)])
    const report=columns([{kind:3,tile:5,data}],lane())
    expect(report).toMatchObject({count:3,piers:1,fixtures:1})
  })

  test('洞壁侵入车道上方 4.2 米才报错，保留原始构件编号',()=>{
    const data=new Float32Array([1,4,2, 2,4,2, 1,4,3, 1,5,2, 2,5,2, 1,5,3])
    const result=liningConflicts([{kind:1,tile:9,data}],lane())
    expect(result).toEqual({total:2,failures:[[9,1,4,4,.5]]})
  })

  test('隧道净空按拱顶和底板分别计算，能识别贯穿隧道的立柱',()=>{
    const matrices=[...column(2,2,1,10),...column(2,6,1,2),...column(2,-1,1,2)]
    const hits=[...verticalRange(matrices,2,lane(),-.025,lane(5))]
    expect(hits).toEqual([[0,1,-8,7,1]])
  })

  test('跨座式单轨在轨面下留出转向架空间',()=>{
    const fixture={kind:2,tile:1,data:new Float32Array(column(2,-1.3,1,.2))}
    const track=new Float64Array([0,5,2, 0,0,0, 12,0,0, 0,0,5])
    expect(exteriorClearance([fixture],track).conflicts).toBe(0)
    track[0]=1
    expect(exteriorClearance([fixture],track).conflicts).toBe(1)
  })

  test('低画质可以更换护栏，不能移动路面顶点或漏掉地块',()=>{
    const surface={kind:0,tile:4,data:new Float32Array(lane().faces)}
    const variant={...surface,data:surface.data.slice()}
    expect(samePavement([surface],[variant,{...surface,kind:1}],'cq1')).toBe(2)
    variant.data[1]=.001
    expect(()=>samePavement([surface],[variant],'cq1')).toThrow('路面位置不同')
    expect(()=>samePavement([surface],[],'cq1')).toThrow('路面块数不同')
  })
})

describe('相向车道分幅',()=>{
  const roads:Road[]=[[0,0,0,0,0, 1200,0,0,1200,0],[1200,0,-700,0,0, 0,0,-700,1200,0]].map(points=>({
    name:'测试路',ref:'',lanes:2,one:true,rank:2,width:8,bridge:false,speed:30,dirt:false,points,
  }))
  const plan:StreetPlan={
    version:2,roads:2,delta:[0,0,0,0],flags:[0,0,0,0],omit:[],outer:[],portals:[],
    banks:[],trim:[0,0,750,0, 0,1,750,0, 1,0,750,0, 1,1,750,0],posts:[],cuts:{},tiles:{},
  }

  test('收窄后留出半米间距，路口共面段单独统计',()=>{
    const report=dividedRoads(roads,plan,'test')
    expect(report).toMatchObject({checked:1,separated:1,length:12,merged:0,conflicts:0})
    expect(report.details[0]).toMatchObject({minLane:3.625,minGap:.5,overlapBefore:1})
    const shared={...plan,trim:[],flags:[REPLACED,0,REPLACED,0]}
    expect(dividedRoads(roads,shared,'test')).toMatchObject({separated:0,merged:1,conflicts:0})
  })

  test('收窄点允许毫米级取整误差，不能借用另一层桥面',()=>{
    const xyz=new Float64Array([-.001,0,2, 5,2,2, 10,0,2, 11,0,2])
    const result=trimCoverage(lane(),plan,xyz,new Uint32Array([0,2]),new Uint8Array([1,0]))
    expect(result).toMatchObject({count:2,failed:1,samples:[[0,1]]})
  })
})

describe('有轨电车终点接坡',()=>{
  test('重叠路面取最上层，逐段计算台阶和缺口',()=>{
    const profile=upperProfile([
      {start:0,end:.5,enter:0,leave:0},
      {start:.25,end:.5,enter:.02,leave:.07},
      {start:.51,end:1,enter:.07,leave:.07},
    ],10)
    expect(profile.step).toBeCloseTo(.02)
    expect(profile.gap).toBeCloseTo(.1)
    expect(profile.slope).toBeCloseTo(.02)
  })

  test('车轮须贴合同层最高铺装，悬空和越界都报错',()=>{
    const layers=new FaceIndex([...lane().faces,...lane(.1).faces,...lane(5).faces])
    expect(wheelHeight(new Float64Array([1,.1,2]),layers).mean).toBeCloseTo(0)
    expect(()=>wheelHeight(new Float64Array([1,.13,2]),layers)).toThrow('车胎高度异常')
    expect(()=>wheelHeight(new Float64Array([-1,.1,2]),layers)).toThrow('缺少铺装')
  })

  test('按车身下缺口的可容纳半径区分细缝和缺面',()=>{
    expect(uncovered([[[[0,0],[5,0],[5,.003],[0,.003]]]],.002)).toBe(false)
    expect(uncovered([[[[0,0],[5,0],[5,.005],[0,.005]]]],.002)).toBe(true)
  })
})
