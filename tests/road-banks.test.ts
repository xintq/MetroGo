import {describe,expect,test} from 'bun:test'
import {expandRoadBanks,type PortalGround} from '../src/world/road-plan'

// 负方向的半毫米必须向正方向舍入。两个断面都由北侧路缘指向北侧坡脚。
const edges=[
  [-14005,-3720,-14005,-13770,252000,251400,249000,247000,246000,45],
  [-9500,-3720,-9500,-13770,252500,251500,249000,247000,246000,179],
  [-5400,-3720,-5400,-13770,253000,251500,249000,247000,246000,37],
]

function layer():PortalGround{
  return {xyz:[-15000,240000,0,0,0,0],soil:[],walls:[],casing:[],plants:[0]}
}

describe('路堤横断面',()=>{
  test('在地块装入时还原，不改旧地形、已有树根或后续装卸需要的原数据',()=>{
    const original=layer()
    expect(expandRoadBanks(original)).toBe(original)
    original.verges=[edges.flat()]
    const saved=structuredClone(original)
    const data=expandRoadBanks(original)
    expect(original).toEqual(saved)
    expect(data.xyz.slice(0,6)).toEqual(original.xyz)
    expect(expandRoadBanks(data)).toBe(data)
    expect(expandRoadBanks(original)).toEqual(data)
    expect(data.xyz.length/6).toBe(16)
    expect(data.plants).toEqual([0,8])
    expect(data.xyz.slice(8*6,8*6+5)).toEqual([-9500,249000,-8946,0,51])
    expect(data.xyz[2*6+2]).toBe(-6031)
    expect(data.soil.length/3).toBe(16)
    for(let i=0;i<data.soil.length;i+=3){
      const [a,b,c]=data.soil.slice(i,i+3).map(n=>n*6)
      const points=data.xyz
      const up=(points[b+2]-points[a+2])*(points[c]-points[a])-(points[b]-points[a])*(points[c+2]-points[a+2])
      expect(up).toBeGreaterThan(0)
    }
  })

  test('跨地块坡脚共边，中间行的植物只种一次',()=>{
    const left=layer(),right=layer()
    const both=edges[1].slice()
    both[9]&=127
    left.verges=[[...edges[0],...both]]
    right.verges=[[...edges[1],...edges[2]]]
    const a=expandRoadBanks(left),b=expandRoadBanks(right)
    expect(a.xyz.slice(-30)).toEqual(b.xyz.slice(6,36))
    expect(a.plants).toEqual([0])
    expect(b.plants).toEqual([0,3])
  })

  test('残缺断面和无效草被权重不能作为有效土坡绘制',()=>{
    const packed=layer()
    packed.verges=[edges.flat().slice(1)]
    expect(()=>expandRoadBanks(packed)).toThrow('不完整')
    packed.verges=[edges.flat()]
    packed.verges[0][9]=255
    expect(()=>expandRoadBanks(packed)).toThrow('权重')
  })
})
