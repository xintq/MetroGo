import { describe, expect, test } from 'bun:test'
import type { GeoTile } from '../src/world/street-projection'
import { compare, district, driving, summary, windows } from '../scripts/geo/road_surface/flat-sections'

function section(start:number,end:number,{height=0,one=false,bridge=false}={}) {
  const a=start*100,b=end*100
  return {one,bridge,points:[a,height*100,0,0,0,b,height*100,0,Math.abs(b-a),0]}
}

function segments(...roads:ReturnType<typeof section>[]) {
  return [...driving({roads},{omit:[],delta:Array(2*roads.length).fill(0)})]
}

describe('路面连续平坡',()=>{
  test('双行道逆向录入也能串接，连续达到 60 米才取样',()=>{
    const [chain]=segments(section(0,20),section(45,20),section(45,60))
    expect(chain.row).toEqual([[0,0,1],[1,1,0],[2,0,1]])
    expect(chain.points).toEqual([[0,0],[20,0],[45,0],[60,0]])
    expect([...windows(chain.points)]).toHaveLength(1)
    expect([...windows([[0,0],[59.99,0]])]).toHaveLength(0)
  })

  test('分岔、跨层、桥面、相反单行道和错高接缝均不串接',()=>{
    for(const following of [
      [section(40,70),section(40,80)],
      [section(40,80,{height:.45})],
      [section(40,80,{height:.02})],
      [section(40,80,{bridge:true})],
      [section(80,40,{one:true})],
    ])expect(segments(section(0,40,{one:true}),...following)).toHaveLength(0)
  })

  test('短坡隔开两段平路时不能跨坡合并',()=>{
    const middle=section(32,54)
    middle.points[6]=100
    expect(segments(section(0,32),middle,section(54,88,{height:1}))).toHaveLength(0)
  })

  test('单条长路使用重叠窗口，取样点按折线实走距离分布',()=>{
    const [long]=segments(section(0,155))
    expect(long.row).toEqual([0,0,1])
    const spans=[...windows(long.points)]
    expect(spans).toHaveLength(4)
    expect(spans[3].points[6]).toEqual([155,0])
    const [corner]=windows([[0,0],[15,0],[15,45]])
    expect(corner.points[2]).toEqual([15,5])
  })

  test('过渡高程叠加毫米调整量，架空点和裁掉的道路不参与筛查',()=>{
    const road={...section(0,100),transitions:{1:{y:1,half:2,rightX:0,rightZ:1}}}
    road.points.push(15000,0,0,15000,0)
    const scene={roads:[road,section(150,250)]}
    const paving={omit:[1],truncated:[[0,1] as [number,number]],delta:[0,-1000,0,0]}
    expect([...driving(scene,paving)]).toHaveLength(1)
    expect(road.points).toHaveLength(15)
    expect([...driving(scene,{...paving,delta:[0,0,0,0]})]).toHaveLength(0)
    road.points[9]=64
    expect([...driving(scene,paving)]).toHaveLength(0)
  })

  test('站外沿地面车道追踪两端，用铺装高程复核，跳过步道和架空联系段',()=>{
    const tile:GeoTile={
      c:[0,0,100,0,0,100,100,100],e:[0,0,0,0],b:[],t:[],stationDeckLinks:[4],
      r:[[5,30,0,20,60,0,20,1],[5,60,0,20,90,0,20,1],[5,0,0,20,30,0,20,1],
        [2,0,0,40,90,0,40,0],[5,0,0,60,90,0,60,1]],
    }
    const site={tiles:{road:tile}}
    expect([...district(site)]).toEqual([{row:['road',0],points:[[0,20],[30,20],[60,20],[90,20]]}])
    tile.stationPaving=[{name:'地面',surfaces:{road:{divisions:1,cells:{0:[0,100,0,100]}}}}]
    expect([...district(site)]).toHaveLength(0)
  })

  test('中心与两侧需要同向且近似线性的高差，单侧突起和缺测不计入嫌疑',async()=>{
    const runs=segments(section(0,60))
    const incline=await compare(runs,async points=>Float64Array.from(points,([x])=>x*.05))
    expect(incline.probes).toBe(21)
    expect(incline.suspect[0].trend).toBe(3)
    expect(incline.suspect[0].height[0]).toEqual([0,.5,1,1.5,2,2.5,3])
    const cross=await compare(runs,async points=>Float64Array.from(points,([x,z])=>z<0?0:x*.05))
    const spike=await compare(runs,async points=>Float64Array.from(points,([x])=>x===30?15:x*.05))
    const gap=await compare(runs,async points=>Float64Array.from(points,([x,z])=>x===30 && z===7?NaN:x*.05))
    expect(summary({incline,cross,spike,gap}).total).toEqual({
      runs:4,joined:0,windows:4,probes:84,unavailable:1,flagged:1,
    })
  })
})
