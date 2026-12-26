import { FaceIndex, type Model } from './faces'
import { continuous } from './continuity'
import { verticalRange } from './clearance'

/** 只接受与原行车断面同层的实绘铺装。 */
export function surfaceLevel(index:FaceIndex,x:number,y:number,z:number) {
  const f=index.faces
  for(const id of index.query(x,z,x,z)){
    const a=9*id
    const dx=x-f[a],dz=z-f[a+2]
    const bx=f[a+3]-f[a],bz=f[a+5]-f[a+2]
    const cx=f[a+6]-f[a],cz=f[a+8]-f[a+2]
    const det=bx*cz-bz*cx
    if(Math.abs(det)<1e-7)continue
    const u=(dx*cz-dz*cx)/det,v=(dz*bx-dx*bz)/det
    if(u<-.00001 || u>1.00001 || v<-.00001 || u+v>1.00001)continue
    const level=f[a+1]+u*(f[a+4]-f[a+1])+v*(f[a+7]-f[a+1])
    if(Math.abs(level-y)<2.4)return level
  }
  return NaN
}

export function inspectLanes(paving:FaceIndex,lanes:Float64Array,models:Model[]) {
  // 断面依次记录道路编号、车道、里程、中心 XYZ、车身横向半宽向量、车高。
  if(lanes.length%9)throw new Error('车道断面不完整')
  const count=lanes.length/9
  const indices=new Uint32Array(count)
  const owners=new Uint32Array(count)
  let segments=0,tracks=0
  for(let i=0;i<count;i++){
    const n=i*9
    if(!i || lanes[n]!==lanes[n-9] || lanes[n+1]!==lanes[n-8])tracks++
    else{
      owners[segments]=tracks-1
      indices[segments++]=i-1
    }
  }
  if(!segments)throw new Error('没有可供连续核查的车道')
  const traces={segments:0,pieces:0,missing:0,steps:0,sharp:0,maximum:[0,0,0],samples:[] as number[][]}
  const wheelContact={points:count*3,missing:0,samples:[] as number[][],traces}
  const heights=new Float64Array(count*3)
  const positions=new Float64Array(segments*6)
  for(const [column,offset] of [0,-.79,.79].entries()){
    for(let i=0;i<count;i++){
      const n=i*9
      const x=lanes[n+3]+offset*lanes[n+6],y=lanes[n+4],z=lanes[n+5]+offset*lanes[n+7]
      const level=surfaceLevel(paving,x,y,z)
      heights[3*i+column]=Number.isFinite(level)?level:y
      if(!Number.isFinite(level)){
        wheelContact.missing++
        if(wheelContact.samples.length<8)wheelContact.samples.push([lanes[n],lanes[n+1],lanes[n+2],offset,x,y,z])
      }
    }
    for(let i=0;i<segments;i++){
      for(let end=0;end<2;end++){
        const n=9*(indices[i]+end),k=6*i+3*end
        positions[k]=lanes[n+3]+offset*lanes[n+6]
        positions[k+1]=lanes[n+4]
        positions[k+2]=lanes[n+5]+offset*lanes[n+7]
      }
    }
    const result=continuous(positions,owners.subarray(0,segments),indices.subarray(0,segments),paving)
    for(const key of ['segments','pieces','missing','steps','sharp'] as const)traces[key]+=result[key]
    for(let j=0;j<3;j++)traces.maximum[j]=Math.max(traces.maximum[j],result.maximum[j])
    for(const [,row,gap,step,slope] of result.samples.slice(0,12-traces.samples.length)){
      const n=9*row
      traces.samples.push([lanes[n],lanes[n+1],lanes[n+2],offset,gap,step,slope])
    }
  }
  if(traces.segments!==3*(count-tracks))throw new Error('车道之间有意外连线或漏测')
  const traffic=obstructions(lanes,heights,indices.subarray(0,segments),models)
  return {wheelContact,traffic}
}

/** 以实测轮迹高程外推车身两边，在相邻断面间构造两个三角形，不跨到另一条车道。 */
function obstructions(lanes:Float64Array,heights:Float64Array,indices:Uint32Array,models:Model[]){
  const points=lanes.length/9
  const sides=new Float64Array(points*6)
  const roofs=new Float64Array(points)
  for(let i=0;i<points;i++){
    const n=i*9,k=i*3
    const center=(heights[k+1]+heights[k+2])*.5
    const tilt=(heights[k+2]-heights[k+1])*(.5/.79)
    roofs[i]=lanes[n+8]+Math.abs(tilt)+Math.abs(heights[k]-center)
    for(let s=0;s<2;s++){
      const sign=s===0?1:-1,start=i*6+s*3
      sides[start]=lanes[n+3]+sign*lanes[n+6]
      sides[start+1]=Math.min(center+sign*tilt,heights[k])
      sides[start+2]=lanes[n+5]+sign*lanes[n+7]
    }
  }
  const faces=new Float64Array(indices.length*18)
  const order=[0,1,2,2,1,3]
  for(let i=0;i<indices.length;i++)for(let k=0;k<6;k++){
    const from=indices[i]*6+order[k]*3,to=i*18+k*3
    for(let j=0;j<3;j++)faces[to+j]=sides[from+j]
  }
  const corridors=new FaceIndex(faces)
  let objects=0
  const contacts:number[][]=[]
  for(const {data,kind} of models){
    if(kind<2 || kind>4)continue
    objects+=data.length/16
    const affected=new Map<number,number[]>()
    for(const [id,face,low,high,area] of verticalRange(data,kind,corridors,4)){
      const section=indices[face>>1]
      if(low>roofs[section] || high<.08 || (affected.get(id)?.[5]??0)>=area)continue
      const n=section*9,k=id*16
      const size=[0,4,8].map(j=>Math.hypot(data[k+j],data[k+j+1],data[k+j+2]))
      affected.set(id,[lanes[n],lanes[n+1],lanes[n+2],low,high,area,data[k+12],data[k+13],data[k+14],...size,kind])
    }
    for(const row of affected.values())contacts.push(row)
  }
  contacts.sort((a,b)=>b[5]-a[5])
  return {lanes:points-indices.length,samples:points,objects,blocked:contacts.length,examples:contacts.slice(0,24)}
}
