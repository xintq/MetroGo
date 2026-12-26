/** 按实绘位置检查道路净空。所有坐标都以米计，矩阵直接使用 Three.js 的列主序。 */
import { clip } from '../terrain-intersection'
import { compare, FaceIndex, heightAt, type Model, type XYZ } from './faces'

const round=(value:number,digits:number)=>Number(value.toFixed(digits))

export function unitShape(kind:number) {
  if(![2,3,4].includes(kind))throw new Error('未知实例模型 '+kind)
  const n=kind===2?4:kind===3?12:7
  const outline=kind===2?[[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5]]:
    Array.from({length:n},(_,i)=>[Math.sin(i*2*Math.PI/n)*.5,Math.cos(i*2*Math.PI/n)*.5])
  const vertices=[-.5,.5].flatMap(y=>outline.map(([x,z])=>[x,y,z]))
  const indices:number[][]=[]
  for(let i=0;i<n;i++){
    const j=(i+1)%n
    indices.push([i,j,i+n],[j,j+n,i+n])
    if(i>0 && i<n-1)indices.push([0,i,j],[n,i+n,j+n])
  }
  return {vertices,indices}
}

function halfExtent(matrix:XYZ,i:number){
  return (Math.abs(matrix[i])+Math.abs(matrix[i+4])+Math.abs(matrix[i+8]))*.5
}

/** 凸体的上、下表面各覆盖一次底面。隧道内分别对同一投影的拱顶和底板求高差。 */
export function* verticalRange(matrices:XYZ,kind:number,paving:FaceIndex,limit:number,roof?:FaceIndex):
    Generator<[instance:number,face:number,low:number,high:number,area:number]> {
  if(matrices.length%16)throw new Error('实例矩阵不完整')
  if(roof && roof.count!==paving.count)throw new Error('隧道拱顶和底板的面数不一致')
  const {vertices,indices}=unitShape(kind)
  const world=new Float64Array(vertices.length*3)
  const triangles=new Float64Array(indices.length*9)
  const {faces,lo}=paving
  const {hi}=roof??paving
  const topMargin=roof ? -.02 : limit
  const bottomMargin=roof ? .01 : .045
  for(let offset=0;offset<matrices.length;offset+=16){
    const x=matrices[offset+12],y=matrices[offset+13],z=matrices[offset+14]
    const dx=halfExtent(matrices,offset),dy=halfExtent(matrices,offset+1),dz=halfExtent(matrices,offset+2)
    let count=-1
    for(const face of paving.query(x-dx,z-dz,x+dx,z+dz)){
      if(y-dy>=hi[face*3+1]+topMargin || y+dy<=lo[face*3+1]+bottomMargin)continue
      if(count<0){
        count=0
        for(let v=0;v<vertices.length;v++){
          const [a,b,c]=vertices[v]
          for(let k=0;k<3;k++){
            const start=offset+k
            world[v*3+k]=a*matrices[start]+b*matrices[start+4]+c*matrices[start+8]+matrices[start+12]
          }
        }
        for(const [a,b,c] of indices){
          const area=(world[b*3]-world[a*3])*(world[c*3+2]-world[a*3+2])-
                     (world[b*3+2]-world[a*3+2])*(world[c*3]-world[a*3])
          if(Math.abs(area)<=1e-9)continue
          for(let k=0;k<3;k++){
            triangles[count*9+k]=world[(area>0?a:c)*3+k]
            triangles[count*9+3+k]=world[b*3+k]
            triangles[count*9+6+k]=world[(area>0?c:a)*3+k]
          }
          count++
        }
      }
      let low=Infinity,high=-Infinity,area=0
      for(let i=0;i<count;i++){
        const overlap=compare(triangles,i,faces,face)
        if(overlap.area<=0)continue
        const bottom=roof?compare(triangles,i,roof.faces,face).low:overlap.low
        low=Math.min(low,bottom)
        high=Math.max(high,overlap.high)
        area+=overlap.area*.5
      }
      if(area>.00008 && high>bottomMargin && low<limit)yield [offset/16,face,low,high,area]
    }
  }
}

function position(data:XYZ,i:number) {
  return [12,13,14].map(k=>round(data[16*i+k],3))
}

export function instances(models:Model[],paving:FaceIndex,kind:number,limit:number) {
  let count=0
  const issues:number[][]=[]
  for(const {kind:type,tile,data} of models){
    if(type!==kind)continue
    count+=data.length/16
    let previous=-1
    for(const [i,face,low,high,area] of verticalRange(data,kind,paving,limit)){
      if(previous===i)continue
      previous=i
      const sizes=[0,4,8].map(k=>{
        const start=i*16+k
        return round(Math.hypot(data[start],data[start+1],data[start+2]),3)
      })
      issues.push([tile,face,round(low,4),round(high,4),round(area,5),...position(data,i),...sizes])
    }
  }
  return {count,issues}
}

