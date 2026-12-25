import type { GeoTile } from './street-projection'

export interface Location { x:number; z:number }
export interface GroundVertex extends Location { y:number; index:number; adjusted?:boolean }
type VisitTriangle=(a:GroundVertex,b:GroundVertex,c:GroundVertex)=>void
type Elevation=Pick<GeoTile,'e'|'slopes'>

/** 某些崖面同时接 4 米细格和 33 米大三角形。按相邻法线方向平滑明暗，
 * 不移动楼角、轨道、挡墙或地形的任何一个顶点。平地和方向相反的两个坡面分开处理。 */
export function softenBanks(normals:Float32Array,faces:ArrayLike<number>){
  let steep=false
  for(let i=1;i<normals.length;i+=3){
    if(normals[i]<.82){steep=true;break}
  }
  if(!steep)return
  const sum=new Float32Array(normals.length)
  function edge(i:number,j:number){
    if(normals[i+1]>.95 && normals[j+1]>.95)return
    const dot=normals[i]*normals[j]+normals[i+1]*normals[j+1]+normals[i+2]*normals[j+2]
    if(dot<.08)return
    const weight=Math.min(1,dot*2)
    for(let k=0;k<3;k++){
      sum[i+k]+=normals[j+k]*weight
      sum[j+k]+=normals[i+k]*weight
    }
  }
  for(let i=0;i<faces.length;i+=3){
    const a=3*faces[i],b=3*faces[i+1],c=3*faces[i+2]
    edge(a,b)
    edge(b,c)
    edge(c,a)
  }
  for(let i=0;i<normals.length;i+=3){
    if(normals[i+1]>.95)continue
    const x=sum[i]+normals[i]*5,y=sum[i+1]+normals[i+1]*5,z=sum[i+2]+normals[i+2]*5
    const length=Math.hypot(x,y,z)
    if(length<.01)continue
    normals[i]=x/length
    normals[i+1]=y/length
    normals[i+2]=z/length
  }
}

export const cross=(a:Location,b:Location,p:Location)=>(b.x-a.x)*(p.z-a.z)-(b.z-a.z)*(p.x-a.x)

function height(values:number[],side:number,x:number,z:number){
  const i=Math.min(side-1,Math.floor(x)),j=Math.min(side-1,Math.floor(z))
  const u=x-i,v=z-j,k=j*(side+1)+i
  if(u+v<=1)return values[k]*(1-u-v)+values[k+1]*u+values[k+side+1]*v
  return values[k+side+2]*(u+v-1)+values[k+1]*(1-v)+values[k+side+1]*(1-u)
}

/** 原格与细格都从右上向左下剖分，细格不会跨过原格的对角线。
 * 因此在两个三角面分别内插再求和，与直接绘制细网格的高度一致。 */
export function gridElevation({e,slopes}:Elevation,u:number,v:number){
  const side=Math.round(Math.sqrt(e.length))-1
  const x=u*side,z=v*side
  const base=height(e,side,x,z)*.2
  if(!slopes)return base
  const i=Math.min(side-1,Math.floor(x)),j=Math.min(side-1,Math.floor(z))
  const deltas=slopes.cells[j*side+i]
  if(!deltas)return base
  const n=slopes.divisions
  return base+height(deltas,n,(x-i)*n,(z-j)*n)*.01
}

