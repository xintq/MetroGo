import {describe,expect,test} from 'bun:test'
import {gunzipSync} from 'node:zlib'
import {join} from 'node:path'
import {ShapeUtils,Vector2} from 'three'
import {asPoints} from '../scripts/geo/footings'
import {panelRoof,roofBands} from '../src/world/transport-hall'
import type {GeoTile} from '../src/world/street-projection'

function verifyRoof(points:Vector2[]){
  const original=points.map(point=>point.clone())
  const pieces=panelRoof(points)
  expect(pieces.map(p=>p.color)).toEqual([0x4688af,0xc2cbcd,0x477fa6])
  const areas=pieces.map(({corners})=>{
    const area=Math.abs(ShapeUtils.area(corners))
    expect(area).toBeGreaterThan(0)
    let triangles=0
    for(const [a,b,c] of ShapeUtils.triangulateShape(corners,[])){
      triangles+=Math.abs(ShapeUtils.area([corners[a],corners[b],corners[c]]))
    }
    expect(triangles).toBeCloseTo(area,5)
    return area
  })
  expect(points).toEqual(original)
  expect(areas.reduce((sum,n)=>sum+n,0)).toBeCloseTo(Math.abs(ShapeUtils.area(points)),5)
  for(let i=0;i<2;i++){
    const seam=pieces[i].corners.filter(a=>pieces[i+1].corners.some(b=>a.equals(b)))
    expect(seam.length).toBeGreaterThanOrEqual(2)
  }
  return areas
}

describe('青岛西海岸路旁建筑',()=>{
  test('斜向厂房的三条覆面完整拼接，檐口两侧都没有重叠薄片',()=>{
    const origin=new Vector2()
    const points=[[0,0],[100,0],[100,50],[0,50]].map(([x,y])=>
      new Vector2(x,y).rotateAround(origin,.38).add(new Vector2(8432,-9190)))
    for(const corners of [points,points.slice().reverse()]){
      const areas=verifyRoof(corners)
      for(const [i,target] of [2200,1400,1400].entries())expect(areas[i]).toBeCloseTo(target,5)
    }
  })

  test('板阵和天窗绕开凹角，跨过屋面中间空隙时单独分排',()=>{
    const roof=[[0,0],[60,0],[60,50],[40,50],[40,20],[20,20],[20,50],[0,50]]
      .map(([x,y])=>new Vector2(x,y))
    expect(roofBands(roof,12,2)).toEqual([[0,60]])
    expect(roofBands(roof,19,2)).toEqual([[0,20],[40,60]])
    expect(roofBands(roof,31,2)).toEqual([[0,20],[40,60]])
  })

  test('泊里和大珠山的实装屋面封闭，和相邻院落分开',async()=>{
    const file=join(process.env.METRO_DIR??'public/api','scenes/qd13.gz')
    const {tiles}=JSON.parse(gunzipSync(await Bun.file(file).bytes()).toString()) as {tiles:Record<string,GeoTile>}
    const checked:string[]=[]
    for(const [key,tile] of Object.entries(tiles)){
      for(const [index,finish] of Object.entries(tile.roofFinish??{})){
        if(finish!=='bands')continue
        const row=tile.b[Number(index)]
        expect(tile.terraces?.[Number(index)]).toBeUndefined()
        verifyRoof(asPoints(row).map(point=>new Vector2(point.x,point.z)))
        checked.push(key)
      }
    }
    expect(checked.sort()).toEqual(['27283-12903','27306-12885'])
    const section=tiles['27306-12885']
    expect(Object.values(section.roofFinish!)).toContain('array')
    expect(Object.values(section.roofFinish!)).toContain('slate')
  })
})
