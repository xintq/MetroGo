#!/usr/bin/env bun
/** 从蒙皮中挑出站立、行走及过渡时可能接地的鞋底顶点。默认复算，给出新文件名时才写入。 */
import {strict as assert} from 'node:assert'
import {writeFileSync} from 'node:fs'
import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {cast,isChild,isMale} from '../../src/world/cast'
import {footContact,type FootVertices} from '../../src/world/foot-contact'

const output=process.argv[2]
const profiles:Record<string,FootVertices>=output?{}:await Bun.file('src/world/foot-contact.json').json()
const loader=new GLTFLoader()
const vertex=new T.Vector3()
let checked=0,minGap=Infinity,maxGap=-Infinity,standingDifference=0
for(const [index,{model}] of cast.entries()){
  const raw=await Bun.file('public/world/people/'+model+'.glb').arrayBuffer()
  const {scene,animations}=await loader.parseAsync(raw,'')
  const parent=new T.Group()
  parent.position.set(5412,38,-8375)
  parent.rotation.set(.012,-.42,-.017)
  parent.add(scene)
  if(isChild(index))scene.position.y=isMale(index)?-.149:-.126
  const mixer=new T.AnimationMixer(scene)
  const body=scene.getObjectByProperty('isSkinnedMesh',true) as T.SkinnedMesh
  assert((body.material as T.Material).name.startsWith('body'),model+' 缺少身体网格')
  const weights=body.geometry.getAttribute('skinWeight')
  const bones=body.geometry.getAttribute('skinIndex')
  const feet=body.skeleton.bones.map(bone=>/Foot|Toe/.test(bone.name)?bone.name.includes('_L_')?'left':'right':undefined)
  const candidates:FootVertices={left:[],right:[]}
  for(let i=0;i<bones.count;i++){
    for(let j=0;j<4;j++){
      const side=feet[bones.getComponent(i,j)]
      if(weights.getComponent(i,j)<=0 || !side)continue
      candidates[side].push(i)
      break
    }
  }
  const chosen={left:new Set<number>(),right:new Set<number>()}
  const solve=output?undefined:footContact(scene,body,profiles[model])
  const local=new T.Matrix4()
  const stand=mixer.clipAction(animations.find(clip=>clip.name==='Stand')!).play()
  const walk=mixer.clipAction(animations.find(clip=>clip.name==='Walk')!).play()
  stand.paused=walk.paused=true
  function height(side:keyof FootVertices){
    let lowest=Infinity
    const contact:number[]=[]
    for(const i of candidates[side]){
      body.getVertexPosition(i,vertex).applyMatrix4(local)
      if(vertex.y<lowest){
        lowest=vertex.y
        if(output)contact.push(i)
      }
    }
    if(output)for(const i of contact.slice(-2))chosen[side].add(i)
    return lowest
  }
  function sample(phase:number,step:number,blend:number){
    stand.time=phase*stand.getClip().duration
    walk.time=step*walk.getClip().duration
    stand.setEffectiveWeight(1-blend)
    walk.setEffectiveWeight(blend)
    solve?.reset()
    mixer.update(0)
    solve?.apply(1-blend,blend)
    parent.updateMatrixWorld(true)
    local.copy(parent.matrixWorld).invert().multiply(body.matrixWorld)
    const a=height('left'),b=height('right')
    if(!output){
      const lowest=Math.min(a,b)
      if(blend===0)standingDifference=Math.max(standingDifference,Math.abs(a-b))
      minGap=Math.min(minGap,lowest)
      maxGap=Math.max(maxGap,lowest)
      checked++
    }
  }
  const offset=output?0:.337
  for(let i=0;i<96;i++)sample((i+offset)/96,0,0)
  for(let i=0;i<256;i++)sample(0,(i+offset)/256,1)
  // 交错采样两种动作的相位。复核时另选站立姿势和过渡权重。
  for(let i=0;i<96;i++)for(let j=0;j<8;j++){
    sample(((i*19+j*31+offset*87)%101)/101,(i+offset)/96,(j+.25+offset)/8)
  }
  if(output)profiles[model]={left:[...chosen.left].sort((a,b)=>a-b),right:[...chosen.right].sort((a,b)=>a-b)}
  for(const side of ['left','right'] as const){
    const list=profiles[model][side]
    assert(list.length>0 && list.every(i=>candidates[side].includes(i)))
  }
  mixer.stopAllAction()
  mixer.uncacheRoot(scene)
  scene.traverse(obj=>{
    if(!(obj instanceof T.SkinnedMesh))return
    obj.skeleton.dispose()
    obj.geometry.dispose()
    for(const material of [obj.material].flat())material.dispose()
  })
}
assert.equal(Object.keys(profiles).length,cast.length)
if(output)writeFileSync(output,JSON.stringify(profiles)+'\n',{flag:'wx'})
else{
  console.log(JSON.stringify({models:cast.length,checked,minGap,maxGap,standingDifference}))
  assert(minGap>-.001 && maxGap<.004)
  assert(standingDifference<.003)
}
