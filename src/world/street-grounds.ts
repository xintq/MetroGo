import * as T from 'three'
import {Batch,paint,randomSeed,type Materials,type XYZ} from './primitives'
import {parkedVehicles,parkingSurface,terraceRailing,type Bay,type ParkedCar} from './parking'

/** X、Z 沿用路口的 1/256 米网格，Y 为毫米。rim 只保存边界边号和两个落地点的毫米标高。 */
interface GroundPatch {
  vertices:number[]
  faces:number[]
  grade:number
  rim?:number[]
  plane?:number[]
  fill?:number
}

export interface StreetGround extends GroundPatch {
  way:number
  street:number
  kind:'parking'|'soccer'|'basketball'|'tennis'|'badminton'|'volleyball'|'walk'
  frame:[number,number,number,number,number,number] // 中点、沿长边的单位向量、长宽，单位米
  goals?:number[]
  ends?:number[] // 连接两条街道的步道沿线节点，单位米
  other?:number
  terrace?:boolean
  bays?:Bay[]
  parked?:ParkedCar[]
  walks?:(GroundPatch & {way:number;ends:number[]})[]
}

type Use=StreetGround['kind']|'walk'|'rim'

function markings(use:Use){
  const paved=use==='parking'||use==='walk'||use==='rim'
  const color={soccer:'#518c49',basketball:'#b6684d',tennis:'#559075',volleyball:'#b8724e',
    badminton:'#348977',walk:'#bfb8a9',parking:'#7a7f80',rim:'#998e79'}
  const map=paint(paved?256:1024,paved?256:512,c=>{
    const w=c.canvas.width,h=c.canvas.height
    const random=randomSeed(517)
    c.fillStyle=color[use]
    c.fillRect(0,0,w,h)
    if(use==='soccer'){
      c.fillStyle='rgba(190,216,96,.18)'
      for(let j=0;j<12;j+=2)c.fillRect(j*w/12,0,w/12,h)
    }
    for(let i=0;i<6000;i++){
      c.fillStyle=random()>.5?'rgba(26,35,31,.08)':'rgba(250,237,204,.07)'
      c.fillRect(random()*w,random()*h,paved?1.5:4,1.9)
    }
    c.strokeStyle='#f0eee2'
    c.lineWidth=3.1
    if(paved){
      c.strokeStyle=use==='walk'?'#9a9489':'#7b766d'
      c.lineWidth=2
      const step=use==='walk'?64:32
      for(let j=0;j<256;j+=step){
        const offset=j%(step*2)?0:-step
        for(let i=offset;i<256;i+=step*2)c.strokeRect(i,j,step*2,step)
      }
      return
    }
    c.translate(w*.5,h*.5)
    const circle=(x:number,r:number)=>{
      c.beginPath()
      c.arc(x,0,r,0,Math.PI*2)
      c.stroke()
    }
    const half=w*.45,edge=h*.44
    if(use==='tennis'||use==='volleyball'){
      c.fillStyle=use==='tennis'?'#467e97':'#c48962'
      c.fillRect(-half,-edge,half*2,edge*2)
    }
    c.strokeRect(-half,-edge,2*half,2*edge)
    c.fillStyle=c.strokeStyle
    c.fillRect(-1.6,-edge,3.2,2*edge)
    if(use==='soccer'||use==='basketball'){
      circle(0,use==='soccer'?76:51)
      c.fillRect(-3,-3,6,6)
    }
    for(const direction of [-1,1]){
      c.save()
      c.scale(direction,1)
      if(use==='soccer'){
        c.strokeRect(half-143,-137,143,274)
        c.strokeRect(half-53,-71,53,142)
        c.beginPath()
        c.arc(half-101,0,68,Math.PI*.71,Math.PI*1.29)
        c.stroke()
        c.fillRect(half-104,-3,6,6)
      }else if(use==='basketball'){
        c.fillStyle='#467e84'
        c.fillRect(half-170,-79,170,158)
        c.strokeRect(half-170,-79,170,158)
        circle(half-170,51)
        c.beginPath()
        c.arc(half-44,0,194,Math.PI*.5,Math.PI*1.5)
        c.stroke()
        c.fillStyle='#f8eed5'
        c.fillRect(half-38,-24,5,48)
        circle(half-48,8)
      }else{
        const service=use==='volleyball'?half*.34:half*.65
        c.fillRect(service,-edge,3,2*edge)
        if(use!=='volleyball'){
          c.fillRect(0,-1.5,service,3)
          c.fillRect(-half,edge*.76,half*2,3)
        }
      }
      c.restore()
    }
  })
  map.wrapS=map.wrapT=T.RepeatWrapping
  return map
}

