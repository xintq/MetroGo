import {describe,expect,test} from 'bun:test'
import {gunzipSync} from 'node:zlib'
import {readFileSync,readdirSync} from 'node:fs'
import {joinLandCover,stationGrid} from '../src/world/station-atlas.ts'
import {type GeoTile} from '../src/world/street-projection.ts'

describe('站区影像拼接',()=>{
  test('果园物流枢纽跨过两张地类图，在原地理位置合并相邻的南北边缘',()=>{
    const grid=stationGrid(['14-13049-6779','14-13049-6780'])
    const layers=new Map(grid.cells.map(cell=>[
      cell.source,gunzipSync(readFileSync('public/api/cover/'+cell.source+'.gz')),
    ]))
    expect(layers.size).toBe(2)
    const result=joinLandCover(grid,layers)
    const {width,height,data}=result.image
    expect(width).toBe(192)
    expect(height).toBe(384)
    for(const cell of grid.cells){
      const samples=layers.get(cell.source)!
      for(const row of [0,83,191]){
        const index=2*((cell.v*192+row)*768+cell.u*192)
        const dest=2*((cell.y*192+row)*width)
        expect(data!.slice(dest,dest+384)).toEqual(new Uint8Array(samples.subarray(index,index+384)))
      }
      expect(cell.area.y+cell.uv.y+cell.uv.w).toBe(1)
    }
    result.dispose()
  })

  test('四城 737 个站区纹理方向正确，共边格点使用同一个纹素位置',()=>{
    let count=0,tiled=0,corners=0
    const sources=new Set<string>()
    for(const entry of readdirSync('public/api/places')){
      if(!entry.endsWith('.gz'))continue
      const {tiles}=JSON.parse(gunzipSync(readFileSync('public/api/places/'+entry)).toString()) as {tiles:Record<string,GeoTile>}
      const keys=Object.keys(tiles)
      const grid=stationGrid(keys)
      count++
      if(keys.length>1)tiled++
      expect(grid.rows).toBeLessThanOrEqual(2)
      expect(grid.columns).toBeLessThanOrEqual(2)
      const shared=new Map<string,number[]>()
      for(const {key,x,y,uv} of grid.cells){
        expect(tiles[key].e.length).toBe(65*65)
        sources.add(key)
        for(const [u,v] of [[0,0],[1,0],[0,1],[1,1]]){
          const corner=[x+u,y+v].join('-')
          const sample=[uv.x+uv.z*u,uv.y+uv.w*(1-v)]
          if(shared.has(corner)){
            expect(sample).toEqual(shared.get(corner)!)
            corners++
          }else shared.set(corner,sample)
          expect(sample).toEqual([(x+u)/grid.columns,1-(y+v)/grid.rows])
        }
      }
    }
    expect(count).toBe(737)
    expect(tiled).toBe(609)
    expect(corners).toBeGreaterThan(2400)
    expect(sources.size).toBe(784)
    for(const key of sources)expect(Bun.file('public/world/places/'+key+'.jpg').size).toBeGreaterThan(0)
  },15000)
})
