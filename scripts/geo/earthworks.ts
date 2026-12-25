#!/usr/bin/env bun
/** 路堑、站房、遮雨廊与桥孔分别编码。两个文件参数用来离线编译，省略参数核对成品。 */
import {strict as assert} from 'node:assert'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'
import {byId} from '../../src/game/network'
import {carLength} from '../../src/world/vehicle-layout'

type Range=[number,number]
type SourceSpan=[number,number,number[]]
interface Reference {cuttings:SourceSpan[];covers:SourceSpan[];passages:SourceSpan[]}
interface Profile {
  at:number[]
  h:number[]
  drop:number[]
  sections:Range[]
  cuttings?:Range[]
  canopies?:Range[]
}
const root=process.env.METRO_DIR??'public/api'
const [input,output]=process.argv.slice(2)
const onlyApproaches=process.argv.includes('--approaches')
const onlySlopes=process.argv.includes('--paired-slopes')
const onlyCovers=process.argv.includes('--covers')
assert(!!input===!!output,'请同时提供原始纵断面和新的输出文件名')
const profiles=JSON.parse(readFileSync(input??join(root,'tracks.json'),'utf8')) as Record<string,Profile>
const inventory=join(import.meta.dir,'bridge-inventory.json.gz')
const references=JSON.parse(gunzipSync(readFileSync(inventory)).toString()) as Record<string,Reference>

// 路堑两端与站房内的轨顶高程。以模拟地形和现有道路为约束，并非工程设计标高。
// 低位单轨需容纳走行梁，车站范围保持平坡，端部接入相邻的上桥坡段。
type Grade={low?:[number,number,number][];high?:[number,number,number][]}
const approachLimits:Record<string,Grade>={
  cq2:{high:[[8176,8230,325.25],[8243,8260,324.35]]},
  cq3:{high:[[32270,32342,297.35],[32369,32401,297.74],[32454,32476,300.55]]},
}
const limits:Record<string,Grade>={
  cq2:approachLimits.cq2,
  cq3:{high:[...approachLimits.cq3.high!,[37135,37465,285.73],[37490,37510,286.52]]},
  // 向家岗至龙凤溪。两片人工边坡都朝轨道降低，坡顶地形约 306 至 308 米。
  // 只调整两端隧道内的接坡和中间明挖段，兰海高速上方的梁面保持原高程。
  cq6:{high:[[47108.4,47136,303.98],[47136,47230.3,304.24]]},
  cqloop:{high:[[33504,33958,247.85]]},
  cq9:{
    high:[[17843,17863,207.42],[17953,17973,205.47],[39152,39284,329.14],[39354,39480,330.63]],
    low:[[4633,4642,261.4]],
  },
  cqjt:{low:[[7829,7847,292.73],[8150,8168,304.88],[10486,10519,340.92],[10970,11026,358.36],[11118,11153,363.24]]},
}

// 这两处从洞口到第一段架空走行梁之间，前窗实拍清楚显示下沉挡墙和连续的混凝土底板。
// 结束位置取两股运营关系中较早的桥头，保留地图上标明的全部架空段。
const lowBeams:Record<string,Range>={
  cq2:[8217.9,8334],cq3:[32288.7,32474],
}

// 轨道本身没有单列 cutting。方向相反的 555489372 与 555489373
// 位于双线两侧，低侧朝内，端点连接两端洞口的 555489375 和 555489376。
const pairedSlopes:Record<string,Range>={cq6:[47108.4,47230.3]}

// 丛岩寺两侧以及鹅公岩大桥东端的顶棚没有独立的 covered 标签。
// 里程据卫星影像估算。顶棚只改变雨雪遮挡和可见结构，不会把桥面改成隧道。
const additionalCovers:Record<string,Range>={
  // 悦港大道至椿萱大道两洞之间的白色长顶。沿双线共用桥面收口，保留跨溪的桥墩。
  cq5:[1529,1644.5],
  cq9:[37871,38741],cqloop:[34272,34577],
}

