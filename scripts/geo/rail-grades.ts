#!/usr/bin/env bun
/** 三层交叉的游戏纵断面。水平轨迹、站距和进出隧道的位置保持不变。
 * 省略参数时检查游戏地图，传入原始 tracks.json 和输出文件名时才重新接坡。 */
import {strict as assert} from 'node:assert'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {byId} from '../../src/game/network'
import {carLength} from '../../src/world/vehicle-layout'

interface Profile { at:number[]; h:number[]; drop:number[] }
// 本线测绘里程、最低轨顶高程和两侧保持该高程的距离。按下层桥、道路和本线梁底推算。
const liujia:Record<string,[number,number,number][]>={
  // 同一车站的四股道保持等高。北端地面通道和水库旁道路的最高铺装约 233.2 米。
  cq6:[[4832,240.1,116]],
  cq6b:[[0,240.1,116]],
}
// 大堰单轨接线从锦龙路上跨，再从 2 号线下穿。只调整与这一层有关的正线纵坡。
const dayan:Record<string,[number,number,number][]>={
  cq2:[[13032,271.65,38]],
}
const liujiaExit:Record<string,[number,number,number][]>={
  cq6:[[5001,242.12,9],[5060,243.44,10]],
}
const levels:Record<string,[number,number,number][]>={
  sy3:[[4196,45.55,20]],
  qd13:[[43375,20.71,80],[43585,20.56,85],[43770,20.16,0]],
  cq1:[[28679,306.64,72],[28890,306.46,107]],
  cq2:[...dayan.cq2,[25710,294.86,22],[25605,294.42,39]],
  cq4:[[21502,226.41,28],[21686,226.72,35]],
  cq6:[...liujia.cq6,...liujiaExit.cq6],
  cq6b:[...liujia.cq6b,[451,244,56]],
  cqjt:[[698,253.55,25],[6538,272.3,19]],
}
const [input,output]=process.argv.slice(2)
assert(!!input===!!output,'请同时提供原始纵断面和新的输出文件名')
const file=input??join(process.env.METRO_DIR??'public/api','tracks.json')
const profiles=JSON.parse(readFileSync(file,'utf8')) as Record<string,Profile>
const cover=process.argv.includes('--liujia-cover')
const selected=cover?{}:process.argv.includes('--liujiaping')?liujia:process.argv.includes('--dayan')?dayan:
  process.argv.includes('--depot')?liujiaExit:levels
for(const [id,pads] of Object.entries(selected)){
  const profile=profiles[id]
  const route=byId[id]
  const initial=profile.h.map(cm=>cm*.01)
  const step=profile.at.at(-1)!/(initial.length-1)
  const gradient=route.kind==='monorail'?.052:route.city==='cq'?.0378:.033
  const ramp=gradient*step
  const platform=route.cars*carLength(route)*.5+41
  const flat=initial.map((_,i)=>profile.at.some(at=>Math.abs(i*step-at)<platform))
  const floor=initial.map((_,i)=>Math.max(...pads.map(([center,height,radius])=>{
    const distance=Math.max(0,Math.abs(center-i*step)-radius)
    return height+1.52*ramp-gradient*distance
  })))
  // 从控制点分别向前后传播，站台范围保持水平。
  for(let i=1;i<floor.length;i++)floor[i]=Math.max(floor[i],floor[i-1]-(flat[i]?0:ramp))
  for(let i=floor.length-2;i>=0;i--)floor[i]=Math.max(floor[i],floor[i+1]-(flat[i]?0:ramp))
  const curve=floor.map((v,i)=>Math.max(initial[i],v))
  for(let pass=0;pass<6;pass++){
    const before=curve.slice()
    for(let i=1;i<curve.length-1;i++)curve[i]=(before[i-1]+2*before[i]+before[i+1])*.25
  }
  let maxRise=0,maxSlope=0
  for(let i=pads.some(row=>row[0]===0)?0:1;i<curve.length-1;i++){
    const at=i*step
    if(!pads.some(([center])=>Math.abs(at-center)<810) || floor[i]<initial[i]-4*ramp)continue
    // 单独重算刘家坪出口时不重复平滑已和东站支线校准的站台及另一端引桥。
    if(selected===liujiaExit && at<4905)continue
    const cm=Math.round(curve[i]*100)
    if(output && cm>profile.h[i]){
      const rise=cm-profile.h[i]
      maxRise=Math.max(maxRise,rise)
      profile.h[i]=cm
      profile.drop[i]+=Math.round(rise*.1)
    }
    if(i>0)maxSlope=Math.max(maxSlope,Math.abs(profile.h[i]-profile.h[i-1])*.01/step)
  }
  for(const [center,height] of pads){
    const i=Math.round(center/step)
    assert(profile.h[i]*.01>=height,id+' 多层交叉轨顶过低 '+center)
  }
  assert(maxSlope<=gradient+.0011,id+' 交叉附近接坡过陡 '+maxSlope)
  console.log(id,pads.length,'个控制点，最大坡度',+(maxSlope*1000).toFixed(2),'‰',output?'最大抬升 '+maxRise/100+' 米':'')
}
// 出入段线在最上方，中间是 810483252，正线已进入山体。向洞内接回原坡度，
// 给地面道路留下连续顶板，不能把公路压进隧道，也不能把它抬进车场引桥。
if(cover || !output){
  const rail=profiles.cq6
  const step=rail.at.at(-1)!/(rail.h.length-1)
  let lower=rail.h.map((cm,i)=>Math.min(cm,24815+3.72*Math.abs(i*step-5453)))
  for(let pass=0;pass<4;pass++){
    const previous=lower
    lower=lower.map((v,i)=>i>0 && i+1<lower.length?(previous[i-1]+2*v+previous[i+1])*.25:v)
  }
  if(cover && output)for(let i=0;i<lower.length;i++){
    if(i*step<5320 || i*step>5780)continue
    const cm=Math.round(lower[i])
    if(cm>=rail.h[i])continue
    rail.drop[i]=Math.max(16,rail.drop[i]-Math.round((rail.h[i]-cm)*.1))
    rail.h[i]=cm
  }
  for(let i=1;i<rail.h.length;i++){
    if(Math.abs(i*step-5453)>360)continue
    assert(Math.abs(rail.h[i]-rail.h[i-1])<=step*3.90,'刘家坪洞口接坡过陡')
  }
  assert(rail.h[Math.round(5453/step)]<=24900,'刘家坪洞顶与道路冲突')
}
if(output)writeFileSync(output,JSON.stringify(profiles),{flag:'wx'})
