#!/usr/bin/env bun
/** 仅合并该批露天站点重新计算的补植层，保留其余车站和日常驾驶的数据。 */
import {strict as assert} from 'node:assert'
import {join,resolve} from 'node:path'
import {copyFile} from 'node:fs/promises'
import type Report from '../../../docs/chongqing-vegetation.json'

const [input,result]=process.argv.slice(2)
const destination=resolve(result)
assert.notEqual(destination,resolve(import.meta.dir,'../../..'),'只能合并到独立地图副本')
const name='chongqing-vegetation.json'
const official=await Bun.file(resolve(import.meta.dir,'../../../docs',name)).json() as typeof Report
const patch=await Bun.file(join(input,name)).json() as typeof Report
assert.equal(patch.scenes.length,0)
assert.equal(patch.areas.length,114)
assert.deepEqual(patch.types,official.types)
assert.deepEqual(patch.source,official.source)
const changed=new Set<number>()
for(const area of patch.areas){
  const entry=official.areas.findIndex(row=>row.point===area.point)
  assert(entry>=0 && !changed.has(area.point))
  const file=area.point+'.gz'
  await copyFile(join(input,'api','parks',file),join(destination,'public','api','parks',file))
  official.areas[entry]=area
  changed.add(area.point)
}
await Bun.write(join(destination,'docs',name),JSON.stringify(official,null,2)+'\n')
console.log('重建露天站区植被',changed.size)
