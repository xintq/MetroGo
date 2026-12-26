/** 在 GPU 实际收到的单精度网格上做双精度计算。XYZ 每九项表示一个三角形。 */
import Flatbush from 'flatbush'

export type XYZ=Float64Array | Float32Array | number[]
export interface Model {kind:number;tile:number;data:Float32Array}

export async function readJson<T>(file:string):Promise<T> {
  const source=Bun.file(file)
  if(!file.endsWith('.gz'))return source.json()
  return JSON.parse(new TextDecoder().decode(Bun.gunzipSync(await source.bytes())))
}

export async function readModels(file:string,kinds?:number[]):Promise<Model[]> {
  const buffer=await Bun.file(file).arrayBuffer()
  const words=new Uint32Array(buffer)
  const batches:Model[]=[]
  let pos=0
  while(pos<words.length) {
    if(pos+4>words.length)throw new Error('模型文件头不完整 '+file)
    const kind=words[pos++],tile=words[pos++],count=words[pos++],size=words[pos++]
    const length=count*(kind<2?3:16)
    if(pos+length+3*size>words.length || (kind>=2 && size!==0))throw new Error('模型数据长度无效 '+file)
    if(kinds && !kinds.includes(kind)){
      pos+=length+3*size
      continue
    }
    const vertices=new Float32Array(buffer,4*pos,length)
    pos+=length
    if(kind>=2) {
      batches.push({kind,tile,data:vertices})
      continue
    }
    const data=new Float32Array(size*9)
    for(let i=0;i<3*size;i++){
      const index=words[pos++]
      if(index>=count)throw new Error('模型顶点索引越界 '+file)
      const n=index*3
      data[i*3]=vertices[n]
      data[i*3+1]=vertices[n+1]
      data[i*3+2]=vertices[n+2]
    }
    batches.push({kind,tile,data})
  }
  return batches
}

export function pavement(models:Model[]) {
  const road=models.filter(m=>m.kind===0)
  const faces=new Float64Array(road.reduce((n,m)=>n+m.data.length,0))
  let offset=0
  for(const {data} of road){
    faces.set(data,offset)
    offset+=data.length
  }
  return new FaceIndex(faces)
}

/** XZ 投影有向面积的两倍。 */
export function signedArea(f:XYZ,i:number) {
  const a=i*9
  return (f[a+3]-f[a])*(f[a+8]-f[a+2])-(f[a+5]-f[a+2])*(f[a+6]-f[a])
}

export class FaceIndex {
  readonly faces:Float64Array
  readonly area:Float64Array
  readonly lo:Float64Array
  readonly hi:Float64Array
  readonly count:number
  private readonly tree?:Flatbush

  constructor(input:XYZ){
    if(input.length%9)throw new Error('三角网顶点数不完整')
    const n=this.count=input.length/9
    this.area=new Float64Array(n)
    this.lo=new Float64Array(n*3)
    this.hi=new Float64Array(n*3)
    const f=this.faces=new Float64Array(input)
    if(!n)return
    const tree=this.tree=new Flatbush(n)
    for(let i=0;i<n;i++){
      const a=i*9,k=i*3
      const area=signedArea(f,i)
      this.area[i]=Math.abs(area)*.5
      for(let d=0;d<3;d++){
        const x=f[a+d],y=f[a+3+d],z=f[a+6+d]
        this.lo[k+d]=Math.min(x,y,z)
        this.hi[k+d]=Math.max(x,y,z)
        if(!Number.isFinite(x+y+z))throw new Error('三角网坐标无效')
        if(area<0){
          f[a+d]=z
          f[a+6+d]=x
        }
      }
      tree.add(this.lo[k],this.lo[k+2],this.hi[k],this.hi[k+2])
    }
    tree.finish()
  }

  query(x0:number,z0:number,x1:number,z1:number):number[] {
    return this.tree?.search(x0,z0,x1,z1)??[]
  }
}

export function heightAt(f:XYZ,i:number,x:number,z:number){
  const n=9*i
  const area=signedArea(f,i)
  if(Math.abs(area)<1e-10)return NaN
  const dx=x-f[n],dz=z-f[n+2]
  const u=(dx*(f[n+8]-f[n+2])-dz*(f[n+6]-f[n]))/area
  const v=(dz*(f[n+3]-f[n])-dx*(f[n+5]-f[n+2]))/area
  return f[n+1]+u*(f[n+4]-f[n+1])+v*(f[n+7]-f[n+1])
}

export function clipSegment(f:XYZ,i:number,x0:number,z0:number,x1:number,z1:number):[number,number]|undefined {
  const area=signedArea(f,i)
  if(Math.abs(area)<1e-10)return
  let start=0,end=1
  for(let k=0;k<3;k++){
    const a=9*i+3*k,b=9*i+3*((k+1)%3)
    const dx=f[b]-f[a],dz=f[b+2]-f[a+2]
    const left=(dx*(z0-f[a+2])-dz*(x0-f[a]))/area
    const right=(dx*(z1-f[a+2])-dz*(x1-f[a]))/area
    if(left< -1e-9){
      if(right< -1e-9)return
      start=Math.max(start,left/(left-right))
    }else if(right< -1e-9)end=Math.min(end,left/(left-right))
    if(end-start<=1e-9)return
  }
  return [start,end]
}

// 裁切中每个点保存 x、z 及两面高度差。同步循环复用缓冲，避免每个候选面分配临时数组。
const scratch=new Float64Array(36)
const clipped=new Float64Array(36)
const empty={area:0,low:Infinity,high:-Infinity}

export function compare(a:XYZ,i:number,b:XYZ,j:number) {
  const direction=signedArea(b,j)
  if(Math.abs(direction)<1e-10)return empty
  let input=scratch,output=clipped
  for(let k=0;k<9;k+=3){
    const p=i*9+k,x=a[p],z=a[p+2]
    input[k]=x
    input[k+1]=z
    input[k+2]=a[p+1]-heightAt(b,j,x,z)
  }
  let size=9
  for(let e=0;e<3;e++){
    const n=j*9+e*3,m=j*9+((e+1)%3)*3
    const x=b[n],z=b[n+2],sign=direction<0?-1:1
    const dx=sign*(b[m]-x),dz=sign*(b[m+2]-z)
    let previous=size-3,count=0
    let left=dx*(input[previous+1]-z)-dz*(input[previous]-x)
    for(let p=0;p<size;p+=3){
      const right=dx*(input[p+1]-z)-dz*(input[p]-x)
      if((left<0)!==(right<0)){
        const t=left/(left-right)
        for(let d=0;d<3;d++)output[count++]=input[previous+d]+t*(input[p+d]-input[previous+d])
      }
      if(right>=0){
        output[count++]=input[p]
        output[count++]=input[p+1]
        output[count++]=input[p+2]
      }
      previous=p
      left=right
    }
    if(count<9)return empty
    size=count
    const swap=input
    input=output
    output=swap
  }
  let area=0,low=Infinity,high=-Infinity
  for(let k=0;k<size;k+=3){
    low=Math.min(low,input[k+2])
    high=Math.max(high,input[k+2])
    if(k>=6)area+=(input[k-3]-input[0])*(input[k+1]-input[1])-(input[k-2]-input[1])*(input[k]-input[0])
  }
  area=Math.abs(area)*.5
  return area<1e-8?empty:{area,low,high}
}
