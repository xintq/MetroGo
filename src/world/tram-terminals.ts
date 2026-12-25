import type {Track} from './track'
import {terminalReach} from '../game/rail-limits'
export {terminalReach}

export interface TerminalModel {
  vertices:number[] // XYZ 毫米
  faces:number[]
  sides:number[] // 两点编号、各自的路肩深度（毫米）
  edge:number[] // 到路缘的距离（毫米）
  curbs:number[] // 草坡、分隔岛一侧的有向边
  guides:number[] // 到左右车道的有向横距和并入原路时的标线强度，千分之一
  step:number
  lanes:number[][] // 从站心朝外看，先左后右。每个断面一组 XYZ 毫米和横坡毫弧度
}

export interface TramEnd {
  model:TerminalModel
  distance:number
  cut:number
  outward:-1|1
}

type Plans=Record<string,TerminalModel>
const resource=new URL('./tram-terminals.json',import.meta.url)
let models:Plans|undefined
let loading=false
let retryAt=0

// 离线工具与浏览器读取同一份数据。Vite 把文件单独发布，地铁和单轨不下载电车接线。
if(typeof document==='undefined')models=await Bun.file(resource).json()

export function prepareTramEnds(){
  if(models)return true
  if(loading || performance.now()<retryAt)return false
  loading=true
  void fetch(resource).then(async response=>{
    if(!response.ok)throw Error('HTTP '+response.status)
    const table:Plans=await response.json()
    for(const id of ['dl201','dl202'])for(const direction of ['+','-'])for(const end of [0,1]){
      const segment=table[id+direction+end]
      if(!(segment?.step>0) || segment.lanes.length!==2 || !segment.faces.length)throw Error('缺少接线路面')
    }
    models=table
  }).catch(error=>{
    retryAt=performance.now()+2000
    console.warn('电车终点数据未能载入，稍后重试',error)
  }).finally(()=>{loading=false})
  return false
}

export function streetKey(track:Track){
  return track.line.id+(track.stops[0].at<track.stops.at(-1)!.at?'+':'-')
}

/** 区间练习和短交路仍以全线的物理终点作为接街位置。cut 是街道内最后一个完整的两米断面。 */
export function tramEnds(track:Track,plans:Plans|undefined=models){
  if(!plans)throw Error('电车街道尚未载入')
  const key=streetKey(track)
  const limit=track.line.stations.at(-1)!.at
  const forward=track.distanceAt(0)<track.distanceAt(limit)
  function end(outward:-1|1):TramEnd {
    const first=forward===(outward===-1)
    const distance=track.distanceAt(first?-terminalReach:limit+terminalReach)
    const cut=outward*Math.floor(outward*distance/2)*2
    return {model:plans![key+(first?0:1)],distance,cut,outward}
  }
  return {first:end(-1),last:end(1)}
}

/** stationOffset 沿电车行驶里程计。机动车驶出站外时，模型局部 +X 与路面采样的右法线相反。 */
export function terminalLanePoint(end:TramEnd,stationOffset:number,direction:number){
  const side=end.outward*direction
  const samples=end.model.lanes[side>0?1:0]
  const meter=(stationOffset-end.distance)*end.outward/end.model.step
  const index=Math.max(0,Math.min(samples.length/4-2,Math.floor(meter)))
  const fraction=meter-index
  const sample=(column:number)=>{
    const k=index*4+column
    return (samples[k]+(samples[k+4]-samples[k])*fraction)*.001
  }
  return {x:sample(0),y:sample(1),z:sample(2),roll:-side*sample(3)}
}
