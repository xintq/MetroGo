import {strict as assert} from 'node:assert'
import {existsSync,realpathSync} from 'node:fs'
import {join,resolve} from 'node:path'

/** 离线重建可以在候选目录内运行。以脚本所在工程的真实目录保护两份日常地图。 */
export function requireMapCopy(folder:string){
  const project=resolve(import.meta.dir,'../../..')
  const target=realpathSync(folder)
  for(const name of ['public','dist']){
    const api=join(project,name,'api')
    for(const part of ['','places','scenes','parks','woodland']){
      const original=join(api,part)
      const output=join(target,part)
      if(existsSync(original) && existsSync(output)){
        assert.notEqual(realpathSync(output),realpathSync(original),'仅能更新独立的地图副本 '+output)
      }
    }
  }
}
