#!/usr/bin/env bun
/** 从游戏使用的分栋与架空层取出每一块实际落地的轮廓。上层住宅不能当成横穿街道的墙。 */
import {join,resolve} from 'node:path'
import {gunzipSync,gzipSync} from 'node:zlib'
import {fullTrip} from '../../../src/game/network'
import {Train} from '../../../src/game/train'
import {Track} from '../../../src/world/track'
import {streetFootprints} from './footprints'
import {riverBanks} from '../../../src/world/river-city'
import type {GeoTile} from '../../../src/world/street-projection'

const source=resolve(process.env.METRO_DIR??'public/api','scenes')
const out=resolve(process.argv[2])
const selected=process.argv.slice(3)
const ids=selected.length?selected:[...new Bun.Glob('*.gz').scanSync(source)].map(s=>s.slice(0,-3)).sort()
for(const id of ids){
  const raw=await Bun.file(join(source,id+'.gz')).bytes()
  const {tiles}=JSON.parse(gunzipSync(raw).toString()) as {tiles:Record<string,GeoTile>}
  const water=riverBanks(new Track(new Train('T01',fullTrip(id))).rivers)
  const footprints=streetFootprints(tiles,water)
  await Bun.write(join(out,id+'.sites.gz'),gzipSync(JSON.stringify(footprints)))
  console.log(id,footprints.length,'块独立楼基和室外台地')
}