/** 单个球场按原图朝向映射。长排场地分成相邻的小场，不把一个篮球框拉到几百米。 */
export function groundPatch(data:GroundPatch,frame:StreetGround['frame'],use:Use){
  const [ox,oz,u,v,length,width]=frame
  const repeats=use==='basketball'||use==='tennis'||use==='badminton'||use==='volleyball'
  const repeatX=repeats?Math.max(1,Math.round(length/30)):1
  const repeatZ=repeats?Math.max(1,Math.round(width/17)):1
  const xyz:number[]=[],uv:number[]=[]
  const edges:number[]=[],metric:number[]=[],side:number[]=[]
  for(let i=0;i<data.vertices.length;i+=3){
    const x=data.vertices[i]/256,y=data.vertices[i+1]*.001,z=data.vertices[i+2]/256
    const s=(x-ox)*u+(z-oz)*v,t=(z-oz)*u-(x-ox)*v
    xyz.push(x,y+.032,z)
    if(use==='walk')uv.push(s/2.5,t/2.5)
    else uv.push((s/length+.5)*repeatX,(t/width+.5)*repeatZ)
  }
  const rim=data.rim??[]
  for(let i=0;i<rim.length;i+=4){
    const a=3*rim[i],b=3*rim[i+1],k=edges.length/3
    const lowA=rim[i+2]*.001-.06,lowB=rim[i+3]*.001-.06
    const span=Math.hypot(xyz[a]-xyz[b],xyz[a+2]-xyz[b+2])
    if(span<.001)continue
    edges.push(xyz[a],xyz[a+1],xyz[a+2],xyz[b],xyz[b+1],xyz[b+2],
      xyz[a],lowA,xyz[a+2],xyz[b],lowB,xyz[b+2])
    metric.push(0,xyz[a+1]/2.55,span/2.55,xyz[b+1]/2.55,0,lowA/2.55,span/2.55,lowB/2.55)
    side.push(k,k+1,k+2,k+2,k+1,k+3)
  }
  return {xyz,uv,faces:data.faces,edges,metric,side}
}

function goalFrames(batch:Batch,field:StreetGround,low:boolean){
  if(!field.goals)return
  const points=field.goals
  const [,,dx,dz,length,width]=field.frame
  const height=Math.min(2.44,Math.max(1.86,width*.067))
  for(let i=0;i<12;i+=6){
    const a=points.slice(i,i+3) as XYZ,b=points.slice(i+3,i+6) as XYZ
    const back=(i?1:-1)*Math.min(1.17,length*.027)
    const top=Math.max(a[1],b[1])+height
    const posts=[a,b].map(([x,y,z])=>({foot:[x,y,z] as XYZ,high:[x,top,z] as XYZ,
      support:[x+dx*back,y+.01,z+dz*back] as XYZ}))
    const white=0xf5f2e7
    batch.beam(white,posts[0].high,posts[1].high,.099)
    for(const p of posts){
      batch.beam(white,p.foot,p.high,.103)
      if(!low)batch.beam(0xc9d2c8,p.high,p.support,.062)
    }
    if(!low)batch.beam(0xe4e4dc,posts[0].support,posts[1].support,.067)
  }
}

/** 场地沿用所属地块的加载和销毁时机。路网、汽车和驾驶控制不依赖这些地物。 */
export function buildStreetGrounds(parent:T.Group,m:Materials,sites:StreetGround[],low:boolean,night=false){
  const hardware=new Batch(m)
  const batches=new Map<string,{use:Use;site?:StreetGround;xyz:number[];uv:number[];faces:number[]}>()
  function append(use:Use,positions:number[],uv:number[],indices:number[],site?:StreetGround){
    if(!positions.length)return
    const key=site?'parking-'+site.way+'-'+site.frame[0]:use
    let block=batches.get(key)
    if(!block)batches.set(key,block={use,site,xyz:[],uv:[],faces:[]})
    const first=block.xyz.length/3
    for(const n of positions)block.xyz.push(n)
    for(const n of uv)block.uv.push(n)
    for(const i of indices)block.faces.push(i+first)
  }
  for(const field of sites){
    for(const part of [field,...field.walks??[]]){
      const use=part===field?field.kind:'walk'
      const surface=groundPatch(part,field.frame,use)
      append(use,surface.xyz,surface.uv,surface.faces,use==='parking'?field:undefined)
      append('rim',surface.edges,surface.metric,surface.side)
    }
    goalFrames(hardware,field,low)
    terraceRailing(hardware,field)
  }
  for(const [key,data] of batches){
    const {use,site}=data
    const material=m.surface('路端用地-'+key,()=>site?parkingSurface(site):markings(use))
    const geo=new T.BufferGeometry()
    geo.setAttribute('position',new T.Float32BufferAttribute(data.xyz,3))
    geo.setAttribute('uv',new T.Float32BufferAttribute(data.uv,2))
    geo.setIndex(data.faces)
    geo.computeVertexNormals()
    const area=new T.Mesh(geo,material)
    area.name='路端用地 '+use
    area.receiveShadow=true
    parent.add(area)
  }
  parkedVehicles(parent,m,sites,night)
  hardware.finish(parent,!low)
}