/** 露天双向轨道的扫过面向下延伸，跨座式单轨需要额外留出转向架空间。 */
export function exteriorClearance(models:Model[],corridor:Float64Array){
  if(corridor.length%12)throw new Error('轨道走廊数据不完整')
  let tested=0,conflicts=0
  const samples:number[][]=[]
  const selected:number[]=[]
  for(let i=0;i<corridor.length;i+=12){
    if(corridor[i]>=3)continue
    const a=i+3
    const area=(corridor[a+3]-corridor[a])*(corridor[a+8]-corridor[a+2])-
               (corridor[a+6]-corridor[a])*(corridor[a+5]-corridor[a+2])
    if(Math.abs(area)>1e-6)selected.push(i)
  }
  const faces=selected.length
  if(!faces)return {faces,tested,conflicts,samples}
  const depth=corridor[selected[0]]===1?1.90:.58
  const track=new Float64Array(faces*9)
  for(const [i,offset] of selected.entries()){
    for(let k=0;k<9;k++)track[9*i+k]=corridor[offset+3+k]-(k%3===1?depth:0)
  }
  const envelope=new FaceIndex(track)
  for(const {kind,data} of models){
    if(kind<2 || kind>4)continue
    tested+=data.length/16
    let previous=-1
    for(const [i,j,low,high] of verticalRange(data,kind,envelope,depth+5.94)){
      if(previous===i)continue
      previous=i
      conflicts++
      if(samples.length<12){
        const k=selected[j]
        samples.push([kind,...position(data,i),corridor[k],corridor[k+1],corridor[k+2],round(low-depth,4),round(high-depth,4)])
      }
    }
  }
  return {faces,tested,conflicts,samples}
}

// 裁切中间结果的每个顶点存 X、Z 和到斜面的高差。五个半空间最多把三角形裁成八边形。
class WallClip {
  private first=new Float64Array(30)
  private second=new Float64Array(30)

  inspect(walls:XYZ,w:number,street:XYZ,r:number){
    const x=street[r],z=street[r+2]
    const dx=street[r+3]-x,dz=street[r+5]-z,ux=street[r+6]-x,uz=street[r+8]-z
    const det=dx*uz-dz*ux
    if(det<1e-9)return
    let poly=this.first,buffer=this.second
    for(let i=0;i<9;i+=3){
      const vx=walls[w+i]-x,vz=walls[w+i+2]-z
      const s=(vx*uz-vz*ux)/det,t=(vz*dx-vx*dz)/det
      poly[i]=vx
      poly[i+1]=vz
      poly[i+2]=walls[w+i+1]-(street[r+1]+(street[r+4]-street[r+1])*s+(street[r+7]-street[r+1])*t)
    }
    let count=9
    for(let plane=0;plane<5;plane++){
      let a=0,b=0,c=0,d=0
      if(plane<3){
        const from=r+plane*3,to=r+((plane+1)%3)*3
        a=street[from+2]-street[to+2]
        b=street[to]-street[from]
        // 共边位置预留 15 毫米，不把贴边的护栏判为横穿车道。
        d=-(street[from]-x)*a-(street[from+2]-z)*b-.015*Math.sqrt(a*a+b*b)
      }else if(plane===3){
        c=1
        d=-.04
      }else{
        c=-1
        d=4.2
      }
      let size=0
      let previous=count-3
      let before=a*poly[previous]+b*poly[previous+1]+c*poly[previous+2]+d
      for(let i=0;i<count;i+=3){
        const after=a*poly[i]+b*poly[i+1]+c*poly[i+2]+d
        if((before<0)!==(after<0)){
          const t=before/(before-after)
          for(let j=0;j<3;j++)buffer[size++]=poly[previous+j]+t*(poly[i+j]-poly[previous+j])
        }
        if(after>=0){
          buffer[size++]=poly[i]
          buffer[size++]=poly[i+1]
          buffer[size++]=poly[i+2]
        }
        previous=i
        before=after
      }
      if(size<9)return
      count=size
      const saved=poly
      poly=buffer
      buffer=saved
    }

    let maxLength=0,low=4.2,high=.04,area=0
    for(let i=0;i<count;i+=3){
      low=Math.min(low,poly[i+2])
      high=Math.max(high,poly[i+2])
      for(let j=0;j<i;j+=3){
        const vx=poly[i]-poly[j],vz=poly[i+1]-poly[j+1]
        maxLength=Math.max(maxLength,vx*vx+vz*vz)
      }
      if(i>=6)area+=.5*Math.abs((poly[i-3]-poly[0])*(poly[i+1]-poly[1])-(poly[i-2]-poly[1])*(poly[i]-poly[0]))
    }
    if(maxLength>.004**2 && (high-low>.002 || area>1e-5))return [Math.sqrt(maxLength),low,high,area]
  }
}

