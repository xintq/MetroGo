/** 对照离线裁切时的顶点、坡面索引和树根，按地块名排序，不依赖文件内字典顺序。 */
import {strict as assert} from 'node:assert'
import {expandRoadBanks,type StreetPlan} from '../../../src/world/road-plan'

export function bankSignature(plan:StreetPlan){
  const hash=new Bun.CryptoHasher('sha256')
  let strips=0,faces=0,plants=0
  for(const key of Object.keys(plan.sites??{}).sort()){
    const verges=plan.sites![key].portalGround?.verges
    for(const rows of verges??[]){
      const actual=expandRoadBanks({xyz:[],soil:[],walls:[],casing:[],plants:[],verges:[rows]})
      const positions=new Float32Array(actual.xyz.length/2)
      for(let j=0;j<actual.xyz.length;j+=6){
        const k=j/2
        positions[k]=actual.xyz[j]*.001
        positions[k+1]=actual.xyz[j+1]*.001
        positions[k+2]=actual.xyz[j+2]*.001
      }
      assert.equal(actual.soil.length,(rows.length/10-1)*24)
      hash.update(positions)
      hash.update(Uint32Array.from(actual.soil))
      hash.update(Uint32Array.from(actual.plants))
      strips++
      faces+=actual.soil.length/3
      plants+=actual.plants.length
    }
  }
  return {strips,faces,plants,meshSHA256:strips?hash.digest('hex'):undefined}
}
