import {Pavement,TERMINAL_ROAD_RANK,type Edge} from './roads'
import type {Batch} from './primitives'
import {avenueSection} from './tram-avenue'
import type {TramEnd} from './tram-terminals'
import type {Track} from './track'
import {overpassShade} from './road-overpasses'
import {curbStart,footwayWidth,motorLane} from './tram-street'

/** 弯道共用路缘法线。内缘落在沥青边界上，外侧沿圆弧伸入绿地。 */
function raisedCurbs(road:Pavement,curbs:number[],point:(id:number)=>Edge){
  const corners=new Map<number,Edge>()
  const count=new Map<number,number>()
  for(let i=0;i<curbs.length;i+=2){
    const a=curbs[i],b=curbs[i+1]
    const dx=road.xyz[3*b]-road.xyz[3*a],dz=road.xyz[3*b+2]-road.xyz[3*a+2]
    const length=Math.hypot(dx,dz)
    for(const id of [a,b]){
      const corner=corners.get(id)??point(id)
      corner.rightX-=dz/length
      corner.rightZ+=dx/length
      corners.set(id,corner)
      count.set(id,(count.get(id)??0)+1)
    }
  }
  for(const corner of corners.values()){
    const length=Math.hypot(corner.rightX,corner.rightZ)
    corner.rightX/=length
    corner.rightZ/=length
  }
  for(let i=0;i<curbs.length;i+=2){
    const a=curbs[i],b=curbs[i+1]
    const caps=(count.get(a)===1?1:0)+(count.get(b)===1?2:0)
    road.strip(corners.get(a)!,corners.get(b)!,0,.155,.116,-.042,.415,-.042,0,caps)
  }
}

/** 把不规则三角网的入口逐边缝到最后一个完整电车街断面。二者最多相距两米，
 * 站前全宽接入，街外两股车道再分别变窄、转弯和调坡。所有长度均以米计。 */
export function terminalSurface(track:Track,end:TramEnd) {
  const {model,cut,distance,outward}=end
  const road=new Pavement()
  const section=avenueSection(track,cut)
  const gate=avenueSection(track,distance)
  const outside=section.half-10.05+curbStart+footwayWidth
  const entry:{id:number;offset:number}[]=[]
  function vertex(x:number,y:number,z:number,edge:number,left:number,right:number,paint:number){
    const index=road.xyz.length/3
    road.xyz.push(x,y,z)
    road.uv.push(left,right)
    const along=((x-gate.x)*gate.rightZ-(z-gate.z)*gate.rightX)*outward
    road.lanes.push(1+edge,paint,TERMINAL_ROAD_RANK,1+Math.max(0,along))
    return index
  }
  for(let i=0;i<model.vertices.length;i+=3){
    const x=model.vertices[i]*.001,y=model.vertices[i+1]*.001,z=model.vertices[i+2]*.001
    const id=vertex(x,y,z,model.edge[i/3]*.001,model.guides[i]*.001,model.guides[i+1]*.001,model.guides[i+2]*.001)
    const dx=x-gate.x,dz=z-gate.z
    if(Math.abs(dx*gate.rightZ-dz*gate.rightX)<.003){
      entry.push({id,offset:dx*gate.rightX+dz*gate.rightZ})
    }
  }
  road.indices.push(...model.faces)
  const point=(id:number):Edge=>({
    x:road.xyz[id*3],y:road.xyz[id*3+1],z:road.xyz[id*3+2],
    distance:0,rightX:0,rightZ:0,half:0,junction:1,
  })
  for(let i=0;i<model.sides.length;i+=4){
    const a=point(model.sides[i]),b=point(model.sides[i+1])
    road.skirt(a,b,0,0,model.sides[i+2]*.001,model.sides[i+3]*.001)
  }
  raisedCurbs(road,model.curbs,point)
  entry.sort((a,b)=>a.offset-b.offset)
  const lane=section.half-10.05+motorLane
  const inside=[-outside,-section.half,section.half,outside].map(offset=>({
    offset,id:vertex(section.x+section.rightX*offset,section.y,section.z+section.rightZ*offset,
      outside-Math.abs(offset),offset*outward+lane,offset*outward-lane,1),
  }))
  let a=0,b=0
  while(a+1<inside.length || b+1<entry.length){
    const left=inside[a].id,right=entry[b].id
    const nextA=inside[a+1]?.offset??Infinity
    const nextB=entry[b+1]?.offset??Infinity
    // 每次连较短的对角线，保留入口处每一个原有顶点，避免浮点精度引起的裂缝。
    const tip=nextA-entry[b].offset<=nextB-inside[a].offset?inside[++a].id:entry[++b].id
    if(outward>0)road.indices.push(left,tip,right)
    else road.indices.push(left,right,tip)
  }
  for(const i of [0,-1])road.skirt(point(inside.at(i)!.id),point(entry.at(i)!.id),0,0,2.77,2.77)
  overpassShade(road,track.line.id)
  return road
}

/** 两根接触线收在股道之间的端柱上。反光标志和横梁都在轨道范围内，路口没有横向路障。 */
export function wireEnd(batch:Batch,track:Track,end:TramEnd){
  const half=track.gap(end.cut)*.5
  track.frame(end.cut).batch(batch)
  batch.pole(0x5d686b,-half,3.051,0,.172,6.23,batch.m.metal)
  batch.pole(0x344951,-half,.614,0,.274,1.31)
  batch.box(0x657277,-half,5.889,0,half*2+.57,.123,.14,batch.m.metal)
  for(const side of [-1,1]){
    const x=-half+side*half
    batch.pole(0x424c50,x,5.535,0,.052,.615,batch.m.metal)
    batch.beam(0x5e676a,[-half,5.09,0],[x,5.889,0],.057,batch.m.metal)
    batch.pole(0x925c45,x,5.489,0,.137,.181)
  }
  batch.box(0xf4eee2,-half,1.73,0,.547,.547,.082)
  batch.box(0xce3e33,-half,1.73,0,.459,.459,.09)
  batch.box(0xfffaf1,-half,1.73,0,.333,.077,.102,batch.m.flat)
  batch.at()
}