type Report=ReturnType<typeof emptyEdges>
function emptyEdges(){
  return {faces:0,pairs:0,intrusions:0,area:0,samples:[] as number[][],wallPairs:0,wallConflicts:0,wallSamples:[] as number[][]}
}

/** 竖面与水平面只查一次相交包围盒，两个净空判据保持独立。 */
function inspectWalls(walls:XYZ,paving:FaceIndex,visit:(wall:number,road:number,values:number[])=>void,
                      report?:Report,tile=0) {
  const {faces,lo,hi}=paving
  const clipper=new WallClip()
  let tests=0
  for(let w=0;w<walls.length;w+=9){
    const x0=Math.min(walls[w],walls[w+3],walls[w+6]),x1=Math.max(walls[w],walls[w+3],walls[w+6])
    const z0=Math.min(walls[w+2],walls[w+5],walls[w+8]),z1=Math.max(walls[w+2],walls[w+5],walls[w+8])
    const y0=Math.min(walls[w+1],walls[w+4],walls[w+7]),y1=Math.max(walls[w+1],walls[w+4],walls[w+7])
    const horizontal=report && Math.abs((walls[w+3]-walls[w])*(walls[w+8]-walls[w+2])-
                                       (walls[w+6]-walls[w])*(walls[w+5]-walls[w+2]))>.0002
    for(const road of paving.query(x0,z0,x1,z1)){
      if(y0>=hi[road*3+1]+4.2 || y1<=lo[road*3+1]+.04)continue
      tests++
      const hit=clipper.inspect(walls,w,faces,road*9)
      if(hit)visit(w/9,road,hit)
      if(!report || !horizontal)continue
      report.pairs++
      const {area,low,high}=compare(walls,w/9,faces,road)
      if(area>.002 && high>.04 && low<4.2){
        report.intrusions++
        report.area+=area
        if(report.samples.length<12)report.samples.push([tile,w/9,road,round(area,6),round(low,3),round(high,3)])
      }
    }
  }
  return tests
}

export function checkWalls(walls:XYZ,paving:FaceIndex){
  const hits:number[][]=[]
  const tests=inspectWalls(walls,paving,(wall,road,values)=>hits.push([wall,road,...values]))
  return {tests,hits}
}

export function edges(models:Model[],paving:FaceIndex) {
  const report=emptyEdges()
  for(const {kind,tile,data} of models){
    if(kind!==1)continue
    report.faces+=data.length/9
    report.wallPairs+=inspectWalls(data,paving,(wall,road,values)=>{
      report.wallConflicts++
      if(report.wallSamples.length<12)report.wallSamples.push([tile,wall,road,...values.map(v=>round(v,5))])
    },report,tile)
  }
  report.area=round(report.area,6)
  return report
}

/** 实绘柱体为十二棱柱。量取与铺装相交的每个顶点，不能只检测柱心。 */
export function columns(models:Model[],paving:FaceIndex) {
  const report={count:0,piers:0,fixtures:0,samples:[] as number[][]}
  const {faces,hi,lo}=paving
  for(const {kind,tile,data} of models){
    if(kind!==3)continue
    for(let i=0;i<data.length;i+=16){
      report.count++
      const x=data[i+12],z=data[i+14]
      const width=Math.hypot(data[i],data[i+1],data[i+2])
      const half=halfExtent(data,i+1)
      const low=data[i+13]-half,top=data[i+13]+half
      for(const road of paving.query(x-width/2,z-width/2,x+width/2,z+width/2)){
        if(low>=hi[3*road+1]+4.2 || top<=lo[3*road+1]+.065)continue
        let circle=Array.from({length:12},(_,k)=>({
          x:x+Math.cos(k*Math.PI/6)*width/2,z:z+Math.sin(k*Math.PI/6)*width/2,
        }))
        for(let j=0;j<3 && circle.length>=3;j++){
          const a=road*9+j*3,b=road*9+((j+1)%3)*3
          circle=clip(circle,{x:faces[a],z:faces[a+2]},{x:faces[b],z:faces[b+2]})
        }
        if(circle.length<3)continue
        let area=0
        const first=circle[0]
        for(let j=2;j<circle.length;j++){
          const a=circle[j-1],b=circle[j]
          area+=.5*((a.x-first.x)*(b.z-first.z)-(a.z-first.z)*(b.x-first.x))
        }
        if(area<=.00008 || !circle.some(point=>{
          const level=heightAt(faces,road,point.x,point.z)
          return level+.065<top && level+4.2>low
        }))continue
        if(width>=1.3)report.piers++
        else report.fixtures++
        if(report.samples.length<12)report.samples.push([tile,...position(data,i/16),round(width,3)])
        break
      }
    }
  }
  return report
}
