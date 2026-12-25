import type { InstancedMesh,Scene } from 'three'
import { strict as assert } from 'node:assert'
import type { Track } from '../src/world/track'
import {BLOCK} from '../src/world/infrastructure'

export interface BridgeRun {
  before:number
  first:number
  last:number
  after:number
  samples:number
}
export interface RunSamples {
  snapshots:number
  maxStep:number
  runs:BridgeRun[]
}
export interface DrawSamples extends RunSamples {
  farthest:number
  structure?:string
  states:{at:number;kind:string}[]
  disconnected:number
  hidden:number
  decks:Record<string,{first:number;last:number;draws:number;triangles:number}>
}
interface InspectPage {
  __THREE_DEVTOOLS__:EventTarget
  bridgeFrames:DrawSamples
}

/** 在页面脚本之前注册 Three.js 场景检查器。忽略倒影、雨刮和预编译，只统计主相机已绘制的帧。 */
export function observeBridges(line:string){
  const host=window as unknown as InspectPage
  const registry=host.__THREE_DEVTOOLS__=new EventTarget()
  const stats:DrawSamples={snapshots:0,maxStep:0,runs:[],states:[],farthest:0,disconnected:0,hidden:0,decks:{}}
  const watched=new WeakSet()
  const inspected=new WeakSet()
  const sections=new WeakSet()
  const profiles=new WeakSet()
  function deckBlock(mesh:InstancedMesh){
    if(!mesh.isMesh || sections.has(mesh))return
    sections.add(mesh)
    if(line==='dl202'){
      const street=mesh.parent
      const block=street?.parent
      if(!block || block.userData.tramSurface!==street || mesh.isInstancedMesh)return
      const geometry=mesh.geometry
      if(!geometry.index || !geometry.hasAttribute('color'))return
      const independent=mesh.name==='电车铺装和防护边线'
      const xyz=geometry.getAttribute('position')
      const normal=geometry.getAttribute('normal')
      // 检查独立电车桥的底板，或横贯两侧道路的公铁合用桥面。
      for(let i=0;i<geometry.index.count;i+=3){
        const a=geometry.index.getX(i)
        if(independent && normal.getY(a)>-.97)continue
        for(let j=1;j<=2;j++){
          const b=geometry.index.getX(i+j)
          const width=Math.hypot(xyz.getX(a)-xyz.getX(b),xyz.getZ(a)-xyz.getZ(b))
          if(width>(independent?10:20))return block.userData.trackStart
        }
      }
      return
    }
    const start=mesh.parent?.userData.trackStart
    if(!Number.isFinite(start) || !mesh.isInstancedMesh || mesh.geometry.type!=='BoxGeometry')return
    const data=mesh.instanceMatrix.array
    for(let i=0;i<mesh.count*16;i+=16){
      const height=Math.hypot(data[i+4],data[i+5],data[i+6])
      if(Math.abs(height-.61)>.0001 && Math.abs(height-1.469)>.0001)continue
      const width=Math.hypot(data[i],data[i+1],data[i+2])
      const beam=Math.abs(height-1.469)<.0001 && Math.abs(width-.849)<.0001
      if(beam || (width>4.8 && Math.abs(height-.61)<.0001))return start
    }
  }
  function twinPlatform(obj:InstancedMesh){
    if((line!=='cq18' && line!=='cq6' && line!=='cq6b') || !obj.isInstancedMesh || inspected.has(obj))return false
    inspected.add(obj)
    if(obj.geometry.type!=='BoxGeometry')return false
    // 金鳌山和刘家坪各有两面长 142 米的雨棚，须在同一批次内找到两面。
    const data=obj.instanceMatrix.array
    const width=line==='cq18'?13.22:14.65
    let roofs=0
    for(let i=0;i<obj.count*16;i+=16){
      if(Math.abs(Math.abs(data[i])-width)<.015 && Math.abs(Math.abs(data[i+5])-.24)<.01 &&
        Math.abs(Math.abs(data[i+10])-142)<.015)roofs++
    }
    return roofs===2
  }
  // 向家岗的直立挡墙和双洞的网格护坡是两类构件。按实际墙板和压顶尺寸辨认同批绘制的双侧挡墙。
  function sideStructure(mesh:InstancedMesh){
    if((line!=='cq6' && line!=='cq5') || !mesh.isInstancedMesh || mesh.geometry.type!=='BoxGeometry' || profiles.has(mesh))return
    profiles.add(mesh)
    if(!Number.isFinite(mesh.parent?.userData.trackStart))return
    const data=mesh.instanceMatrix.array
    let walls=0,caps=0
    for(let i=0;i<mesh.count*16;i+=16){
      const width=Math.hypot(data[i],data[i+1],data[i+2])
      // 5 号线双轨顶板宽 11.39 米，辨别实际顶板，排除洞口拱肩和站台雨棚。
      if(line==='cq5'){
        if(Math.abs(width-11.39)>.001)continue
        const height=Math.hypot(data[i+4],data[i+5],data[i+6])
        const length=Math.hypot(data[i+8],data[i+9],data[i+10])
        if(Math.abs(height-.22)<.001 && Math.abs(length-4.416)<.15)return 'roof:cq5'
        continue
      }
      if(Math.abs(width-.61)>.001 && Math.abs(width-.84)>.001)continue
      const height=Math.hypot(data[i+4],data[i+5],data[i+6])
      if(Math.abs(width-.61)<.001 && height>5.95 && height<7.12)walls++
      if(Math.abs(width-.84)<.001 && Math.abs(height-.19)<.001)caps++
    }
    if(walls>=2 && walls===caps && walls%2===0)return 'walls:cq6'
  }
  let scanned=-Infinity
  host.bridgeFrames=stats
  let last=0
  let active:BridgeRun|undefined
  registry.addEventListener('observe',event=>{
    const scene=(event as CustomEvent<Scene>).detail
    if(!scene.isScene)return
    // 直接统计桥面网格被主相机提交的绘制次数。仅在推进到新位置时寻找新地块。
    const prepare=scene.onBeforeRender
    scene.onBeforeRender=function(renderer,scene,camera,...args){
      prepare.call(this,renderer,scene,camera,...args)
      if(renderer.getRenderTarget() || renderer.domElement.id!=='world')return
      const route=scene.children.find(child=>child.userData.line===line)
      if(!route || route.userData.position-scanned<20 && stats.snapshots>20)return
      scanned=route.userData.position
      route.traverseVisible(obj=>{
        if(watched.has(obj))return
        const ways=obj.userData.railBridge
        const turnout=obj.userData.turnout
        const river=obj.userData.riverBridge
        const slope=obj.name==='洞口覆土和路堑护坡'
        const extra=sideStructure(obj as InstancedMesh)
        const twin=twinPlatform(obj as InstancedMesh)
        const start=deckBlock(obj as InstancedMesh)
        if(!Array.isArray(ways) && !river && !slope && !extra && !twin && !turnout && start===undefined)return
        watched.add(obj)
        const key=start!==undefined?'block:'+start:turnout?'turnout:'+turnout:
          twin?'platform:'+line:slope?'slope:'+line:river?'river:'+river:extra??ways.join('-')
        const previous=obj.onAfterRender
        obj.onAfterRender=function(driver,world,eye,geometry,...details){
          previous.call(this,driver,world,eye,geometry,...details)
          if(driver.getRenderTarget() || driver.domElement.id!=='world')return
          const d=route.userData.position
          const record=stats.decks[key]??={first:d,last:d,draws:0,triangles:(geometry.index?.count??0)/3}
          record.draws++
          record.last=d
          if(extra && key!==extra){
            const surface=stats.decks[extra]??={first:d,last:d,draws:0,triangles:record.triangles}
            surface.draws++
            surface.last=d
          }
        }
      })
    }
    const render=scene.onAfterRender
    scene.onAfterRender=function(renderer,scene,camera,...args){
      render.call(this,renderer,scene,camera,...args)
      if(renderer.getRenderTarget() || renderer.domElement.id!=='world')return
      const route=scene.children.find(child=>child.userData.line===line)
      if(!route)return
      const {position,structure,connected}=route.userData
      if(!Number.isFinite(position) || position+100<stats.farthest)return
      stats.snapshots++
      if(stats.structure!==structure)stats.states.push({at:position,kind:structure})
      stats.structure=structure
      stats.farthest=Math.max(stats.farthest,position)
      stats.maxStep=Math.max(stats.maxStep,position-last)
      if(!connected)stats.disconnected++
      if(structure==='elevated'){
        if(!route.visible || !route.children[0]?.visible)stats.hidden++
        if(!active){
          active={before:last,first:position,last:position,after:position,samples:0}
          stats.runs.push(active)
        }
        active.last=active.after=position
        active.samples++
      }else if(active){
        active.after=position
        active=undefined
      }
      last=position
    }
  })
}

