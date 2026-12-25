import {describe,expect,test} from 'bun:test'
import {flowRoutes} from '../scripts/geo/road_surface/flow-routes'
import {installFlowRoutes} from '../src/world/road-plan'
import {laneSettings,throughLanes,vehiclePose} from '../src/world/road-flow'
import type {Road} from '../src/world/roads'

function piece(from:number,to:number,extra:Partial<Road>={}):Road{
  const start=[from*100,from,0,0,0]
  const end=[to*100,to,0,Math.abs(to-from)*100,0]
  return {name:'沿江路',ref:'',rank:3,one:false,lanes:2,width:7.2,speed:40,dirt:false,
    bridge:false,points:[...start,...end],street:{flags:new Uint8Array(2)},...extra}
}

describe('跨地图接缝的连续车流',()=>{
  test('跨三块桥面时共用路线、车速和出发时刻，原路段索引保持不变',()=>{
    const roads=[piece(38,70),piece(0,20),piece(20,38,{bridge:true})]
    const routes=flowRoutes('dl12',roads)
    expect(routes).toEqual([[1,2,0]])
    installFlowRoutes(roads,routes)
    const result=throughLanes(roads)
    expect(result.get(2)?.shift).toBe(1)
    expect(result.get(0)?.shift).toBe(2)
    const route=result.get(1)!.road
    expect(result.get(0)?.road).toBe(route)
    expect(route.points.at(-2)).toBe(7000)
    expect(roads[1].points.at(-2)).toBe(2000)
    const before=vehiclePose(route,19.99,0,0)
    const after=vehiclePose(route,20.01,0,0)
    expect(after.x-before.x).toBeCloseTo(.02,5)
    expect(after.y-before.y).toBeCloseTo(.0002,5)
    expect(laneSettings(1,route,0).forward).toBe(false)
    expect(laneSettings(1,route,1).forward).toBe(true)
  })

  test('桥头更名只延续无岔口且标线已连续的车流',()=>{
    const roads=[piece(0,25),piece(25,70,{name:'花石沟大桥',bridge:true})]
    expect(flowRoutes('cq5',roads)).toEqual([])
    roads[0].street!.stripe=[0,0,1]
    roads[1].street!.stripe=[25,1,0]
    expect(flowRoutes('cq5',roads)).toEqual([[0,1]])
    roads[1].street!.stripe=[23,1,0]
    expect(flowRoutes('cq5',roads)).toEqual([])
    roads[1].street!.stripe=[25,1,0]
    roads[1].bridge=false
    expect(flowRoutes('cq5',roads)).toEqual([])
  })

  test('实铺路肩变窄时保留后半段的车道偏移',()=>{
    const roads=[piece(0,25),piece(25,60)]
    roads[1].street!.trim=new Map([[1,[1.21,.08]]])
    installFlowRoutes(roads,flowRoutes('dl12',roads))
    const route=throughLanes(roads).get(1)!.road
    expect(route.street?.trim?.get(2)).toEqual([1.21,.08])
    expect(roads[0].street?.trim).toBeUndefined()
    expect(roads[1].street?.trim?.get(1)).toEqual([1.21,.08])
  })

  test('保护支路、反向路段、分层、专用接线和封闭匝道',()=>{
    const fixtures=[
      [piece(0,38),piece(38,70),piece(38,95)],
      [piece(0,38),piece(70,38)],
      [piece(0,38),piece(38,70,{speed:50})],
      [piece(0,38),piece(38,70,{street:{flags:new Uint8Array(2),closedSpur:true}})],
      [piece(0,38),piece(38,70,{through:[2],one:true}),piece(70,98,{one:true})],
    ]
    const stacked=[piece(0,38),piece(38,70)]
    stacked[1].points[1]+=630
    fixtures.push(stacked)
    for(const roads of fixtures)expect(flowRoutes('qd11',roads)).toEqual([])
    expect(()=>installFlowRoutes(fixtures[3],[[0,1]])).toThrow()
    expect(()=>installFlowRoutes(fixtures[4],[[0,1]])).toThrow()
    expect(()=>installFlowRoutes([piece(0,30),piece(30,60)],[[0,1],[1,0]])).toThrow()
  })
})