function adjust(id:string,profile:Profile,levels:Grade){
  const line=byId[id]
  const {h,drop,at}=profile
  const head=at.at(-1)!
  const step=head/(h.length-1)
  const half=carLength(line)*line.cars*.5+24
  const rate=line.kind==='monorail'?.05:.0378
  const ramp=rate*step
  const flat=h.map((_,i)=>at.some(station=>Math.abs(i*step-station)<half))
  const heights=h.map(cm=>cm*.01)
  const limit=(values:[number,number,number][],sign:number)=>{
    const boundary=h.map((_,i)=>{
      const s=i*step
      return Math.max(...values.map(([a,b,y])=>{
        return s>=a-step*.5 && s<=b+step*.5?sign*y:-Infinity
      }))
    })
    for(let i=1;i<h.length;i++)boundary[i]=Math.max(boundary[i],boundary[i-1]-(flat[i]?0:ramp))
    for(let i=h.length-2;i>=0;i--)boundary[i]=Math.max(boundary[i],boundary[i+1]-(flat[i]?0:ramp))
    for(let i=0;i<heights.length;i++)heights[i]=sign*Math.max(sign*heights[i],boundary[i])
  }
  if(levels.high)limit(levels.high,-1)
  if(levels.low)limit(levels.low,1)
  const touched=heights.map((y,i)=>Math.abs(y-h[i]*.01)>.00001)
  // 变坡点短竖曲线，保护与本次路堑无关的原始高程。
  for(let pass=0;pass<6;pass++){
    const prev=heights.slice()
    for(let i=1;i<heights.length-1;i++)heights[i]=(prev[i-1]+2*prev[i]+prev[i+1])*.25
  }
  let first=Infinity,last=-Infinity,min=0,max=0
  for(let i=0;i<h.length;i++){
    if(!touched.slice(Math.max(0,i-6),i+7).some(Boolean))continue
    // 保持上一座跨路桥的梁端及隧道前两个采样点不变。
    if(pairedSlopes[id] && i*step<46900)continue
    const diff=Math.round(heights[i]*100)-h[i]
    if(!diff)continue
    h[i]+=diff
    drop[i]+=Math.round(diff*.1)
    if(pairedSlopes[id])drop[i]=Math.max(16,drop[i])
    first=Math.min(first,i)
    last=Math.max(last,i)
    min=Math.min(min,diff)
    max=Math.max(max,diff)
  }
  console.log(id,'起止',Math.round(first*step),Math.round(last*step),'米，轨顶变化',min/100,max/100)
}

let cuts=0,covers=0
for(const [id,reference] of Object.entries(references)){
  const profile=profiles[id]
  const asRange=([a,b]:SourceSpan):Range=>[a,b]
  const cuttings=reference.cuttings.map(asRange)
  const slope=pairedSlopes[id]
  if(slope){
    const [from,to]=slope
    const index=profile.sections.findIndex(([s])=>s===from)
    assert(index>0 && profile.sections[index-1][1]===0,id+' 路堑前方应为隧道')
    assert.deepEqual(profile.sections[index+1],[to,0],id+' 路堑后方应为隧道')
    if(output)profile.sections[index][1]=2
    assert.equal(profile.sections[index][1],2,id+' 两座隧道间缺少露天路基')
    cuttings.push(slope)
    cuttings.sort(([a],[b])=>a-b)
  }
  const approach=lowBeams[id]
  if(approach){
    const [from,to]=approach
    const i=profile.sections.findIndex(([s])=>s===from)
    assert(i>0 && profile.sections[i-1][1]===0,id+' 低位梁前方应为隧道')
    if(output && profile.sections[i][1]===1){
      profile.sections[i][1]=2
      profile.sections.splice(i+1,0,[to,1])
    }
    assert.deepEqual(profile.sections.slice(i,i+2),[[from,2],[to,1]],id+' 低位梁和高架分界')
    cuttings.push(approach)
    cuttings.sort(([a],[b])=>a-b)
  }
  // 站房参与 covered 和 building_passage 的记录只计一次，地下通道由隧道本身遮雨。
  const canopies:Range[]=[]
  const covered:Range[]=[...reference.covers,...reference.passages].map(asRange)
  if(additionalCovers[id])covered.push(additionalCovers[id])
  covered.sort(([a],[b])=>a-b)
  for(const [a,b] of covered){
    if(id==='cq9' && a===39136){
      canopies.push([39384,b])
      continue
    }
    const previous=canopies.at(-1)
    if(previous && a<=previous[1])previous[1]=Math.max(previous[1],b)
    else canopies.push([a,b])
  }
  if(output){
    if(cuttings.length)profile.cuttings=cuttings
    if(canopies.length)profile.canopies=canopies
    const grade=onlyApproaches?approachLimits[id]:limits[id]
    if(!onlyCovers && grade && (!onlySlopes || slope))adjust(id,profile,grade)
  }
  assert.deepEqual(profile.cuttings??[],cuttings,id+' 路堑与底图不一致')
  assert.deepEqual(profile.canopies??[],canopies,id+' 遮雨廊与底图不一致')
  if(limits[id]){
    const step=profile.at.at(-1)!/(profile.h.length-1)
    for(const [a,b,y] of limits[id].high??[]){
      for(const s of [a,b]){
        const actual=profile.h[Math.round(s/step)]*.01
        assert(actual<=y+.41,id+' 路堑纵断面过高 '+s+' '+actual)
      }
    }
    for(const [a,b,y] of limits[id].low??[]){
      for(const s of [a,b])assert(profile.h[Math.round(s/step)]*.01>=y-.41,id+' 路堑纵断面过低 '+s)
    }
  }
  covers+=canopies.length
  cuts+=cuttings.length
}
console.log('路堑',cuts,'段，独立遮雨廊及站房',covers,'段')
if(output)writeFileSync(output,JSON.stringify(profiles),{flag:'wx'})
