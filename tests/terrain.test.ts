import { describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeArrayBuffer } from 'geotiff'
import proj4 from 'proj4'
import { origin, Terrain, zone } from '../scripts/geo/road_surface/terrain'

describe('长平段的参考地形',()=>{
  test('城区选择对应的投影带，瓦片不一致时中止复核',()=>{
    expect(zone('cq1')).toBe(32648)
    expect(zone('dl3')).toBe(32651)
    const tiles={'26052-13558':{c:[-35594.94,-6609.04]}}
    expect(origin(tiles,32648).every(Number.isFinite)).toBeTrue()
    expect(()=>origin({...tiles,'26052-13559':{c:[0,0]}},32648)).toThrow('地块平面坐标不一致')
  })

  test('按 GeoTIFF 像元中心插值，无数据和海上空幅为零，边缘取最近值',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'metrogo-elevation-'))
    try{
      await mkdir(join(dir,'fabdem'))
      const image=writeArrayBuffer(new Float32Array([10,20,30,-9999]),{
        width:2,height:2,ModelPixelScale:[.5,.5,0],ModelTiepoint:[0,0,0,121,39,0],
        GeographicTypeGeoKey:4326,GTRasterTypeGeoKey:1,GDAL_NODATA:'-9999',
      })
      await Bun.write(join(dir,'fabdem/38_121.tif'),image)
      function local(lon:number,lat:number):[number,number] {
        const [x,y]=proj4('EPSG:4326','EPSG:32651',[lon,lat])
        return [x,-y]
      }
      const points=[local(121.5,38.5),local(121.1,38.9),local(121.9,38.1),local(122.5,38.5)]
      const terrain=new Terrain(dir)
      const values=await terrain.heights(points,32651,'fabdem')
      expect(Array.from(values)).toEqual([15,10,0,0])
      expect(await terrain.heights(points,32651,'fabdem')).toEqual(values)
    } finally {
      await rm(dir,{recursive:true})
    }
  })
})