/** 只把恢复坡度的单元细分，河岸仍沿用源模型中裁切的三角形编号。 */
export function terrainSurface(tile:GeoTile){
  const {c,e,slopes,shore}=tile
  const side=Math.round(Math.sqrt(e.length))-1
  const n=slopes?.divisions??1
  const width=side*n
  const positions:number[]=[],uv:number[]=[],indices:number[]=[]
  const clipped=shore && new Set(shore.skip)
  const extra=new Map<number,number>()
  function append(i:number,j:number){
    const u=i/width,v=j/width
    const x=(c[0]+u*(c[2]-c[0]))*(1-v)+(c[4]+u*(c[6]-c[4]))*v
    const z=(c[1]+u*(c[3]-c[1]))*(1-v)+(c[5]+u*(c[7]-c[5]))*v
    uv.push(u,1-v)
    positions.push(x,gridElevation(tile,u,v),z)
    return positions.length/3-1
  }
  function vertex(i:number,j:number){
    if(i%n===0 && j%n===0)return (j/n)*(side+1)+i/n
    const key=j*(width+1)+i
    let index=extra.get(key)
    if(index===undefined){
      index=append(i,j)
      extra.set(key,index)
    }
    return index
  }
  // 细坡与原平面相接时，共边上所有细顶点也要被平面使用。这样远处或转弯时，
  // 不会因两边用不同长度的浮点边插值而闪出细缝。原三角形的平面和对角线保持不动。
  function joinEdges(x:number,z:number,sign:number,vertical:boolean,horizontal:boolean){
    const tip=vertex(x,z)
    const endV=vertex(x,z+sign*n),endH=vertex(x+sign*n,z)
    if(!vertical && !horizontal){
      indices.push(tip,endV,endH)
      return
    }
    let a=tip,b=tip
    for(let i=1;i<=n;i++){
      const nextA=vertical?vertex(x,z+sign*i):endV
      const nextB=horizontal?vertex(x+sign*i,z):endH
      if(vertical)indices.push(a,nextA,nextB)
      if(horizontal && (!vertical || i>1))indices.push(b,vertical?a:endV,nextB)
      a=nextA
      b=nextB
    }
  }
  for(let j=0;j<=side;j++)for(let i=0;i<=side;i++)append(i*n,j*n)
  for(let row=0;row<side;row++)for(let col=0;col<side;col++){
    const cell=row*side+col
    if(slopes?.cells[cell]){
      // 河岸按原三角形裁切。只有一个半格经过水边时，另半格仍可接山坡和住宅。
      // 两种网格都沿右上至左下分割，细格里跨过对角线的两个小三角形要分别判断。
      const skipFirst=clipped?.has(cell*2)
      const skipSecond=clipped?.has(cell*2+1)
      for(let j=row*n;j<(row+1)*n;j++)for(let i=col*n;i<(col+1)*n;i++){
        const sum=i-col*n+j-row*n
        const first=sum<n ? !skipFirst : !skipSecond
        const second=sum+1<n ? !skipFirst : !skipSecond
        if(!first && !second)continue
        const a=vertex(i,j),b=vertex(i+1,j),c=vertex(i,j+1)
        if(first)indices.push(a,c,b)
        if(second)indices.push(b,c,vertex(i+1,j+1))
      }
    }else if(slopes){
      const {cells}=slopes
      if(!clipped?.has(cell*2)){
        joinEdges(col*n,row*n,1,col>0 && !!cells[cell-1],row>0 && !!cells[cell-side])
      }
      if(!clipped?.has(cell*2+1)){
        joinEdges((col+1)*n,(row+1)*n,-1,col+1<side && !!cells[cell+1],row+1<side && !!cells[cell+side])
      }
    }else{
      const k=row*(side+1)+col
      if(!clipped?.has(cell*2))indices.push(k,k+side+1,k+1)
      if(!clipped?.has(cell*2+1))indices.push(k+1,k+side+1,k+side+2)
    }
  }
  if(shore){
    const start=positions.length/3
    for(let i=0;i<shore.points.length;i+=5){
      const p=shore.points
      positions.push(p[i]*.001,p[i+1]*.001,p[i+2]*.001)
      uv.push(p[i+3]*.000001,p[i+4]*.000001)
    }
    for(const i of shore.indices)indices.push(i+start)
  }
  return {positions,uv,indices}
}

/** 逆投影得到需访问的网格范围。道路、树根和完整楼基都用绘制时的同一组顶点。 */
export function terrainGrid(tile:GeoTile,uniform=0) {
  const {c,e,slopes}=tile
  const original={e}
  const side=Math.round(Math.sqrt(e.length))-1
  const n=uniform || (slopes?.divisions??1)
  const width=side*n
  const dx=c[2]-c[0],dz=c[3]-c[1],bx=c[4]-c[0],bz=c[5]-c[1]
  const factor=side/(dx*bz-dz*bx)
  const corners:GroundVertex[]=[]
  function sample(i:number,j:number) {
    const k=j*(width+1)+i
    if(!corners[k]){
      const u=i/width,v=j/width
      const y=gridElevation(tile,u,v)
      corners[k]={
        index:k,x:(c[0]+u*dx)*(1-v)+(c[4]+u*(c[6]-c[4]))*v,
        z:(c[1]+u*dz)*(1-v)+(c[5]+u*(c[7]-c[5]))*v,y,
        adjusted:!!slopes && Math.abs(y-gridElevation(original,u,v))>.03,
      }
    }
    return corners[k]
  }
  const pad=.01+Math.hypot(c[6]-c[4]-dx,c[7]-c[5]-dz)*side/Math.min(Math.hypot(dx,dz),Math.hypot(bx,bz))
  return (vertices:Location[],visit:VisitTriangle)=>{
    let left=side,top=side,right=0,bottom=0
    for(const p of vertices){
      const x=p.x-c[0],z=p.z-c[1]
      const u=(x*bz-z*bx)*factor,v=(z*dx-x*dz)*factor
      left=Math.min(left,u-pad)
      top=Math.min(top,v-pad)
      right=Math.max(right,u+pad)
      bottom=Math.max(bottom,v+pad)
    }
    for(let i=Math.max(0,Math.floor(left));i<Math.min(right,side);i++){
      for(let j=Math.max(0,Math.floor(top));j<Math.min(bottom,side);j++){
        if(!uniform && !slopes?.cells[j*side+i]){
          const a=sample(i*n,j*n),b=sample((i+1)*n,j*n),c=sample(i*n,(j+1)*n),d=sample((i+1)*n,(j+1)*n)
          visit(a,b,c)
          visit(b,d,c)
          continue
        }
        const fromX=Math.max(i*n,Math.floor(left*n)),toX=Math.min((i+1)*n,right*n)
        const fromZ=Math.max(j*n,Math.floor(top*n)),toZ=Math.min((j+1)*n,bottom*n)
        for(let x=fromX;x<toX;x++)for(let z=fromZ;z<toZ;z++){
          const a=sample(x,z),b=sample(x+1,z),c=sample(x,z+1),d=sample(x+1,z+1)
          visit(a,b,c)
          visit(b,d,c)
        }
      }
    }
  }
}