export function readBridgeFrames(){
  return (window as unknown as InspectPage).bridgeFrames
}

/** 按行车里程独立列出应出现的桥面板区块，与主相机的真实网格提交比较。 */
export function verifyDeckBlocks(spans:{start:number;end:number}[],decks:DrawSamples['decks'],label:string){
  const blocks=new Set<number>()
  let submissions=0
  for(const span of spans){
    for(let start=Math.floor(span.start/BLOCK)*BLOCK;start<span.end;start+=BLOCK){
      const row=decks['block:'+start]
      const entry=Math.max(start,span.start)
      const end=Math.min(start+BLOCK,span.end)
      const name=label+' 高架 '+entry+' 至 '+end+' 米'
      assert(row && row.draws && row.triangles,name+' 未绘制桥面或走行梁网格')
      assert(row.first<end+1 && row.last>=entry-30,name+' 驶近时桥面未显示')
      if(!blocks.has(start))submissions+=row.draws
      blocks.add(start)
    }
  }
  return {blocks:blocks.size,submissions}
}

/** 与每米复算的线路结构比较，短跨缺帧也会报错。桥头应落在两次采样之间。 */
export function verifyBridgeRuns(track:Track,record:RunSamples,label:string){
  const expected:[number,number][]=[]
  for(let i=0;i<track.length;i++){
    if(track.environment(i+.5)!=='elevated')continue
    if(expected.at(-1)?.[1]===i)expected.at(-1)![1]++
    else expected.push([i,i+1])
  }
  assert(record.snapshots>0,label+' 没有有效采样')
  assert.equal(record.runs.length,expected.length,label+' 缺少完整桥段 '+JSON.stringify(expected))
  let count=0
  const result=record.runs.map(({first,last,before,after,samples},i)=>{
    const [start,end]=expected[i]
    const key=label+' 高架 '+start+'—'+end+' 米'
    assert(samples>0 && first<=last,key+' 无行驶记录')
    assert(before<=start+1 && first>=start-1 && first<end+1,key+' 上桥位置不符')
    assert(after>=end-1 && last<=end+1 && last>start-1,key+' 下桥位置不符')
    assert(track.environment(first)==='elevated' && track.environment(last)==='elevated',key+' 采样不在桥上')
    count+=samples
    return {start,end,first:+first.toFixed(2),last:+last.toFixed(2),samples}
  })
  return {samples:record.snapshots,maxStep:+record.maxStep.toFixed(2),onBridge:count,spans:result}
}
